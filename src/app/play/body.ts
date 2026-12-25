import type { Controls } from '../../core/controls';
import type { FollowCamera } from '../../player/camera';
import type { PlayerController } from '../../player/controller';
import type { Driving } from '../../vehicles/driving';
import type { Subject } from '../cameraSubject';
import type { Collisions } from '../collisions';
import type { Figure } from '../figure';
import type { KeyHints } from '../keyHints';

interface Parts {
  controls: Controls;
  player: PlayerController;
  driving: Driving;
  collisions: Collisions;
  hints: KeyHints;
  figure: Figure;
  follow: FollowCamera;
  /** A quién sigue la cámara. */
  subject: Subject;
}

/** Quien juega, a pie o en su carro, y la cámara detrás. */
export class Body {
  constructor(private readonly parts: Parts) {}

  /** Cada cuadro, antes que el mundo: lo demás se pone al día según dónde quedó la cámara. */
  update(dt: number): void {
    const { controls, driving, hints, figure, follow, subject } = this.parts;
    this.move(dt);
    driving.updateHeadlights();
    hints.update();
    figure.sync(dt, follow.firstPerson);
    follow.update(dt, controls, subject.now());
  }

  private move(dt: number): void {
    const { controls, player, driving, collisions, follow } = this.parts;
    if (driving.active) {
      driving.update(dt, controls, player);
      return;
    }
    player.update(dt, controls, follow.yaw);
    // El carro estacionado también se mueve: puede venir rodando.
    driving.update(dt, controls, player);
    collisions.leave();
  }
}
