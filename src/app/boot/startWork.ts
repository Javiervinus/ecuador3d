import game from '../../../config/game.json';
import { stage as reached } from '../../core/bootGuard';
import type { Hud } from '../../ui/hud';
import { openGuide } from '../guide';
import { workBehind } from './behind';
import type { EntryGate } from './entryGate';
import { Errands } from './errands';
import type { Loaded } from './loadCity';
import { bringTextures, prepareAround } from './nearby';
import type { Game } from './openGame';
import type { Drawing } from './openRenderer';
import { StreetLife } from './streetLife';

interface Parts {
  entry: EntryGate;
  drawing: Drawing;
  loaded: Loaded;
  opened: Game;
  hud: Hud;
  /** Dónde se empieza. */
  start: { x: number; z: number };
}

/** Lo que falta de la ciudad, en el orden en que se hace: detrás de la pantalla de carga y luego ya jugando. */
export function startWork({ entry, drawing, loaded, opened, hud, start }: Parts): void {
  const { card, stage, tools } = drawing;
  const { programs, quality } = stage;
  const { city, fit, footbridges, horizon, materials, cableway } = loaded;
  const { monuments, groundScene, wires, clutter, character, plants, heightmap, late } = city;
  const { solid, playing, travel, ui } = opened;
  const { inLine } = game.prewarm;
  const errands = new Errands(entry, game.prewarm);
  void errands.prepare('scenery', () => prepareAround(programs, [monuments, groundScene], [wires, clutter, character]));
  // Donde el entero pesa tanto como todo lo cercano (computadora), se afina ya jugando.
  void bringTextures(entry, materials, inLine ? ['color', 'surface', 'fine'] : ['color', 'surface']);
  // Las plantas llegan después, y sus shaders. Lo que va encima de ellas (las iguanas de los ceibos) flotaba mientras tanto.
  void Promise.all([plants.ready, entry.entered.given]).then(async () => {
    if (!plants.shown) return;
    await programs.compile(plants.group);
    monuments.planted = true;
  });
  openGuide({ ...tools, ...ui, heightmap, trips: travel.trips, touch: playing.touch, hud })
    .then((guide) => (late.guide = guide))
    .catch((err: unknown) => console.error('[places]', err));
  // Las calles de los carros son las del mapa del HUD, que no espera a que lleguen ni a la fila: salía vacío varios segundos.
  const life = new StreetLife({ renderer: card.renderer, tools, city, solid, fit, footbridges }, inLine ? entry.first.given : null);
  life.streets.then((net) => net && ui.maps.layers.setRoads(net)).catch((err: unknown) => console.error('[streets]', err));
  workBehind({ errands, stage, tools, city, playing, life, cableway, start });
  void errands.last.then(() => {
    horizon?.dispose();
    reached('play');
    quality.loaded();
  });
}
