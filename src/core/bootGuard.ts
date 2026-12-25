import game from '../../config/game.json';
import type { Report } from '../meter/counts';

const cfg = game.bootGuard;

/** Con qué se abre la próxima vez: lo que decida la cuenta, o lo que eligió la persona. */
type Mode = 'auto' | 'light' | 'normal';

/** Hasta dónde llegó un intento. */
export interface Trace {
  /** Lo último que empezó. */
  stage: string;
  /** Segundos a la vista desde que se abrió la página. */
  seconds: number;
  /** Ya había pasado el tiempo de prueba: no cuenta como falla al entrar. */
  settled: boolean;
  renderer: string;
  profiles: string;
  reason?: string;
  /** El commit de la página (server/gameVersion.ts). */
  version?: string;
  /** Qué hacía el jugador (o por dónde iba la entrada), cuánto ocupaba la tarjeta gráfica y lo último que dijo (ver `describe`). */
  doing?: string;
  memory?: string;
  card?: string;
  browser?: string;
  /**
   * Al volver, si es la misma pestaña: el sistema mató la página y el navegador la abrió solo. En otra, quizá la cerró
   * la persona, que en un iPhone tampoco avisa.
   */
  sameTab?: boolean;
  /** Lo que llevaba medido, si se abrió con `?medir` (meter/meter.ts). */
  meter?: Report;
}

interface Attempt extends Trace {
  /** Última señal de vida (Date.now). */
  at: number;
}

interface Memory {
  mode: Mode;
  /** Intentos seguidos que murieron al entrar. */
  deaths: number;
  /** Intentos seguidos que murieron ya jugando, sin aguantar `calmSeconds`. */
  late: number;
  last: Trace | null;
  /** La última vez que se volvió a abrir sola por perder la tarjeta gráfica (Date.now), y en qué pestaña. */
  reopenedAt: number;
  reopened: string | null;
  /** Los intentos vivos y a la vista, por pestaña: el que sale bien, o deja de verse, se borra. */
  open: Record<string, Attempt>;
}

const blank = (): Memory => ({ mode: 'auto', deaths: 0, late: 0, last: null, reopenedAt: 0, reopened: null, open: {} });

function load(): Memory {
  const raw = localStorage.getItem(cfg.storageKey);
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<Memory> | null;
    return { ...blank(), ...saved };
  } catch {
    return blank();
  }
}

/** Esta pestaña: el nombre dura aunque el sistema cierre la página y la vuelva a abrir. */
function tabId(): string {
  const fresh = Math.random().toString(36).slice(2);
  try {
    const id = sessionStorage.getItem(cfg.storageKey) ?? fresh;
    sessionStorage.setItem(cfg.storageKey, id);
    return id;
  } catch {
    return fresh;
  }
}

const trace = ({ stage, seconds, settled, renderer, profiles, reason, version, doing, memory, card, browser, meter }: Trace, sameTab: boolean): Trace => ({ stage, seconds, settled, renderer, profiles, reason, version, doing, memory, card, browser, meter, sameTab });

const version = document.querySelector<HTMLMetaElement>('meta[name="version"]')?.content;

/** «Safari 26.1», si el navegador lo dice. */
export const browser = (): string => /(CriOS|FxiOS|Chrome|Firefox|Version)\/([\d.]+)/.exec(navigator.userAgent)?.slice(1).join(' ').replace('Version', 'Safari') ?? '';

/**
 * Vigila el arranque. Safari en iPhone cierra la página si pasa su límite de memoria y la vuelve a abrir
 * sola: sin esto, el juego se cae en bucle y no queda rastro.
 *
 * Mientras la página se ve, deja en localStorage una anotación con su etapa y una señal de vida. Al salir
 * (recargar, cerrar, seguir un link) o al dejar de verse, la borra. Si al abrir todavía hay una, esa página
 * murió a la vista: el sistema no avisa cuando mata una pestaña. Una página escondida no tiene anotación, así que cerrarla en segundo plano no cuenta.
 *
 * Con una muerte al entrar, o `lightAfterLate` ya jugando, se abre en modo liviano; con otra seguida no se carga el juego (ui/bootNotice.ts).
 * Si se pierde la tarjeta gráfica la página sigue viva: ella misma se vuelve a abrir, una sola vez (`startOver`).
 * Nada de esto sale del dispositivo. `?guard=off` lo apaga, para medir. Sin almacenamiento no vigila nada.
 */
class BootGuard {
  /** Abrir con el perfil `light` (core/profile.ts). */
  readonly light: boolean = false;
  /** Murió demasiadas veces seguidas: no cargar el juego. */
  readonly blocked: boolean = false;
  /** Esta página la volvió a abrir el juego, por perder la tarjeta gráfica. */
  readonly reopened: boolean = false;
  /** El intento anterior, si murió. */
  readonly previous: Trace | null = null;
  /** El último que murió, aunque no sea el anterior. */
  readonly last: Trace | null = null;
  /** Con qué se dibuja. */
  renderer = '';
  /** Lo que se anota con cada señal de vida: qué hace el jugador y cuánto ocupa la tarjeta gráfica. */
  describe: () => Pick<Trace, 'doing' | 'memory' | 'card' | 'meter'> = () => ({});

  private readonly enabled = new URLSearchParams(location.search).get('guard') !== 'off';
  private readonly tab = tabId();
  private current = 'start';
  private stopped = false;
  private goingBack = false;
  private settled = false;
  private lasted = false;
  private timer = 0;
  /** Tiempo a la vista (ms) y desde cuándo corre; `null` si la página no se ve. */
  private seen = 0;
  private since: number | null = null;
  private enteredAt = Infinity;

  constructor() {
    let previous: Trace | null = null;
    let reopened = false;
    let memory = blank();
    // En un celular se ve una sola página a la vez: lo que quedó anotado murió, sea de la pestaña que sea.
    const single = matchMedia('(pointer: coarse)').matches;
    const works = this.update((m) => {
      for (const [tab, attempt] of Object.entries(m.open)) {
        // En una computadora, la de otra pestaña puede estar viva en otra ventana, o cerrada a mano mientras cargaba
        // (el navegador no espera a una página ocupada). La caída se ve al recargar la misma pestaña.
        if (!single && tab !== this.tab) {
          const beat = attempt.settled ? cfg.calmBeatSeconds : cfg.beatSeconds;
          if (Math.abs(Date.now() - attempt.at) > beat * cfg.missedBeats * 1000) delete m.open[tab];
          continue;
        }
        delete m.open[tab];
        previous = m.last = trace(attempt, tab === this.tab);
        this.countDeath(m, attempt.settled);
      }
      if (m.reopened === this.tab) {
        reopened = true;
        previous ??= m.last;
        m.reopened = null;
      }
      memory = m;
    });
    if (!works) return;
    this.reopened = reopened;
    this.previous = previous;
    this.last = memory.last;
    this.blocked = memory.deaths >= cfg.stopAfter;
    this.light = memory.mode === 'light' || (memory.mode === 'auto' && (memory.deaths >= cfg.lightAfter || memory.late >= cfg.lightAfterLate));
    if (this.blocked) return;

    // La página entera cuenta: también lo que tardó en llegar este código.
    if (document.visibilityState === 'visible') this.resume(0);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.resume();
      else this.pause();
    });
    window.addEventListener('pagehide', () => this.pause());
    // El navegador puede guardar la página al salir y devolverla tal cual con «atrás».
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && document.visibilityState === 'visible') this.resume();
    });
  }

  /** Ver `stage`, al final. */
  stage(name: string): void {
    if (name === this.current) return;
    this.current = name;
    if (name === 'play') this.enteredAt = Math.min(this.enteredAt, this.elapsed());
    this.write();
  }

  /** El juego se detuvo sin que se cierre la página. `died`: fue una caída, y cuenta como tal. */
  stop(reason: string, died: boolean): Trace {
    const end: Trace = { ...this.now(), reason };
    const counts = died && this.since !== null;
    this.pause();
    this.stopped = true;
    this.update((m) => {
      m.last = end;
      if (counts) this.countDeath(m, end.settled);
    });
    return end;
  }

  /**
   * Vuelve a abrir la página sola, en el mismo lugar y con lo que diga la cuenta. `false`: ya lo hizo hace menos de
   * `reopenEverySeconds`, van demasiadas muertes o no hay dónde anotarlo, y entonces decide la persona. Si nadie la
   * está mirando espera a que vuelva: iOS puede quitarle la tarjeta a una página escondida, y eso no cuenta.
   */
  startOver(): boolean {
    const seen = document.visibilityState === 'visible';
    let allowed = false;
    const saved = this.update((m) => {
      allowed = m.deaths < cfg.stopAfter && (!seen || Math.abs(Date.now() - m.reopenedAt) > cfg.reopenEverySeconds * 1000);
      if (!allowed) return;
      if (seen) m.reopenedAt = Date.now();
      m.reopened = this.tab;
    });
    if (!saved || !allowed) return false;
    this.goingBack = true;
    if (seen) this.open(true);
    else document.addEventListener('visibilitychange', () => this.open(true), { once: true });
    return true;
  }

  /** Ya se va a abrir otra vez: lo que falle mientras tanto es consecuencia. */
  get startingOver(): boolean {
    return this.goingBack;
  }

  /** El juego se detuvo porque sigue en otra pestaña (core/oneCity.ts): no es una caída ni deja rastro. */
  rest(): void {
    this.pause();
    this.stopped = true;
  }

  /** Lo mismo, en esta pestaña y donde estaba. */
  resumeHere(): void {
    this.open(true);
  }

  /** Vuelve a abrir la página en modo liviano o en calidad normal (solo porque alguien lo pidió). */
  reopen(mode: 'light' | 'normal'): void {
    const saved = this.update((m) => {
      m.mode = mode;
      // Si este intento también muere, se vuelve al aviso.
      m.deaths = Math.min(m.deaths, cfg.stopAfter - 1);
      if (mode === 'normal') m.late = 0;
    });
    this.open(saved, mode);
  }

  private open(saved: boolean, mode?: 'light' | 'normal'): void {
    const url = new URL(location.href);
    // Si ya se jugaba, se retoma donde quedó (player/lastPlace.ts) y no donde decía el link.
    if (saved && this.enteredAt < Infinity) for (const name of ['lat', 'lon']) url.searchParams.delete(name);
    const profiles = (url.searchParams.get('profile') ?? '').split(',').filter((name) => name && name !== 'light');
    // Sin dónde anotarlo, el modo va en el link.
    if (mode === 'light' && !saved) profiles.push('light');
    if (profiles.length) url.searchParams.set('profile', profiles.join(','));
    else url.searchParams.delete('profile');
    if (url.href === location.href) location.reload();
    // Sin dejar esta atrás: el navegador la guardaría entera, con lo que ocupa.
    else location.replace(url);
  }

  /** Lo que se eligió a mano vale hasta que ese modo muere: después decide otra vez la cuenta. */
  private countDeath(memory: Memory, settled: boolean): void {
    if (settled) memory.late++;
    else memory.deaths++;
    if (memory.mode === 'normal') memory.mode = 'auto';
  }

  private elapsed(): number {
    return this.seen + (this.since === null ? 0 : performance.now() - this.since);
  }

  private now(): Trace {
    return {
      stage: this.current,
      seconds: Math.round(this.elapsed() / 1000),
      settled: this.settled,
      renderer: this.renderer,
      profiles: document.documentElement.dataset.profiles ?? '',
      browser: browser(),
      version,
      ...this.describe(),
    };
  }

  private resume(since = performance.now()): void {
    if (this.stopped || this.since !== null) return;
    this.since = since;
    this.write();
    this.startBeat();
  }

  private pause(): void {
    if (this.since === null) return;
    this.seen = this.elapsed();
    this.since = null;
    window.clearInterval(this.timer);
    this.update((m) => delete m.open[this.tab]);
  }

  private startBeat(): void {
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.beat(), (this.settled ? cfg.calmBeatSeconds : cfg.beatSeconds) * 1000);
  }

  private beat(): void {
    if (!this.settled && this.elapsed() - this.enteredAt >= cfg.aliveSeconds * 1000) {
      this.settled = true;
      this.update((m) => {
        m.deaths = 0;
        // El modo que aguantó es el que se queda.
        m.mode = this.light ? 'light' : 'auto';
      });
      this.startBeat();
    }
    if (!this.lasted && this.elapsed() - this.enteredAt >= cfg.calmSeconds * 1000) {
      this.lasted = true;
      this.update((m) => {
        // En liviano no se sabe si el normal aguantaría: ahí se queda hasta que lo cambien.
        if (!this.light) m.late = 0;
      });
    }
    this.write();
  }

  private write(): void {
    if (this.since === null) return;
    this.update((m) => {
      m.open[this.tab] = { ...this.now(), at: Date.now() };
    });
  }

  /** Lee, cambia y guarda (otra pestaña pudo escribir entre medio); `false` si no se pudo. */
  private update(change: (memory: Memory) => void): boolean {
    if (!this.enabled) return false;
    try {
      const memory = load();
      change(memory);
      localStorage.setItem(cfg.storageKey, JSON.stringify(memory));
      return true;
    } catch {
      return false;
    }
  }
}

export const bootGuard = new BootGuard();

/**
 * Marca lo que empieza a cargarse, para saber qué llegaba si la página muere (una escritura por etapa). Su nombre
 * a la vista sale de config/game.json → `bootGuard.stages`; sin él se ve tal cual. `play` es «ya en el juego, sin
 * nada pesado en camino»: la primera vez empieza a correr el tiempo de prueba.
 */
export const stage = (name: string): void => bootGuard.stage(name);
