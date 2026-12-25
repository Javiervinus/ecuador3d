import type { FrameBudget } from '../core/frameBudget';
import { nextFrame } from '../core/pace';
import { wait } from '../core/retry';
import type { Hud } from '../ui/hud';
import type { Landing } from './landing';

interface Parts {
  /** Lo que tapa el juego mientras se viaja. */
  curtain: { close(label?: string): Promise<void>; open(): void };
  /** Suelta lo de donde se sale y empieza a pedir lo de `heading`. */
  leave(): void;
  /** Carga lo de alrededor de un punto antes de llegar (para caer en el techo correcto). */
  bring(x: number, z: number): Promise<unknown>;
  /** Al abrir el juego: las cargas siguen desde ese punto. */
  settle(x: number, z: number): void;
  /** ¿Ya está completo lo que se ve desde donde se llegó? */
  whole(): boolean;
  /** Cuánto se espera por eso, a lo más, con las calles y las casas ya puestas (s). */
  patience: number;
  /** Cuánto dura un viaje, a lo más (s): si la red se cuelga se llega igual, y lo que falte aparece allá. */
  longest: number;
  budget: FrameBudget;
  landing: Landing;
  hud: Hud;
  /** Cuánto se queda el aviso de que el carro no cupo (ms): es largo y se lee recién llegado. */
  carNoticeMs: number;
  /** Deja la marca en el destino. */
  pin(x: number, z: number): void;
}

const CAR_LEFT = 'El carro no cabe ahí: llegaste a pie';

/** Los viajes: se carga el destino, se llega y, si se buscó un punto, queda marcado. */
export class Trips {
  /** A dónde se está yendo. Mientras tanto se carga alrededor de ese punto y no del jugador. */
  heading: { readonly x: number; readonly z: number } | null = null;
  /** El último viaje pedido: uno anterior que termina después no mueve al jugador ni abre el telón del nuevo. */
  private last = 0;

  constructor(private readonly parts: Parts) {}

  /** A donde se empieza, detrás de la pantalla de carga: por lo que se ve espera ella. */
  async begin(x: number, z: number, street: boolean): Promise<void> {
    const { bring, settle, budget, landing } = this.parts;
    await budget.during(bring(x, z));
    settle(x, z);
    landing.at(x, z, street);
  }

  /**
   * Teletransporte. `street`: a la calle y no al techo. Primero se suelta lo de aquí y después se pide lo de allá: con
   * los dos sitios a la vez sube el pico de memoria. Dice si se llegó: `false` si mientras tanto se pidió otro.
   */
  async teleport(x: number, z: number, label?: string, street = false): Promise<boolean> {
    const { curtain, leave, bring, longest, budget, landing } = this.parts;
    const trip = ++this.last;
    let carLeft = false;
    await curtain.close(label);
    if (trip !== this.last) return false;
    this.heading = { x, z };
    try {
      leave();
      await budget.during(Promise.race([bring(x, z), wait(longest)]));
      if (trip !== this.last) return false;
      carLeft = landing.at(x, z, street);
      this.heading = null;
      await budget.during(this.arrive());
      if (trip !== this.last) return false;
    } finally {
      if (trip === this.last) {
        this.heading = null;
        curtain.open();
      }
    }
    this.tell(label, carLeft);
    return true;
  }

  /** Teletransporte a un destino buscado, dejando la marca en el punto exacto. */
  async goTo(x: number, z: number, label: string, street = false): Promise<void> {
    if (await this.teleport(x, z, label, street)) this.parts.pin(x, z);
  }

  /** Un solo aviso, con el telón ya abierto: detrás de él nadie lo lee. */
  private tell(label: string | undefined, carLeft: boolean): void {
    const { hud, carNoticeMs } = this.parts;
    const place = label && `→ ${label}`;
    if (carLeft) hud.toast([place, CAR_LEFT].filter(Boolean).join('. '), carNoticeMs);
    else if (place) hud.toast(place);
  }

  /** Ya allá, detrás del telón: espera lo que se ve. */
  private async arrive(): Promise<void> {
    const { whole, patience } = this.parts;
    const until = performance.now() + patience * 1000;
    // Lo que se ve desde ahí lo pide el primer cuadro.
    await nextFrame();
    do await nextFrame();
    while (!whole() && performance.now() < until);
  }
}
