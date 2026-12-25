import type { Controls } from '../core/controls';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import { legendFor } from '../ui/legend';
import type { TouchContext, TouchControls } from '../ui/touch';
import type { Driving } from '../vehicles/driving';

/** Lo que se puede hacer ahora mismo, a la vista: la leyenda de teclas y los botones táctiles. */
export class KeyHints {
  private shown = '';

  constructor(
    private readonly hud: Hud,
    private readonly controls: Controls,
    private readonly touch: TouchControls,
    private readonly player: PlayerController,
    private readonly driving: Driving,
    private readonly canSwitch: boolean,
  ) {
    this.legend();
    hud.setSpeedKeys(controls.label('speedDown'), controls.label('speedUp'));
  }

  /** La leyenda, si cambió de personaje o se subió o bajó del carro. */
  legend(): void {
    const { player, driving } = this;
    const key = `${player.character.id}:${driving.active}`;
    if (key === this.shown) return;
    this.shown = key;
    this.hud.setLegend(legendFor(this.controls, player.character, driving.active ? driving.car : null, this.canSwitch));
  }

  /** Cada cuadro. */
  update(): void {
    this.legend();
    this.touch.setContext(this.context(), this.player.character.abilities);
  }

  /** Qué botones táctiles corresponden a lo que está haciendo el jugador. */
  private context(): TouchContext {
    if (this.driving.active) return 'drive';
    const { mode } = this.player;
    return mode === 'glide' || mode === 'climb' ? mode : 'walk';
  }
}
