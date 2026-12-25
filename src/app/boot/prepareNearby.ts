import type * as THREE from 'three/webgpu';
import { stage as reached } from '../../core/bootGuard';
import type { Programs } from '../../render/programs';
import { drives } from './behind';
import type { City } from './city';
import { askAsTheyArrive } from './firstPrograms';
import type { LoadingBar } from './loadingBar';
import type { Playing } from './openPlayer';
import type { Drawing } from './openRenderer';
import type { Travel } from './openTrips';
import type { Start } from './startPoint';

interface Parts {
  drawing: Drawing;
  city: City;
  playing: Playing;
  trips: Travel['trips'];
  bar: LoadingBar;
  start: Start;
  /** Lo hecho a mano de alrededor, si ya se pidió. */
  around: Promise<void> | null;
}

/** Los programas de lo que se ve al entrar, mientras llega. */
function askNear(programs: Programs, { terrain, buildings, trees, bridges, clutter }: City, oneByOne: boolean): void {
  const relief: [THREE.Object3D, 'alike'] = [buildings.relief.group, 'alike'];
  if (oneByOne) {
    askAsTheyArrive(programs, [[terrain.group, 'alike'], relief]);
    return;
  }
  askAsTheyArrive(programs, [[terrain.group, 'mixed'], [buildings.group, 'alike'], relief, [trees.group, 'mixed']]);
  // Estos ya están completos. Lo de las veredas aparece unos cuadros después del primero, y la entrada esperaba su programa.
  for (const it of [bridges, clutter]) if (it) void programs.compile(it.group);
}

/** Trae lo de alrededor de donde se empieza y pone ahí a quien juega: a pie, o en el carro en que quedó. */
export async function prepareNearby({ drawing, city, playing, trips, bar, start, around }: Parts): Promise<void> {
  const { programs, camera, daytime } = drawing.stage;
  const { player, driving, follow, boarding, hints } = playing;
  const { resume } = start;
  if (resume) follow.yaw = player.facing = resume.yaw;
  bar.say('Cargando los alrededores…');
  reached('around');
  askNear(programs, city, drawing.card.oneByOne);
  await around;
  await trips.teleport(start.x, start.z, undefined, start.linked);

  bar.say('Preparando la ciudad…');
  reached('programs');
  if (resume?.driving && drives) await driving.prewarm(programs);
  city.lamps?.update(player.position.x, player.position.z);
  city.monuments.update(0, daytime.hours, camera);
  if (resume?.driving && player.character.abilities.drive) {
    boarding.resume();
    hints.legend();
  }
}
