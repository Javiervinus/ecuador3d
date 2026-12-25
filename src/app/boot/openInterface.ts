import game from '../../../config/game.json';
import { bootGuard } from '../../core/bootGuard';
import { activeProfiles } from '../../core/profile';
import type { TimeOfDay } from '../../render/timeOfDay';
import { Clock } from '../../ui/clock';
import { element } from '../../ui/element';
import type { Hud } from '../../ui/hud';
import type { Search } from '../../ui/search';
import { PauseMenu } from '../../ui/pauseMenu';
import { placeDirectory } from '../../ui/places';
import type { Water } from '../../world/water';
import { openFinder } from '../finder';
import { Maps } from '../maps';
import { ControlsPage, fillPause, labelKeys } from '../pauseContent';
import { ScreenKeys } from '../screenKeys';
import { Screens } from '../screens';
import { Sharing } from '../sharing';
import type { Trips } from '../trips';
import { Whereabouts } from '../whereabouts';
import type { Playing } from './openPlayer';
import type { Tools } from './tools';

interface Parts {
  container: HTMLElement;
  hud: Hud;
  tools: Tools;
  daytime: TimeOfDay;
  water: Water;
  playing: Playing;
  trips: Trips;
}

/** Lo que va encima del juego: los mapas, la pausa, el reloj, la búsqueda y sus teclas. */
export interface Interface {
  maps: Maps;
  pauseMenu: PauseMenu;
  controlsPage: ControlsPage;
  screens: Screens;
  screenKeys: ScreenKeys;
  clock: Clock;
  where: Whereabouts;
  sharing: Sharing;
  search: Search;
}

/** `canSwitch`: hay más de un personaje. */
export function openInterface({ container, hud, tools, daytime, water, playing, trips }: Parts, canSwitch: boolean): Interface {
  const { manifest, manifestUrl, geo } = tools;
  const { controls, touch, settings, player, driving, follow } = playing;
  const directory = placeDirectory(manifest, manifestUrl);
  /** Ir a un lugar desde la pausa o el mapa grande: se vuelve al juego y se viaja. */
  const travel = ({ ax, az, name }: { ax: number; az: number; name: string }): void => {
    screens.set('play');
    void trips.goTo(ax, az, name);
  };
  const pauseMenu = new PauseMenu(element('pause'), element('pause-menu'), {
    resume: () => screens.set('play'),
    openMap: () => screens.set('map'),
    goTo: travel,
    selectTime: (id) => daytime.select(id),
    toast: (message) => hud.toast(message),
    leaveLight: activeProfiles.includes('light') ? () => bootGuard.reopen('normal') : null,
  });
  const maps = new Maps(
    { ...tools, water: water.polygons, directory },
    {
      open: () => screens.set('map'),
      close: () => screens.closeMap(),
      goTo: travel,
      teleport: (x, z) => {
        screens.set('play');
        void trips.teleport(x, z, 'Teletransporte');
      },
    },
  );
  const where = new Whereabouts(player, driving, follow);
  const sharing = new Sharing(geo, game.hud.mapsUrl, manifest.name);
  const screens = new Screens({ pauseMenu, bigMap: maps.big, controls, touch, at: where, sharing }, container, game.hud.lockGraceMs);
  const clock = new Clock(element('clock'), () => daytime.cycle());
  fillPause(pauseMenu, manifest, directory, daytime, settings, controls);
  const controlsPage = new ControlsPage(pauseMenu, controls, touch, player, settings, canSwitch);
  labelKeys(controls);
  controlsPage.followTouch(hud);
  const screenKeys = new ScreenKeys(controls, screens, pauseMenu, daytime, settings, hud);
  const search = openFinder({ manifest, manifestUrl, geo, hud, player, trips, screens });
  return { maps, pauseMenu, controlsPage, screens, screenKeys, clock, where, sharing, search };
}
