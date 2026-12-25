import carConfig from '../../../config/car.json';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import type { Meter } from '../../meter/meter';
import type { LastPlace } from '../../player/lastPlace';
import { CrashHint } from '../../ui/crashHint';
import type { Hud } from '../../ui/hud';
import { WetStreets } from '../../world/wetStreets';
import { Subject } from '../cameraSubject';
import { Actions } from '../play/actions';
import { Body } from '../play/body';
import { Hours } from '../play/hours';
import { Loop } from '../play/loop';
import { Status } from '../play/status';
import { Turns } from '../play/turns';
import type { View } from '../play/view';
import type { City } from './city';
import type { EntryGate } from './entryGate';
import type { Game } from './openGame';
import type { Drawing } from './openRenderer';
import { openWorld } from './openWorld';

interface Parts {
  drawing: Drawing;
  city: City;
  opened: Game;
  entry: EntryGate;
  view: View;
  hud: Hud;
  lastPlace: LastPlace;
  meter: Meter | null;
}

/** Junta lo que pasa en cada cuadro. */
export function openLoop({ drawing, city, opened, entry, view, hud, lastPlace, meter }: Parts): Loop {
  const { card, stage, tools } = drawing;
  const { camera, daytime, env, quality } = stage;
  const { playing, travel, ui, characters } = opened;
  const { controls, touch, settings, player, driving, boarding } = playing;
  const { hint } = game.settings;
  const hours = new Hours({ daytime, env, clock: ui.clock, pauseMenu: ui.pauseMenu, hud, changed: () => (view.stale = true) });
  const crashHint = new CrashHint(hint, settings, () => hud.toast(touch.isEnabled ? hint.touchText : hint.text.replace('{key}', controls.label('settings')), hint.ms));
  const wetStreets = new WetStreets(city.lamps, city.buildings.index, city.trees, renderConfig.lighting.streetLights);
  const turns = new Turns({
    hours,
    actions: new Actions(controls, characters, boarding),
    body: new Body({ ...playing, subject: new Subject(player, driving, game.player, game.camera, carConfig.car.camera) }),
    world: openWorld({ renderer: card.renderer, stage, tools, city, wetStreets, playing, travel }),
    view,
    status: new Status({ hud, player, driving, water: city.water, where: ui.where, hours, crashHint, every: game.hudRefreshSeconds }),
    lastPlace,
    ui,
  });
  const covered = (): void => city.buildings.relief.update(camera.position, travel.course);
  const loop = new Loop({ ui, input: controls.input, turns, view, entry, quality, budget: tools.budget, covered });
  loop.meter = meter;
  hours.show();
  return loop;
}
