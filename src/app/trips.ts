import type { Course } from '../core/course';
import type { FrameBudget } from '../core/frameBudget';
import type { GameConfig } from '../core/types';
import type { FollowCamera } from '../player/camera';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import type { Driving } from '../vehicles/driving';
import { type ArrivalGround, streetArrival } from '../world/arrival';
import type { Around } from './around';

interface Parts {
  around: Around;
  budget: FrameBudget;
  course: Course;
  player: PlayerController;
  follow: FollowCamera;
  driving: Driving;
  hud: Hud;
  /** Lo que hay que saber del lugar para llegar a la calle y no a un techo. */
  ground: ArrivalGround;
}

/** Los viajes: se carga el destino, se llega a pie o en el carro y, si se buscó un punto, queda marcado. */
export class Trips {
  /** Viajes en camino: mientras tanto no se carga ni se suelta nada alrededor del jugador, que borraría lo del destino. */
  underway = 0;
  /** El último viaje pedido: uno anterior que termina después no mueve al jugador ni suelta lo del nuevo. */
  private last = 0;

  constructor(
    private readonly parts: Parts,
    private readonly cfg: GameConfig['arrival'],
    /** Deja la marca en el destino. */
    private readonly pin: (x: number, z: number) => void,
  ) {}

  /** Teletransporte. `street`: se llega a la calle y no al techo, con la cámara donde hay espacio (ver world/arrival.ts). */
  async teleport(toX: number, toZ: number, label?: string, street = false): Promise<boolean> {
    if (!(await this.prepare(toX, toZ))) return false;
    const { player, follow, driving, hud, ground } = this.parts;
    const spot = street ? streetArrival(toX, toZ, follow.yaw, this.cfg, ground) : null;
    const { x, z } = spot ?? { x: toX, z: toZ };
    if (spot) {
      follow.yaw = spot.yaw;
      player.facing = spot.yaw;
    }
    if (driving.active && !driving.relocate(player, x, z, follow.yaw)) {
      player.teleport(x, z);
      hud.toast('El carro no cabe ahí: llegaste a pie');
    } else if (!driving.active) {
      player.teleport(x, z);
    }
    follow.snap();
    if (label) hud.toast(`→ ${label}`);
    return true;
  }

  /** Teletransporte a un destino buscado, dejando la marca en el punto exacto. */
  async goTo(x: number, z: number, label: string, street = false): Promise<void> {
    if (await this.teleport(x, z, label, street)) this.pin(x, z);
  }

  /** Carga lo de alrededor de un punto antes de llegar (para caer en el techo correcto). Dice si nadie pidió otro mientras tanto. */
  private async prepare(x: number, z: number): Promise<boolean> {
    const { around, budget, course } = this.parts;
    const trip = ++this.last;
    this.underway++;
    try {
      await budget.during(around.bring(x, z));
    } finally {
      this.underway--;
    }
    if (trip !== this.last) return false;
    course.stop();
    around.settle(x, z, course);
    return true;
  }
}
