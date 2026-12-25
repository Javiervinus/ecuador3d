/**
 * La huella de los suelos propios (config/grounds/) con lo que llevan encima (barandas, puentes, cubiertas, estadios) y
 * la de los túneles. Cada uno se arma solo, sobre un relieve inventado: así dice cuál cambió.
 */
import { afterEach, expect, test } from 'vitest';
import waterConfig from '../config/water.json';
import monumentsConfig from '../config/monuments.json';
import tunnels from '../config/tunnels.json';
import type { Task } from '../src/core/nearFirst';
import { type GroundZone, Grounds } from '../src/world/grounds/grounds';
import { GroundScene, loadGrounds } from '../src/world/grounds/scene';
import { Structures } from '../src/world/grounds/structures/scene';
import type { Heightmap } from '../src/world/heightmap';
import { Tunnels } from '../src/world/tunnels/tunnels';
import city from './city.json';
import { exact, fingerprint } from './fingerprint';
import { boxAround, cityRelief, reliefOver } from './relief';

/** Cuánto relieve (m) hay alrededor de un túnel. */
const AROUND = 300;

const buildAll = (tasks: readonly Task[]): void => {
  for (const task of tasks) for (const _ of task.steps());
};

function reliefFor(zone: GroundZone): Heightmap {
  const relief = cityRelief();
  const { river, even } = zone.file;
  if (river) relief.sink(river);
  for (const { ring, height, margin } of even ?? []) relief.even(ring, height, margin);
  relief.grounds = new Grounds([zone]);
  return relief;
}

const zones = loadGrounds().zones;

test.each(zones.map((zone) => ({ name: zone.name, zone })))('suelo: $name', async ({ name, zone }) => {
  const relief = reliefFor(zone);
  const scene = new GroundScene(relief, waterConfig as ConstructorParameters<typeof GroundScene>[1], {}, 0);
  const structures = new Structures(relief, city.waterLevel);
  buildAll([...scene.unseen, ...structures.unseen]);
  const walk = structures.walk as unknown as Record<'decks' | 'barriers', { cells: Map<number, unknown[]> }>;
  const lines = [
    `pisos que se caminan: ${structures.walk.patches.length} ${exact(structures.walk.patches)}`,
    `lo que cierra el paso: ${exact([...walk.barriers.cells])}`,
    `luces: ${exact(structures['lights'])}`,
    `autos: ${exact(structures['cars'])}`,
    `alturas: ${exact(zone.floors.map((floor) => floor.points.map(([x, z]) => floor.y(x, z))))}`,
  ];
  await expect(`${fingerprint(scene.group)}${fingerprint(structures.group)}${lines.join('\n')}\n`).toMatchFileSnapshot(`golden/grounds/${name}.txt`);
});

const page = location;
afterEach(() => void Object.assign(globalThis, { location: page }));

/** Un cerro encima del túnel: sin él, todo sería falso túnel. */
function hillOver(axis: readonly number[][]): Heightmap {
  const box = boxAround(axis, AROUND);
  const [cx, cz] = [(box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2];
  const reach = Math.hypot(axis[0][0] - cx, axis[0][1] - cz) * 0.8;
  return reliefOver(box, (x, z) => 5 + 70 * Math.max(0, 1 - Math.hypot(x - cx, z - cz) / reach));
}

test.each(tunnels.list.map((info) => ({ id: info.id, info })))('túnel: $id', async ({ id, info }) => {
  // Así se elige cuál se abre: en la dirección.
  Object.assign(globalThis, { location: new URL(`http://localhost/?tuneles=${id}`) });
  const built = new Tunnels(hillOver([...info.before, ...info.axis, ...info.after]));
  built.build(monumentsConfig.signs);
  const [bore] = built.bores;
  const solid: number[] = [];
  for (let s = -30; s <= bore.length + 30; s += 5) {
    for (let side = -8; side <= 8; side++) {
      const { x, z } = bore.line.point(s, side);
      const y = bore.floor(s, side);
      solid.push(built.floorAt(x, z, y), built.standAt(x, z, y), built.ceilingAt(x, z, y), built.wallTop(x, z, y), built.deckAt(x, z, y + 20));
    }
  }
  const lines = [`choques y pisos: ${exact(Float64Array.from(solid))}`, `hueco en el relieve: ${exact(bore.zone())}`, `postes: ${exact(built.lamps(null))}`];
  await expect(`${fingerprint(built.group)}${lines.join('\n')}\n`).toMatchFileSnapshot(`golden/tunnels/${id}.txt`);
});
