import type { FrameBudget } from '../core/frameBudget';
import type { Hud } from '../ui/hud';
import type { Landing } from './landing';

interface Parts {
  /** Carga lo de alrededor de un punto antes de llegar (para caer en el techo correcto). */
  bring(x: number, z: number): Promise<unknown>;
  /** Ya nadie va a otra parte: las cargas siguen desde ese punto. */
  settle(x: number, z: number): void;
  budget: FrameBudget;
  landing: Landing;
  hud: Hud;
  /** Deja la marca en el destino. */
  pin(x: number, z: number): void;
}

/** Los viajes: se carga el destino, se llega y, si se buscó un punto, queda marcado. */
export class Trips {
  /** Viajes en camino: mientras tanto no se carga ni se suelta nada alrededor del jugador, que borraría lo del destino. */
  underway = 0;
  /** El último viaje pedido: uno anterior que termina después no mueve al jugador ni suelta lo del nuevo. */
  private last = 0;

  constructor(private readonly parts: Parts) {}

  /** Teletransporte. `street`: a la calle y no al techo. */
  async teleport(x: number, z: number, label?: string, street = false): Promise<boolean> {
    if (!(await this.prepare(x, z))) return false;
    this.parts.landing.at(x, z, street);
    if (label) this.parts.hud.toast(`→ ${label}`);
    return true;
  }

  /** Teletransporte a un destino buscado, dejando la marca en el punto exacto. */
  async goTo(x: number, z: number, label: string, street = false): Promise<void> {
    if (await this.teleport(x, z, label, street)) this.parts.pin(x, z);
  }

  /** Carga el destino. Dice si nadie pidió otro mientras tanto. */
  private async prepare(x: number, z: number): Promise<boolean> {
    const { bring, settle, budget } = this.parts;
    const trip = ++this.last;
    this.underway++;
    try {
      await budget.during(bring(x, z));
    } finally {
      this.underway--;
    }
    if (trip !== this.last) return false;
    settle(x, z);
    return true;
  }
}
