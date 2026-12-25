import type { Controls } from '../../core/controls';
import type { Boarding } from '../boarding';
import type { CharacterSwitch } from '../characterSwitch';

/** Las teclas de quien juega que no son de moverse: cambiar de personaje y el carro. */
export class Actions {
  constructor(
    private readonly controls: Controls,
    private readonly characters: CharacterSwitch,
    private readonly boarding: Boarding,
  ) {}

  /** Cada cuadro, antes de moverse. */
  update(): void {
    const { controls, characters, boarding } = this;
    if (controls.consume('character')) void characters.next();
    if (controls.consume('vehicle')) boarding.toggle();
  }
}
