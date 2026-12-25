import type { LastPlace } from '../../player/lastPlace';
import type { Hud } from '../../ui/hud';
import { keepLastWords } from '../lastWords';
import { type MeterCode, openMeter } from '../meter';
import { followSize } from '../play/followSize';
import type { Loop } from '../play/loop';
import { leaveStill, uploadBeforeSeen } from './atRest';
import type { Loaded } from './loadCity';
import type { Game } from './openGame';
import { openLoop } from './openLoop';
import type { Drawing } from './openRenderer';
import { openView } from './openView';
import { startWork } from './startWork';

interface Parts {
  container: HTMLElement;
  hud: Hud;
  drawing: Drawing;
  loaded: Loaded;
  opened: Game;
  /** Dónde se empieza. */
  start: { x: number; z: number };
  lastPlace: LastPlace;
  /** Qué se mide y con qué, si se abrió para eso. */
  measuring: { what: string; code: Promise<MeterCode | null> } | null;
}

/** Con lo cercano puesto: lo que falta sigue llegando detrás de la pantalla de carga, y cada cuadro ya sabe qué hacer. */
export async function startPlaying({ container, hud, drawing, loaded, opened, start, lastPlace, measuring }: Parts): Promise<Loop> {
  const { card, stage, tools } = drawing;
  const { scene, camera, quality } = stage;
  const { city } = loaded;
  const { playing, travel } = opened;
  const { trips, course } = travel;
  const { entry, view } = openView({ drawing, city, playing, course, hud });
  followSize(container, camera, quality, () => (view.stale = true));
  container.focus();
  startWork({ entry, drawing, loaded, opened, hud, start });
  leaveStill(city);
  uploadBeforeSeen(scene, tools.uploads, city.monuments, trips);
  const code = measuring && (await measuring.code);
  const meter = code ? openMeter(code, { what: measuring.what, drawing, opened, entered: entry.entered.given }) : null;
  keepLastWords({ card, entry, heightmap: city.heightmap, playing, meter });
  return openLoop({ drawing, city, opened, entry, view, hud, lastPlace, meter });
}
