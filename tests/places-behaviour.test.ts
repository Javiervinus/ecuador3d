/**
 * Lo que cada lugar contesta y cómo se mueve. Las huellas (places.test.ts) miran los datos; aquí se pregunta como lo hace
 * el juego: dónde se pisa, contra qué se choca, dónde no crece un árbol y qué cambia con el tiempo.
 */
import * as THREE from 'three/webgpu';
import { expect, test, vi } from 'vitest';
import game from '../config/game.json';
import { nightLight } from '../src/render/nightLight';
import { Solids } from '../src/vehicles/solids';
import { exact, digest, fingerprint } from './fingerprint';
import { arriveAt } from './figures';
import { type Built, eachPlace, ground, reflections } from './places';
import { STEP, probesOf } from './probes';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

/** Alcance (m) con que un carro busca postes. */
const REACH = 5;
/** Márgenes (m) por los dos lados de donde se pregunta (probes.ts): con uno solo, sumarlo dos veces no se nota. */
const MARGINS = [0, 0.8 * STEP, 1.2 * STEP];

const throughProps = { lets: (kind: string) => kind === 'props' };

function answersOf({ id, monuments }: Built): string {
  const probes = probesOf(monuments, ground.sample.bind(ground), game.monuments.clearance);
  const [floors, walls, passing, taken, solid]: number[][] = [[], [], [], [], []];
  const near = new Solids();
  for (const { x, z, heights } of probes) {
    for (const y of heights) {
      floors.push(monuments.deckAt(x, z, y));
      walls.push(monuments.wallTop(x, z, y));
      passing.push(monuments.wallTop(x, z, y, throughProps));
    }
    taken.push(Number(monuments.cleared(x, z)), ...MARGINS.map((margin) => Number(monuments.occupied(x, z, margin))));
    near.clear();
    monuments.solidsNear(x, z, REACH, near);
    solid.push(near.count, ...near.list.slice(0, near.count).flatMap((s) => [s.x, s.z, s.radius, s.low, s.high]));
  }
  const sum = (list: number[]): string => digest(Float64Array.from(list));
  return `${id}: ${probes.length} puntos, pisos ${sum(floors)}, muros ${sum(walls)}, muros sin postes ${sum(passing)}, ocupado ${sum(taken)}, postes ${sum(solid)}`;
}

const places = eachPlace();

test('lo que contesta la física de cada lugar', async () => {
  await expect(`${places.map(answersOf).join('\n')}\n`).toMatchFileSnapshot('golden/places-answers.txt');
});

/** Diez segundos después, a las tres y media de la tarde del juego y con las luces prendidas. */
const [SECONDS, HOURS] = [10, 15.5];

/** Las mallas que ya no están como al armarse, con quien mira parado en el lugar. */
async function movedIn({ id, monuments }: Built): Promise<string[]> {
  const { group, unseen } = monuments;
  for (const task of unseen) await arriveAt(task);
  const before = group.children.map((root) => fingerprint(root).split('\n'));
  const camera = new THREE.PerspectiveCamera();
  camera.position.copy(group.children[0].position);
  monuments.update(SECONDS, HOURS, camera);
  const lines = group.children.flatMap((root, k) => {
    const still = new Set(before[k]);
    return fingerprint(root)
      .split('\n')
      .filter((line) => !still.has(line))
      .map((line) => `${root.name} · ${line}`);
  });
  if (monuments.reflectedCount) lines.push(`${id} · reflejos ${exact(reflections(monuments))}`);
  return lines;
}

test('lo que se mueve o se prende con el tiempo', async () => {
  nightLight.uLightsOn.value = 1;
  const lines: string[] = [];
  for (const place of places) lines.push(...(await movedIn(place)));
  await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('golden/places-moving.txt');
});
