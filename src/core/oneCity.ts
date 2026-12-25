import game from '../../config/game.json';

const cfg = game.oneCity;

/** Cuando alguien la mira: Safari abre por adelantado, escondida, la página que cree que se va a elegir. */
const seen = (): Promise<unknown> | null =>
  document.visibilityState === 'visible' ? null : new Promise((ok) => document.addEventListener('visibilitychange', ok, { once: true }));

/**
 * Una sola pestaña del juego dibuja a la vez. Safari guarda las gráficas de todas en un mismo proceso, y en un teléfono
 * la segunda ciudad ya no cabe: pierden la tarjeta las dos.
 *
 * El turno es un candado del navegador (Web Locks): lo tiene una pestaña y lo suelta sola al cerrarse. La que se abre
 * avisa a las demás (`BroadcastChannel`), y la que lo tenía suelta la tarjeta antes de entregarlo. Eso pasa al instante
 * si está despierta. iOS congela las de atrás y ahí el aviso no llega: a los `waitMs` la nueva se lo queda igual
 * (`steal`), y la otra se entera al volver a mirarla. Si para entonces la nueva ya se cerró, lo recupera y sigue donde
 * estaba. Salir a otra app no cambia nada: nadie más pide el turno. Una página que nadie mira tampoco lo pide.
 *
 * Con `?guard=off` (para medir) o en un navegador sin candados no hay turnos.
 */
export class Turn {
  /** Ya se puede encender la tarjeta. */
  readonly ready: Promise<void>;
  private gone = false;
  private leave: (() => void) | null = null;
  private free = (): void => {};

  constructor() {
    const measuring = new URLSearchParams(location.search).get('guard') === 'off';
    this.ready = measuring || !navigator.locks || !globalThis.BroadcastChannel ? Promise.resolve() : this.take();
  }

  /** Qué hacer cuando otra pestaña se lleva el turno: soltar la tarjeta, sin esperar nada. */
  onGone(leave: () => void): void {
    this.leave = leave;
    if (this.gone) leave();
  }

  private async take(): Promise<void> {
    const others = new BroadcastChannel(cfg.name);
    let mine = false;
    // Un aviso viejo es de cuando esta página estaba congelada: el que lo mandó ya se quedó con el turno.
    others.onmessage = ({ data }: MessageEvent<number>) => {
      if (mine && Math.abs(Date.now() - data) < cfg.waitMs) this.give();
    };
    await seen();
    const asked = this.ask();
    others.postMessage(Date.now());
    if (!(await asked)) await this.hold({ steal: true });
    mine = true;
    // Vuelve con «atrás»: el navegador pudo soltar el candado mientras la tenía guardada.
    window.addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      this.free();
      void this.recover();
    });
  }

  /** Lo pide y espera un rato a que lo suelten. */
  private async ask(): Promise<boolean> {
    const patience = new AbortController();
    const timer = window.setTimeout(() => patience.abort(), cfg.waitMs);
    const got = await this.hold({ signal: patience.signal });
    window.clearTimeout(timer);
    return got;
  }

  /** `true` cuando lo tiene; `false` si no se lo dieron. */
  private hold(how: LockOptions): Promise<boolean> {
    return new Promise((answer) => {
      let held = false;
      navigator.locks
        .request(cfg.name, how, () => {
          held = true;
          answer(true);
          return new Promise<void>((free) => (this.free = free));
        })
        .catch(() => {
          answer(false);
          if (held) void this.recover();
        });
    });
  }

  /** Se lo quitaron: si ya está libre, sigue como si nada. */
  private async recover(): Promise<void> {
    if (!this.gone && !(await this.ask())) this.give();
  }

  private give(): void {
    if (this.gone) return;
    this.gone = true;
    this.leave?.();
    this.free();
  }
}
