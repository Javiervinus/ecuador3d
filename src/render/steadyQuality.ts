import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { Concession } from './concession';
import { GpuLatency } from './gpuLatency';
import type { GpuTimer } from './gpuTimer';
import { quantile, type Quality, type QualityLevel, trimmedMean } from './quality';
import type { PostLevel } from './post';

type QualityConfig = GameConfig['quality'];

/**
 * Calidad sin post-proceso (celulares y modo liviano). Aquí la resolución del mundo es la del lienzo, y Safari
 * pierde memoria cada vez que se cambia el tamaño de lo que dibuja una página con WebGPU: tras unos pocos cambios
 * la cierra (bugs.webkit.org/show_bug.cgi?id=312563). Por eso el lienzo cambia `steady.changes` veces por sesión, y
 * no una por escalón como en `AdaptiveQuality`:
 *
 * - Arranca en la resolución más alta. En los primeros segundos mide y, si la tarjeta gráfica no da abasto, salta
 *   directo al primer escalón que cabe. Ahí se queda. Si le alcanza, no cambia.
 * - Lo que falte después lo ceden de a poco las sombras lejanas, la cantidad de carros y gente y los radios de
 *   detalle (`steady.yield`), y vuelven cuando sobra margen. Nada de eso cambia el tamaño de una textura. Solo si ni
 *   así alcanza, y el lienzo no había cambiado, se usa el cambio que quedaba.
 * - Al girar el teléfono el lienzo cambia una sola vez, cuando el tamaño deja de moverse; mientras tanto, y si solo
 *   apareció o se fue una barra del navegador, la imagen se estira.
 *
 * El tiempo de la tarjeta sale de sus marcas de tiempo o, si el navegador no las da, de cuándo termina cada cuadro
 * (GpuLatency). Si el teléfono limita la pantalla a 30 cuadros (ahorro de batería), esa es la meta.
 */
export class SteadyQuality implements Quality {
  private readonly levels: QualityLevel[];
  private level = 0;
  /** Cambios de lienzo que quedan. */
  private left: number;
  /** Desde cuándo se juega (ms); `null` mientras carga. */
  private since: number | null = null;
  /** Hasta cuándo se mide si toca cambiar el lienzo (ms); 0 si no se está midiendo. */
  private until = 0;
  private looked = false;
  private complete = false;
  /** Lo que puede durar un cuadro. */
  private budget: number;
  private readonly rhythm: number[] = [];

  private readonly frames: number[] = [];
  private readonly gpu: number[] = [];
  private readonly work: number[] = [];
  private readonly latency: GpuLatency;
  private windowStart = 0;
  private slowWindows = 0;
  private fastWindows = 0;
  /** Ventanas desde que se llegó al paso en que se está cediendo. */
  private settled = 0;
  private patience = 0;
  /** El paso más completo que se sostiene, y si al actual se llegó devolviendo. */
  private best = 0;
  private returned = false;
  /** Cuánto tardaba un cuadro antes de ceder nada. */
  private before = 0;
  private readonly concession: Concession;
  private resizing = 0;

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    sun: { shadow: THREE.LightShadow },
    private readonly cfg: QualityConfig,
    maxPixelRatio: number,
    private readonly timer: GpuTimer | null,
    /** La config entera (core/config.ts): de ahí salen los valores que ceden. */
    config: object,
  ) {
    const cap = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
    this.levels = [];
    for (const l of cfg.levels) {
      const pixelRatio = Math.min(l.pixelRatio, cap);
      if (this.levels.at(-1)?.pixelRatio !== pixelRatio) this.levels.push({ ...l, post: l.post as PostLevel, pixelRatio });
    }
    const { pixelRatio, shadowMapSize } = this.levels[0];
    // El renderer nace con esta resolución (`render.maxPixelRatio`): solo cambia si la config dice otra.
    if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio);
    sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    this.left = cfg.steady.changes;
    this.budget = 1000 / cfg.targetFps;
    this.concession = new Concession(config, cfg.steady.yield.steps, cfg.steady.yield.seconds);
    timer?.onSample((ms) => this.gpu.push(ms));
    this.latency = new GpuLatency(renderer, (ms) => this.gpu.push(ms));
    this.listen();
  }

  get current(): QualityLevel & { index: number; levels: number; yielding: number; changesLeft: number } {
    return { ...this.levels[this.level], index: this.level, levels: this.levels.length, yielding: this.concession.step, changesLeft: this.left };
  }

  /** Mientras carga: cada cuánto deja dibujar la pantalla. */
  private listen(): void {
    let last = 0;
    const tick = (now: number): void => {
      if (this.since !== null) return;
      if (last) this.rhythm.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  hold(level: number): void {
    this.cfg.adaptive = false;
    this.settle();
    this.level = Math.min(level, this.levels.length - 1);
    this.renderer.setPixelRatio(this.levels[this.level].pixelRatio);
  }

  /** La pantalla cambió de tamaño. `changed`: hay que volver a dibujar. */
  resize(width: number, height: number, changed: () => void): void {
    window.clearTimeout(this.resizing);
    const { style } = this.renderer.domElement;
    style.width = `${width}px`;
    style.height = `${height}px`;
    changed();
    const { stretch, resizeMs } = this.cfg.steady;
    const size = this.renderer.getSize(new THREE.Vector2());
    if (Math.abs(width / size.x - 1) <= stretch && Math.abs(height / size.y - 1) <= stretch) return;
    this.resizing = window.setTimeout(() => {
      this.renderer.setSize(width, height);
      changed();
    }, resizeMs);
  }

  entered(): void {
    if (this.since !== null) return;
    this.since = performance.now();
    // Los cuadros más seguidos dicen a qué ritmo va la pantalla; los otros esperaron a la carga.
    const rhythm = quantile(this.rhythm, this.cfg.steady.rhythmShare);
    if (rhythm > this.budget * this.cfg.steady.cappedAbove) this.budget = rhythm;
    if (this.left) this.look(this.since);
  }

  /** Antes de esto no se cede nada: los carros y la gente reservan su lugar con el valor completo de la config. */
  loaded(): void {
    this.complete = true;
  }

  /** Mide por un rato si el lienzo tiene que cambiar. */
  private look(now: number): void {
    const { settleSeconds, measureSeconds } = this.cfg.steady;
    this.until = now + (settleSeconds + measureSeconds) * 1000;
    this.slowWindows = 0;
    if (!this.timer?.available) this.latency.start();
  }

  worked(ms: number): void {
    this.work.push(ms);
    this.latency.end();
  }

  update(now: number, frameMs: number): void {
    if (!this.cfg.adaptive || this.since === null) return;
    this.concession.update(frameMs / 1000);
    const { settleSeconds } = this.cfg.steady;
    if (now - this.since < settleSeconds * 1000) return this.clear(now);
    // Pestaña oculta o una pausa larga: no es falta de rendimiento.
    if (frameMs < this.cfg.maxFrameMs) this.frames.push(frameMs);
    if (now - this.windowStart < this.cfg.windowSeconds * 1000) return;
    if (this.frames.length >= this.cfg.minFramesPerWindow) {
      if (this.until) this.measure(now);
      else this.trade(now);
    }
    this.clear(now);
  }

  private clear(now: number): void {
    this.windowStart = now;
    this.frames.length = this.gpu.length = this.work.length = 0;
  }

  /** El tiempo de la tarjeta en esta ventana (ms). */
  private gpuMs(frame: number): number {
    // WebGL2 sin medidor: solo queda el cuadro, que cuenta también la espera a la pantalla.
    if (!this.gpu.length) return frame * this.cfg.steady.guessShare;
    // Con marcas de tiempo, la mediana. Sin ellas un cuadro solo puede salir más largo de lo que fue: vale uno de los cortos.
    return quantile(this.gpu, this.timer?.available ? 0.5 : this.cfg.steady.lowShare);
  }

  /** Con dos ventanas lentas seguidas por culpa de la tarjeta, el salto. */
  private measure(now: number): void {
    const { cfg, budget } = this;
    const frame = trimmedMean(this.frames, cfg.frameTrim);
    const gpu = this.gpuMs(frame);
    // Sin marcas de tiempo, a un procesador que llena el cuadro se le puede echar la culpa a la tarjeta.
    const busy = !this.timer?.available && quantile(this.work, 0.5) >= frame * cfg.cpuBoundShare;
    if (frame > budget * cfg.declineAbove && gpu > budget * cfg.steady.reach && !busy) {
      if (++this.slowWindows >= cfg.declineWindows) this.jump(gpu);
      return;
    }
    this.slowWindows = 0;
    if (now > this.until) this.settle();
  }

  /**
   * Al primer escalón que cabe, o que se pasa por tan poco (`reach`) que lo cubre lo que se cede después. Cuenta con que
   * todo el tiempo escala con el área: una parte no (sombras, vértices), y ante la duda gana la nitidez.
   */
  private jump(gpu: number): void {
    const from = this.levels[this.level].pixelRatio;
    const most = this.budget * this.cfg.steady.reach;
    const fits = this.levels.findIndex(({ pixelRatio }, i) => i > this.level && gpu * (pixelRatio / from) ** 2 <= most);
    const to = fits < 0 ? this.levels.length - 1 : fits;
    this.slowWindows = 0;
    if (to !== this.level) {
      this.level = to;
      this.left--;
      this.renderer.setPixelRatio(this.levels[to].pixelRatio);
    }
    if (!this.left || to === this.levels.length - 1) this.settle();
    if (import.meta.env.DEV) console.info(`[calidad] resolución ×${this.levels[to].pixelRatio} (la tarjeta tardaba ${gpu.toFixed(1)} ms); quedan ${this.left} cambios de lienzo`);
  }

  /** El lienzo se queda como está. */
  private settle(): void {
    this.until = 0;
    this.slowWindows = 0;
    this.latency.stop();
  }

  /** Cede un paso si falta rendimiento, lo devuelve si sobra. */
  private trade(now: number): void {
    const { cfg, concession, budget } = this;
    // Todavía está cargando o cediendo: lo que se mida ahora no dice nada.
    if (!this.complete || !concession.reached) return;
    this.settled++;
    const frame = trimmedMean(this.frames, cfg.frameTrim);
    const slow = frame > budget * cfg.steady.yield.above;
    if (!slow) {
      this.slowWindows = this.patience = 0;
      this.fastWindows = frame <= budget * cfg.vsyncTolerance ? this.fastWindows + 1 : 0;
      if (concession.step > this.best && this.fastWindows >= cfg.probeWindows) this.go(concession.step - 1);
      return;
    }
    this.fastWindows = 0;
    if (this.patience > 0) {
      this.patience--;
      return;
    }
    if (++this.slowWindows < cfg.declineWindows) return;
    if (concession.step < concession.steps) {
      // Devolver ese paso duró poco: no se sostiene.
      if (this.returned && this.settled <= cfg.settleWindows) this.best = concession.step + 1;
      if (concession.step === 0) this.before = frame;
      this.go(concession.step + 1);
      return;
    }
    // Se cedió todo y no alcanza (el teléfono se calentó): si el lienzo todavía no cambió, es el momento.
    if (this.left && !this.looked && (this.timer?.available || this.latency.available)) {
      this.looked = true;
      return this.look(now);
    }
    // Y si tarda lo mismo que antes de ceder, no era eso: se devuelve, y pasa un rato antes de volver a probar.
    if (frame < this.before * cfg.usefulShare) return;
    this.go(0);
    this.looked = false;
    this.patience = cfg.patienceWindows;
  }

  private go(step: number): void {
    const { concession } = this;
    this.returned = step < concession.step;
    concession.step = step;
    this.slowWindows = this.fastWindows = this.settled = 0;
    if (import.meta.env.DEV) console.info(`[calidad] cede el paso ${step} de ${concession.steps}`);
  }
}
