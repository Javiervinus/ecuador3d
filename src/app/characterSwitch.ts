import type { Avatar } from '../player/avatar';
import type { Roster } from '../player/characters';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import type { Driving } from '../vehicles/driving';
import type { Figure } from './figure';

interface Parts {
  roster: Roster;
  figure: Figure;
  player: PlayerController;
  driving: Driving;
  hud: Hud;
  /** Sube el modelo y compila sus shaders (también los de sombra) antes de que aparezca. */
  prepare(avatar: Avatar): Promise<void>;
  /** Ya es otro: lo que depende de lo que sabe hacer se escribe de nuevo. */
  changed(): void;
}

/** El cambio de personaje: descarga el siguiente la primera vez, y aparece cuando está listo. */
export class CharacterSwitch {
  private busy = false;

  constructor(private readonly parts: Parts) {}

  async next(): Promise<void> {
    const { roster, figure, player, driving, hud, prepare, changed } = this.parts;
    if (this.busy || roster.list.length < 2) return;
    if (driving.active) {
      hud.toast('Bájate del carro para cambiar de personaje');
      return;
    }
    this.busy = true;
    const next = roster.after(player.character);
    const slow = window.setTimeout(() => hud.toast(`Cargando ${next.name}…`), 150);
    try {
      const avatar = await roster.avatar(next);
      figure.gliderOf(avatar);
      if (avatar !== figure.avatar && !avatar.root.parent) await prepare(avatar);
      if (driving.active) return;
      figure.show(avatar);
      player.setCharacter(next);
      roster.remember(next);
      hud.toast(next.name);
      changed();
    } catch (err) {
      console.error(err);
      hud.toast(`No se pudo cargar ${next.name}`);
    } finally {
      window.clearTimeout(slow);
      this.busy = false;
    }
  }
}
