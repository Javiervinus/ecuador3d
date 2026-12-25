import type { Hud } from '../../ui/hud';
import { CharacterSwitch } from '../characterSwitch';
import { rainWith } from '../rain';
import type { FirstAsks } from './firstAsks';
import type { Loaded } from './loadCity';
import { type Interface, openInterface } from './openInterface';
import { openPlayer, type Playing } from './openPlayer';
import type { Drawing } from './openRenderer';
import { openTrips, type Travel } from './openTrips';
import { type Solid, solidCity } from './solid';

interface Parts {
  container: HTMLElement;
  hud: Hud;
  first: Pick<FirstAsks, 'manifest' | 'roster' | 'character'>;
  drawing: Drawing;
  loaded: Pick<Loaded, 'city' | 'avatar'>;
}

/** Quien juega en la ciudad, y con qué. */
export interface Game {
  solid: Solid;
  playing: Playing;
  travel: Travel;
  ui: Interface;
  characters: CharacterSwitch;
}

export function openGame({ container, hud, first, drawing, loaded }: Parts): Game {
  const { manifest, roster, character } = first;
  const { stage, tools } = drawing;
  const { scene, camera, daytime, programs } = stage;
  const { city, avatar } = loaded;
  const canSwitch = roster.list.length > 1;
  const solid = solidCity(city, manifest, tools.geo);
  const playing = openPlayer({ container, scene, camera, hud, city, solid, character, avatar }, canSwitch);
  const { settings, figure, player, driving, hints } = playing;
  rainWith(settings);
  const { uploads } = tools;
  const characters = new CharacterSwitch({
    roster,
    figure,
    player,
    driving,
    hud,
    prepare: async (next) => {
      await uploads.textures(next.textures());
      await uploads.tree(next.root);
      await programs.whole(next.root);
    },
    changed: () => {
      hints.legend();
      ui.controlsPage.write();
    },
  });
  const travel = openTrips({ scene, camera, tools, city, solid, playing, hud, pinned: (x, z) => ui.maps.pin(x, z) });
  const ui = openInterface({ container, hud, tools, daytime, water: city.water, playing, trips: travel.trips }, canSwitch);
  return { solid, playing, travel, ui, characters };
}
