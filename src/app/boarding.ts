import type { Controls } from '../core/controls';
import type { FollowCamera } from '../player/camera';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import type { Driving } from '../vehicles/driving';
import type { Figure } from './figure';

interface Parts {
  controls: Controls;
  player: PlayerController;
  driving: Driving;
  figure: Figure;
  follow: FollowCamera;
  hud: Hud;
}

/** Subirse al carro y bajarse. Lo que no se puede, se dice. */
export class Boarding {
  constructor(private readonly parts: Parts) {}

  /** La tecla del carro. */
  toggle(): void {
    this.say(this.change());
  }

  /** Se baja, si está en el carro. */
  leave(): void {
    if (this.parts.driving.active) this.change();
  }

  /** Si ibas manejando cuando cerraste la página, sigues en el carro. */
  resume(): void {
    const { player, driving, figure, follow } = this.parts;
    this.say(driving.board(player, figure.avatar, follow.yaw, true));
    follow.snap();
  }

  private change(): string | null {
    const { controls, player, driving, figure, follow } = this.parts;
    return driving.toggle(player, figure.avatar, follow.yaw, controls.label('character'));
  }

  private say(message: string | null): void {
    if (message) this.parts.hud.toast(message);
  }
}
