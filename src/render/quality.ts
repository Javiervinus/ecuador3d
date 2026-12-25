import type * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import type { GpuTimer } from './gpuTimer';
import { refreshAll } from './three/observer';
import type { Post, PostLevel } from './post';
import { worldScale } from './screen';

type QualityConfig = GameConfig['quality'];
export interface QualityLevel {
  pixelRatio: number;
  shadowMapSize: number;
  post: PostLevel;
}

/** Lo que le pide el juego a la calidad: esta clase con post-proceso, `SteadyQuality` sin él. */
export interface Quality {
  /** `yielding`: qué paso de `quality.steady.yield` se está cediendo. */
  readonly current: QualityLevel & { index: number; levels: number; yielding?: number };
  /** Va a un escalón y se queda (solo para revisar). */
  hold(level: number): void;
  /** La pantalla cambió de tamaño; `changed` avisa cada vez que hay que volver a dibujar. */
  resize(width: number, height: number, changed: () => void): void;
  /** Se fue la pantalla de carga. */
  entered(): void;
  /** Terminó de cargar lo que aparece ya jugando (carros, gente, luces). */
  loaded(): void;
  /** Lo que tomó el procesador en armar este cuadro (ms). */
  worked(ms: number): void;
  /** Llamar una vez por frame con el tiempo de ese frame (ms). */
  update(now: number, frameMs: number): void;
}

/** El valor que deja por debajo a esa parte de la lista (0 si está vacía). */
export const quantile = (values: number[], share: number): number => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * share))] : 0;
};

const median = (values: number[]): number => quantile(values, 0.5);

/**
 * Promedio sin los extremos: ignora los picos sueltos de carga y, a diferencia de la mediana,
 * no se confunde con el ritmo alternado de 60 fps en pantallas de 144 Hz (13,9 / 20,8 ms).
 */
export const trimmedMean = (values: number[], trim: number): number => {
  const s = [...values].sort((a, b) => a - b);
  const cut = Math.floor(s.length * trim);
  const kept = s.slice(cut, s.length - cut);
  return kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : 0;
};

/**
 * Calidad adaptativa con post-proceso (la de una computadora; sin él, ver SteadyQuality): si el equipo no
 * llega a `targetFps` porque la GPU no da abasto, baja la resolución interna por escalones (y después las sombras y los efectos); cuando sobra margen,
 * la vuelve a subir. En un equipo que llega holgado no cambia nada.
 *
 * - Decide con el promedio recortado de ventanas de `windowSeconds` (los picos sueltos de carga
 *   no cuentan).
 * - Con el tiempo real de GPU distingue si el cuello es la GPU (bajar resolución sirve) o el
 *   procesador (no sirve: no toca nada), y predice si el escalón de arriba cabe antes de subir.
 * - Sin medidor de GPU (Firefox, y Safari: ver `timesTheCard`) se guía por lo que tarda el procesador en armar el cuadro: si él
 *   solo ya lo llena, bajar no sirve. Y si dos escalones menos no lo aceleran (el teléfono en ahorro de batería
 *   va a 30 pase lo que pase), devuelve la nitidez y espera `patienceWindows` antes de volver a probar.
 * - También sin medidor, sube "a prueba" tras un rato estable.
 * - Si al subir tiene que volver a bajar enseguida, se queda en el escalón estable.
 */
export class AdaptiveQuality implements Quality {
  private levels: QualityLevel[] = [];
  private level = 0;
  /** Escalón más alto permitido (sube cuando se detecta que el de arriba no se sostiene). */
  private best = 0;
  private readonly frames: number[] = [];
  private readonly gpu: number[] = [];
  private readonly work: number[] = [];
  /** Sin medidor: desde qué escalón se empezó a bajar y cuánto tardaba un cuadro ahí. */
  private before: { level: number; frame: number } | null = null;
  private patience = 0;
  private windowStart = 0;
  private slowWindows = 0;
  private fastWindows = 0;
  private windowsSinceChange = 0;
  private lastWasIncline = false;
  private cap = 0;

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly post: Post,
    private readonly sun: { shadow: THREE.LightShadow },
    private readonly cfg: QualityConfig,
    private readonly maxPixelRatio: number,
    timer: GpuTimer | null,
  ) {
    timer?.onSample((ms) => this.gpu.push(ms));
    this.rebuild();
    this.level = Math.min(cfg.startLevel, this.levels.length - 1);
    this.apply();
  }

  /** Escalones posibles en esta pantalla (la resolución nunca pasa del devicePixelRatio). */
  private rebuild(): void {
    this.cap = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
    const levels: QualityLevel[] = [];
    for (const l of this.cfg.levels) {
      const level = { ...l, post: l.post as PostLevel, pixelRatio: Math.min(l.pixelRatio, this.cap) };
      const prev = levels[levels.length - 1];
      const same = prev?.pixelRatio === level.pixelRatio && prev.shadowMapSize === level.shadowMapSize && prev.post === level.post;
      if (!same) levels.push(level);
    }
    this.levels = levels;
    this.level = Math.min(this.level, levels.length - 1);
    this.best = Math.min(this.best, this.level);
  }

  private apply(): void {
    const l = this.levels[this.level];
    // La pantalla queda en su resolución y se achica solo la imagen del mundo.
    if (this.renderer.getPixelRatio() !== this.cap) this.renderer.setPixelRatio(this.cap);
    worldScale.value = l.pixelRatio / this.cap;
    this.post.setLevel(l.post);
    const shadow = this.sun.shadow;
    if (shadow.mapSize.x !== l.shadowMapSize) {
      // El mapa toma el tamaño nuevo al dibujarse.
      shadow.mapSize.set(l.shadowMapSize, l.shadowMapSize);
      refreshAll();
    }
  }

  get current(): QualityLevel & { index: number; levels: number } {
    return { ...this.levels[this.level], index: this.level, levels: this.levels.length };
  }

  hold(level: number): void {
    this.cfg.adaptive = false;
    this.level = Math.min(level, this.levels.length - 1);
    this.apply();
  }

  resize(width: number, height: number, changed: () => void): void {
    this.renderer.setSize(width, height);
    // Cambiar el tamaño borra el canvas: en pausa hay que volver a dibujar la última imagen.
    changed();
  }

  entered(): void {}

  loaded(): void {}

  worked(ms: number): void {
    this.work.push(ms);
  }

  update(now: number, frameMs: number): void {
    if (!this.cfg.adaptive) return;
    // Pestaña oculta o una pausa larga: no es falta de rendimiento.
    if (frameMs < this.cfg.maxFrameMs) this.frames.push(frameMs);
    if (!this.windowStart) this.windowStart = now;
    if (now - this.windowStart < this.cfg.windowSeconds * 1000) return;
    this.evaluate();
    this.windowStart = now;
    this.frames.length = 0;
    this.gpu.length = 0;
    this.work.length = 0;
  }

  private evaluate(): void {
    const c = this.cfg;
    // La ventana pasó a otra pantalla con otra densidad de píxeles.
    if (Math.min(window.devicePixelRatio || 1, this.maxPixelRatio) !== this.cap) {
      this.rebuild();
      this.apply();
    }
    this.windowsSinceChange++;
    if (this.frames.length < c.minFramesPerWindow) return;
    const budget = 1000 / c.targetFps;
    const frame = trimmedMean(this.frames, c.frameTrim);
    const gpu = this.gpu.length ? median(this.gpu) : null;
    const slow = frame > budget * c.declineAbove;
    // Con medidor: solo es culpa de la GPU si ella se come la mayor parte del presupuesto.
    const gpuBound = gpu === null ? median(this.work) < frame * c.cpuBoundShare : gpu > budget * c.gpuBoundShare;
    if (gpu === null && slow && this.isUseless(frame)) return;

    if (slow && gpuBound && this.level < this.levels.length - 1) {
      this.fastWindows = 0;
      if (this.patience > 0) this.patience--;
      else if (++this.slowWindows >= c.declineWindows) {
        if (gpu === null) this.before ??= { level: this.level, frame };
        this.change(this.stepsDown(gpu, budget));
      }
      return;
    }
    this.slowWindows = 0;
    if (!slow) this.before = null;
    if (slow || this.level <= this.best) {
      this.fastWindows = 0;
      return;
    }
    let roomy: boolean;
    if (gpu !== null) {
      // Lo que costaría el escalón de arriba: el trabajo por píxel escala con el área.
      const up = this.levels[this.level - 1];
      const scale = (up.pixelRatio / this.levels[this.level].pixelRatio) ** 2;
      roomy = gpu * scale < budget * c.inclineBelow;
    } else {
      roomy = frame <= budget * c.vsyncTolerance;
    }
    const needed = gpu !== null ? c.inclineWindows : c.probeWindows;
    this.fastWindows = roomy ? this.fastWindows + 1 : 0;
    if (this.fastWindows >= needed) this.change(-1);
  }

  /** Dos escalones menos y tarda lo mismo: no era la GPU. Vuelve a donde estaba. */
  private isUseless(frame: number): boolean {
    const { before } = this;
    if (!before || this.level < before.level + 2 || this.windowsSinceChange < 2) return false;
    this.before = null;
    if (frame < before.frame * this.cfg.usefulShare) return false;
    this.patience = this.cfg.patienceWindows;
    this.change(before.level - this.level);
    this.lastWasIncline = false;
    return true;
  }

  /** Cuántos escalones bajar de una vez: hasta el primero que cabe (el trabajo por píxel escala con el área). */
  private stepsDown(gpu: number | null, budget: number): number {
    if (gpu === null) return 1;
    let to = this.level + 1;
    const now = this.levels[this.level].pixelRatio;
    while (to < this.levels.length - 1 && gpu * (this.levels[to].pixelRatio / now) ** 2 > budget) to++;
    return to - this.level;
  }

  private change(step: number): void {
    // Bajar justo después de haber subido = el escalón de arriba no se sostiene: ese es el techo.
    if (step > 0 && this.lastWasIncline && this.windowsSinceChange <= this.cfg.settleWindows) this.best = this.level + 1;
    this.level += step;
    this.lastWasIncline = step < 0;
    this.slowWindows = 0;
    this.fastWindows = 0;
    this.windowsSinceChange = 0;
    this.apply();
    if (import.meta.env.DEV) {
      const l = this.levels[this.level];
      console.info(`[calidad] resolución ×${l.pixelRatio} · sombras ${l.shadowMapSize} · efectos ${l.post}`);
    }
  }
}
