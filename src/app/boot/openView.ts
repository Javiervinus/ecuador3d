import game from '../../../config/game.json';
import type { Course } from '../../core/course';
import type { Hud } from '../../ui/hud';
import { castShadows } from '../play/shadows';
import { View } from '../play/view';
import type { City } from './city';
import { EntryGate } from './entryGate';
import { HeldBack } from './heldBack';
import type { Playing } from './openPlayer';
import type { Drawing } from './openRenderer';

interface Parts {
  drawing: Drawing;
  city: City;
  playing: Playing;
  course: Course;
  hud: Hud;
}

/** La imagen, y la pantalla de carga que la tapa hasta que lo cercano está completo. */
export function openView({ drawing, city, playing, course, hud }: Parts): { entry: EntryGate; view: View } {
  const { card, stage, tools } = drawing;
  const { renderer, oneByOne } = card;
  const { scene, camera, env, cockpit, picture, quality } = stage;
  const { budget, imagery } = tools;
  const { cityShadow } = env;
  const { buildings, facades, monuments } = city;
  const { driving, follow } = playing;
  const { relief } = buildings;
  const entry = new EntryGate({
    hud,
    budget,
    shadow: cityShadow,
    settled: () => relief.settled && facades.settled && imagery.settled(camera.position.x, camera.position.z, game.prewarm.gate.photos),
    debut: () => view.debut(),
    entered: () => {
      card.log.rest();
      quality.entered();
    },
    hiddenMs: game.frameBudget.coveredMs,
    cfg: game.prewarm,
  });
  const held = new HeldBack(scene, new Set(oneByOne ? game.prewarm.later : []));
  const markMoving = castShadows(cityShadow, city, playing);
  const view = new View({
    renderer,
    camera,
    picture,
    before: [
      () => cockpit.set(driving.active && follow.firstPerson ? driving.car!.model.group : null),
      () => monuments.cull(camera, cityShadow.far),
      markMoving,
      () => relief.update(camera.position, course),
      () => held.hide(),
    ],
  });
  void entry.first.given.then(() => {
    held.release();
    relief.details = true;
  });
  return { entry, view };
}
