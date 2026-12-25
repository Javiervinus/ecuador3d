import type * as THREE from 'three/webgpu';
import cfg from '../../config/meter.json';
import { bootGuard, type Trace } from '../core/bootGuard';
import type { GameConfig } from '../core/types';
import { cardMegabytes } from '../render/three/cardMemory';
import type { GpuTimer } from '../render/gpuTimer';
import type { Quality } from '../render/quality';
import type { Report, Stretch, Way } from '../core/meterReport';
import { Comparison, Tally } from './counts';
import { Glances } from './glance';
import { type PastRun, pastRuns, saveRun } from './past';
import { type RouteResult, RouteTest, type Walker } from './route';
import { sampleCosts } from './samples';
import { type Sheet, showSheet } from './sheet';
import './meter.css';

interface Host {
  /** Lo que dice el link: `1`, `ruta` (la prueba que camina sola) o el nombre de un cambio que se prende y se apaga (`<nombre>.enabled` en config/render.json). */
  what: string;
  config: GameConfig;
  renderer: THREE.WebGPURenderer;
  quality: Quality;
  gpuTimer: GpuTimer | null;
  camera: THREE.Camera;
  way: () => Way;
  pause: (on: boolean) => void;
  walker: Walker;
  /** Cuántas veces se rehízo la sombra lejana. */
  farDraws: () => number;
  /** La hora del juego, con su nombre: de noche se dibuja más. */
  hour: () => string;
  /** Se fue la pantalla de carga. */
  entered: Promise<unknown>;
}

const clock = (seconds: number): string => {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Cada cuánto deja dibujar la pantalla con el juego detenido (ms): la mitad de los intervalos dura menos. */
function screenInterval(frames: number): Promise<number> {
  return new Promise((resolve) => {
    const gaps: number[] = [];
    let last = 0;
    const tick = (now: number): void => {
      if (last) gaps.push(now - last);
      last = now;
      if (gaps.length < frames) requestAnimationFrame(tick);
      else resolve(gaps.sort((a, b) => a - b)[frames >> 1]);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * El medidor: `?medir=1`. Cuenta los cuadros mientras se juega y a los `seconds` abre sola una hoja para sacarle una
 * captura. Lo que lleva va también con cada señal de vida de core/bootGuard.ts: si el sistema cierra la página, la que se abre después
 * muestra hasta dónde llegó. Con `?medir=<nombre>` compara un cambio prendido y apagado (`Comparison`).
 *
 * Con `?medir=ruta` camina solo por una calle fija (route.ts), tal como se juega. Para saber cuál es el freno, la misma
 * caminata con la calidad quieta (`&fija`) y una cosa menos: `&mitad` (un dibujo sí y otro no), `&profile=sharp75` (tres
 * cuartos de la nitidez) o `&renderer=webgl2`.
 *
 * No manda nada a ninguna parte. Sin el parámetro este código ni se baja (main.ts).
 */
export class Meter {
  /** El intento anterior, si murió. */
  private before: Trace | null = bootGuard.previous;
  private restarts = this.before ? (this.before.meter?.restarts ?? 0) + 1 : 0;
  private all = new Tally();
  private ways: Partial<Record<Way, Tally>> = {};
  private trail: Tally[] = [];
  private cpu = 0;
  private gpu = { ms: 0, count: 0 };
  private yielded = 0;
  private entered: number | null = null;
  private second = -1;
  private shown = false;
  private sheet: Sheet | null = null;
  private comparison: Comparison | null = null;
  /** La prueba que camina sola: si no está en marcha, espera un toque. */
  private route: RouteTest | null = null;
  private glances: Glances | null = null;
  private readonly asked = new URLSearchParams(location.search);
  private arriving = false;
  private walked: (RouteResult & { variant: string; past: PastRun[] }) | null = null;
  private awake: WakeLockSentinel | null = null;
  /** Deja el cambio que se compara y la calidad como estaban. */
  private restore = (): void => {};
  private readonly button = document.createElement('button');
  private readonly label = document.createElement('b');

  constructor(private readonly host: Host) {
    void host.entered.then(() => {
      this.entered = performance.now() / 1000;
      this.refresh();
      document.body.append(this.button);
    });
    host.gpuTimer?.onSample((ms) => {
      if (this.sheet) return;
      this.gpu.ms += ms;
      this.gpu.count++;
      this.comparison?.gpu(ms);
    });
    this.button.type = 'button';
    this.button.className = 'meter-button';
    this.button.append(document.createElement('span'), this.label);
    this.button.addEventListener('click', () => {
      if (this.walks && !this.walked) void this.walk();
      else if (this.switch && !this.comparison) this.compare();
      else this.open();
    });
    if (this.walks) document.addEventListener('visibilitychange', () => document.hidden && this.stop());
    // Se perdió la tarjeta gráfica: la hoja va encima del aviso, con lo que se alcanzó a medir.
    const lost = host.renderer.onDeviceLost;
    host.renderer.onDeviceLost = (info) => {
      lost.call(host.renderer, info);
      this.open(true);
    };
  }

  private get walks(): boolean {
    return this.host.what === cfg.route.link;
  }

  /** El cambio que se compara, si el link nombra uno que existe. */
  private get switch(): { enabled: boolean } | null {
    const found = (this.host.config.render as unknown as Record<string, unknown>)[this.host.what] as { enabled?: unknown } | undefined;
    return typeof found?.enabled === 'boolean' ? (found as { enabled: boolean }) : null;
  }

  /** Cada cuadro dibujado jugando: lo que duró y lo que tomó el procesador en armarlo (ms). */
  frame(ms: number, cpu: number): void {
    if (this.entered === null || ms <= 0) return;
    const { all, host } = this;
    const at = all.ms / 1000;
    const way = host.way();
    all.add(ms, at);
    (this.ways[way] ??= new Tally()).add(ms, at);
    (this.trail[Math.floor(at / cfg.trailSeconds)] ??= new Tally()).add(ms, at);
    this.cpu += cpu;
    if (this.comparison?.frame(ms, cpu, host.camera.matrixWorld.elements)) {
      this.restore();
      return this.open();
    }
    const walked = this.route && this.glances && this.route.frame(ms, this.glances.take(cpu));
    if (walked) {
      this.stop();
      const { variant } = this;
      this.walked = { ...walked, variant, past: pastRuns() };
      saveRun(variant, walked);
      return this.open();
    }
    if (Math.floor(at) === this.second) return;
    this.second = Math.floor(at);
    this.yielded = Math.max(this.yielded, host.quality.current.yielding ?? 0);
    this.refresh();
    if (!this.shown && !this.switch && !this.walks && at >= cfg.seconds) this.open();
  }

  /** Lo que va con la señal de vida. */
  report(): Report | undefined {
    if (this.entered === null) return undefined;
    const { all, host, gpu } = this;
    const { index, levels, pixelRatio } = host.quality.current;
    const { domElement, info } = host.renderer;
    const stretch = (tally: Tally): Stretch => tally.stretch(cfg.slowShare);
    return {
      restarts: this.restarts,
      all: { ...stretch(all), longestAt: all.longestAt },
      ways: Object.fromEntries(Object.entries(this.ways).map(([way, tally]) => [way, stretch(tally)])),
      now: host.way(),
      trail: Array.from(this.trail, (tally) => (tally ? Math.round(stretch(tally).fps) : 0)),
      level: index + 1,
      levels,
      yielded: this.yielded,
      steps: host.config.quality.steady.yield.steps.length,
      pixelRatio,
      size: [domElement.width, domElement.height],
      gpu: gpu.count ? gpu.ms / gpu.count : null,
      cpu: all.frames ? this.cpu / all.frames : 0,
      megabytes: cardMegabytes(host.renderer),
      programs: info.memory.programs,
      entered: this.entered,
    };
  }

  /** Lo que dice el botón: cuánto falta, y si la página se cerró sola. */
  private refresh(): void {
    const [title, comparison] = [this.button.firstElementChild!, this.comparison];
    if (this.walks && !this.walked) {
      title.textContent = this.route ? `${this.route.doing} · toca para parar` : this.arriving ? 'Llegando a la calle' : 'Camina solo: no toques nada';
      this.label.textContent = this.route ? clock(this.route.left) : this.arriving ? '…' : 'Empezar la prueba';
      return;
    }
    if (comparison && !comparison.done) title.textContent = 'No toques nada';
    else if (this.switch && !comparison) title.textContent = 'Párate y toca aquí';
    else title.textContent = this.restarts ? 'Se reinició' : 'Midiendo';
    if (comparison && !comparison.done) this.label.textContent = clock(comparison.left);
    else if (this.switch && !comparison) this.label.textContent = 'Comparar';
    else this.label.textContent = this.shown ? 'Ver hoja' : `Ver · ${clock(cfg.seconds - this.all.ms / 1000)}`;
  }

  /** Un toque la empieza y otro la para. La pantalla no se apaga mientras camina. */
  private async walk(): Promise<void> {
    if (this.arriving) return;
    if (this.route) return this.stop();
    this.arriving = true;
    this.refresh();
    // Se pide con el toque; sin permiso (poca batería), se camina igual.
    this.awake = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
    const arrived = await RouteTest.start(this.host.walker);
    this.arriving = false;
    if (arrived && !document.hidden) {
      this.reset();
      const { renderer, quality, farDraws, walker } = this.host;
      if (this.asked.has('fija')) quality.hold(quality.current.index);
      this.route = new RouteTest(walker);
      this.glances = new Glances(renderer, quality, farDraws, (ms) => this.route?.finished(ms), this.asked.has('mitad'));
      document.body.classList.add('measuring');
    } else this.stop();
    this.refresh();
  }

  /** Cómo se midió, para no comparar corridas distintas. */
  private get variant(): string {
    const { renderer, quality, hour } = this.host;
    const webgl = !(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    const parts = [this.asked.has('fija') ? `calidad fija en ×${quality.current.pixelRatio.toLocaleString('es-EC')}` : 'como se juega', this.asked.has('mitad') && 'mitad de dibujos', webgl && 'WebGL2'];
    return `${parts.filter(Boolean).join(', ')}, ${hour().toLowerCase()}`;
  }

  private stop(): void {
    this.route?.release();
    this.glances?.stop();
    this.route = this.glances = null;
    document.body.classList.remove('measuring');
    void this.awake?.release().catch(() => {});
    this.awake = null;
    this.refresh();
  }

  private compare(): void {
    const change = this.switch!;
    const names: Record<string, string> = cfg.compare.names;
    const { quality } = this.host.config;
    const { adaptive } = quality;
    const { enabled } = change;
    this.restore = () => {
      change.enabled = enabled;
      quality.adaptive = adaptive;
    };
    // Nada más puede cambiar mientras se compara: la calidad se queda como está.
    quality.adaptive = false;
    this.comparison = new Comparison(names[this.host.what] ?? this.host.what, (on) => (change.enabled = on), cfg.compare);
    this.refresh();
  }

  /** Abre la hoja y detiene el juego. `stopped`: ya no hay juego que detener ni que seguir. */
  private open(stopped = false): void {
    if (this.sheet) return;
    this.shown = true;
    // Se abrió a medio comparar: no hay resultado.
    if (this.comparison && !this.comparison.done) {
      this.comparison = null;
      this.restore();
    }
    const now = this.report();
    if (!stopped) this.host.pause(true);
    const sheet = (this.sheet = showSheet({
      now: now ?? null,
      light: (document.documentElement.dataset.profiles ?? '').split(' ').includes('light'),
      renderer: bootGuard.renderer,
      before: this.before,
      compared: this.comparison?.done ? this.comparison.result() : null,
      walked: this.walked,
      close: () => this.close(stopped),
      again: stopped ? null : () => this.again(),
    }));
    // Los cuadros más seguidos de lo jugado dicen lo mismo, si el juego llegó a ir al ritmo de la pantalla.
    const played = this.all.frames ? this.all.slowest(0.95).least : Infinity;
    void screenInterval(cfg.screenFrames).then(async (ms) => {
      sheet.screen(Math.min(ms, played));
      if (this.walked && this.sheet === sheet) sheet.samples(stopped ? null : await sampleCosts(this.host.renderer).catch(() => null));
    });
  }

  private close(stopped: boolean): void {
    this.sheet = null;
    this.refresh();
    if (!stopped) this.host.pause(false);
  }

  private again(): void {
    this.reset();
    this.walked = null;
    this.close(false);
    if (this.walks) void this.walk();
  }

  private reset(): void {
    this.before = null;
    this.restarts = this.cpu = this.yielded = 0;
    this.all = new Tally();
    this.ways = {};
    this.trail = [];
    this.gpu = { ms: 0, count: 0 };
    this.second = -1;
    this.shown = false;
    this.comparison = null;
  }
}

export const startMeter = (host: Host): Meter => new Meter(host);

/** El juego no se carga porque se cerró varias veces seguidas: la hoja sale con el último intento, encima del aviso. */
export function showLast(): void {
  const { last } = bootGuard;
  if (last) showSheet({ now: null, light: false, renderer: '', before: last, compared: null, walked: null, close: () => {}, again: null });
}
