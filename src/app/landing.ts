import type { GameConfig } from '../core/types';
import type { FollowCamera } from '../player/camera';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import type { Driving } from '../vehicles/driving';
import { type ArrivalGround, streetArrival } from '../world/arrival';

/** Dónde y cómo se aparece al llegar de un viaje, a pie o en el carro. */
export class Landing {
  constructor(
    private readonly player: PlayerController,
    private readonly follow: FollowCamera,
    private readonly driving: Driving,
    private readonly hud: Hud,
    /** Lo que hay que saber del lugar para llegar a la calle y no a un techo. */
    private readonly ground: ArrivalGround,
    private readonly cfg: GameConfig['arrival'],
  ) {}

  /** `street`: se llega a la calle y no al techo, con la cámara donde hay espacio (ver world/arrival.ts). */
  at(toX: number, toZ: number, street: boolean): void {
    const { player, follow, driving, hud } = this;
    const spot = street ? streetArrival(toX, toZ, follow.yaw, this.cfg, this.ground) : null;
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
  }
}
