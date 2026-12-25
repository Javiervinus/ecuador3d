import type * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import type { Avatar } from '../player/avatar';
import type { PlayerController } from '../player/controller';
import { createGlider } from '../player/glider';
import type { Driving } from '../vehicles/driving';

/** El personaje que se ve. Cada modelo lleva su propia ala delta (el trapecio depende de su altura). */
export class Figure {
  private readonly gliders = new Map<Avatar, THREE.Group>();

  constructor(
    public avatar: Avatar,
    private readonly scene: THREE.Scene,
    private readonly player: PlayerController,
    private readonly driving: Driving,
    private readonly gliderCfg: GameConfig['glider'],
  ) {
    scene.add(avatar.root);
  }

  gliderOf(a: Avatar): THREE.Group {
    let g = this.gliders.get(a);
    if (!g) {
      g = createGlider(this.gliderCfg, a.height);
      g.visible = false;
      a.root.add(g);
      this.gliders.set(a, g);
    }
    return g;
  }

  /** Cambia el que se ve por otro que ya está listo. */
  show(next: Avatar): void {
    this.avatar.root.removeFromParent();
    this.avatar = next;
    this.scene.add(next.root);
  }

  /** Pose y animación del personaje según lo que está haciendo. */
  sync(dt: number, firstPerson: boolean): void {
    const { avatar, player } = this;
    const glider = this.gliderOf(avatar);
    const gliding = player.mode === 'glide';
    if (player.mode !== 'drive') {
      avatar.root.position.copy(player.position);
      avatar.root.rotation.y = player.facing;
    }
    glider.visible = gliding;
    glider.rotation.set(gliding ? -player.glide.pitch * 0.5 : 0, 0, gliding ? -player.glide.bank : 0);
    this.play();
    // Postura del estado (acostado bajo el ala, de cara al muro al trepar…) y alabeo al planear.
    avatar.setLean(-avatar.posePitch(avatar.state ?? 'idle'), gliding ? -player.glide.bank : 0);
    avatar.update(dt);
    // En primera persona a pie no se ve el cuerpo; manejando sí (manos al volante), sin la cabeza.
    const body = this.driving.active && avatar.hasHead;
    avatar.root.visible = !firstPerson || body;
    avatar.setHeadHidden(firstPerson && body);
  }

  private play(): void {
    const { avatar, player } = this;
    const speed = player.horizontalSpeed;
    if (player.mode === 'drive') avatar.play('drive');
    else if (player.mode === 'glide') avatar.play('glide');
    else if (player.mode === 'climb') avatar.play('climb', Math.abs(player.velocity.y));
    else if (player.mode === 'swim') avatar.play(speed > 0.3 ? 'swim' : 'swimIdle', speed);
    else if (player.mode === 'air') avatar.play('jump');
    else if (speed < 0.3) avatar.play('idle');
    else avatar.play(speed > avatar.cfg.runThreshold ? 'run' : 'walk', speed);
  }
}
