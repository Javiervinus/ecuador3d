import game from '../../config/game.json';
import type { Controls } from '../core/controls';
import type { Settings } from '../core/settings';
import type { WorldManifest } from '../core/types';
import type { PlayerController } from '../player/controller';
import type { TimeOfDay } from '../render/timeOfDay';
import type { Hud } from '../ui/hud';
import { element } from '../ui/element';
import { controlSections } from '../ui/legend';
import type { PauseMenu, TimeCard } from '../ui/pauseMenu';
import type { placeDirectory } from '../ui/places';
import type { TouchControls } from '../ui/touch';
import { PhotoFacades } from '../world/photoFacades';

/** Lo que dice la pausa de esta ciudad: su nombre, sus lugares, sus horas, los ajustes y los créditos. */
export function fillPause(pauseMenu: PauseMenu, manifest: WorldManifest, directory: ReturnType<typeof placeDirectory>, daytime: TimeOfDay, settings: Settings, controls: Controls): void {
  const { app, facades, hud } = game;
  const cards: Record<string, Omit<TimeCard, 'id' | 'label' | 'time'>> = hud.timeCards;
  pauseMenu.setWorldName(manifest.name, app.subtitle);
  pauseMenu.setPlaces(directory.categories, directory.entries);
  pauseMenu.setTimes(
    daytime.presets.map((preset) => {
      const card = cards[preset.id];
      if (!card) throw new Error(`config/game.json → hud.timeCards no tiene la hora "${preset.id}"`);
      return { id: preset.id, label: preset.label, time: preset.time, ...card };
    }),
    daytime.current.id,
  );
  pauseMenu.setSettings(settings, (action) => controls.label(action));
  pauseMenu.setCredits(app.name, app.about, app.source, [...manifest.attributions, ...app.attributions], PhotoFacades.credits(facades));
}

/** Las teclas que se ven en el minimapa, el reloj, la pausa y el mapa salen de la config. */
export function labelKeys(controls: Controls): void {
  for (const [id, action] of [
    ['map-key', 'map'],
    ['pause-map-key', 'map'],
    ['bigmap-key', 'map'],
    ['clock-key', 'timeOfDay'],
    ['pause-keys', 'pause'],
  ] as const) {
    element(id).textContent = controls.label(action);
  }
}

/** La pestaña de los controles: los del teclado según el personaje, o los táctiles. */
export class ControlsPage {
  constructor(
    private readonly pauseMenu: PauseMenu,
    private readonly controls: Controls,
    private readonly touch: TouchControls,
    private readonly player: PlayerController,
    private readonly settings: Settings,
    private readonly canSwitch: boolean,
  ) {
    this.write();
  }

  write(): void {
    const { touch, controls, player, canSwitch, settings } = this;
    this.pauseMenu.setControls(touch.isEnabled ? game.touch.help : controlSections(controls, player.character, canSwitch, settings));
  }

  /** Al jugar con los dedos cambian también los textos de ayuda. */
  followTouch(hud: Hud): void {
    this.touch.onEnable(() => {
      element('pause-hint').textContent = game.touch.pauseHint;
      this.write();
      if (matchMedia('(orientation: portrait)').matches) hud.toast(game.touch.portraitHint, game.touch.portraitHintMs);
    });
  }
}
