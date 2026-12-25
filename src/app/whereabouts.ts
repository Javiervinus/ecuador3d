import type { FollowCamera } from '../player/camera';
import type { PlayerController } from '../player/controller';
import type { Place } from '../player/lastPlace';
import type { BigMapPlayer } from '../ui/bigMap';
import type { MinimapSubject } from '../ui/minimap';
import type { Driving } from '../vehicles/driving';

/** Dónde está y cómo va quien juega, a pie o en su carro. */
export class Whereabouts {
  /** Siempre el mismo: se pide en cada cuadro. */
  private readonly subject: MinimapSubject = { x: 0, z: 0, facing: 0, cameraYaw: 0, speed: 0 };

  constructor(
    private readonly player: PlayerController,
    private readonly driving: Driving,
    private readonly view: FollowCamera,
  ) {}

  /** Para volver aquí la próxima vez. */
  place(): Place {
    const car = this.driving.active ? this.driving.car : null;
    const p = car ? car.position : this.player.position;
    return { x: p.x, z: p.z, yaw: car ? car.heading : this.view.yaw, driving: car !== null };
  }

  /** Para el mapa grande. */
  onMap(): BigMapPlayer {
    const { position, facing } = this.player;
    return { x: position.x, z: position.z, facing, cameraYaw: this.view.yaw };
  }

  /** Para el minimapa. */
  onRadar(): MinimapSubject {
    const { subject, player } = this;
    subject.x = player.position.x;
    subject.z = player.position.z;
    subject.facing = player.facing;
    subject.cameraYaw = this.view.yaw;
    subject.speed = this.speed();
    return subject;
  }

  /** Velocidad que se muestra (m/s): la del carro, la del vuelo o la del paso. */
  speed(): number {
    const { player, driving } = this;
    const car = driving.active ? driving.car : null;
    if (car) return car.speed;
    return player.mode === 'glide' ? player.velocity.length() : player.horizontalSpeed;
  }
}
