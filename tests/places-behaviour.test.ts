/**
 * Lo que cada lugar contesta y cómo se mueve. Las huellas (places.test.ts) miran los datos; aquí se pregunta como lo hace
 * el juego: dónde se pisa, contra qué se choca, dónde no crece un árbol y qué cambia con el tiempo.
 */
import { readdir } from 'node:fs/promises';
import * as THREE from 'three/webgpu';
import { expect, test, vi } from 'vitest';
import monumentsConfig from '../config/monuments.json';
import { nightLight } from '../src/render/nightLight';
import { Solids } from '../src/vehicles/solids';
import type { Monuments } from '../src/world/monuments';
import type { DeckHit } from '../src/world/bridges';
import { digest, exact, fingerprint } from './fingerprint';
import { arriveAt } from './figures';
import { type Built, eachPlace, ground, reflections } from './places';
import { STEP, probesOf } from './probes';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

/** Alcance (m) con que un carro busca postes. */
const REACH = 5;
/** Márgenes (m) por los dos lados de donde se pregunta (probes.ts): con uno solo, sumarlo dos veces no se nota. */
const MARGINS = [0, 0.8 * STEP, 1.2 * STEP];

/** Cuánto (m) por debajo y por encima del piso queda lo que ya se encontró en un puente. */
const NEARLY = 0.01;

/** El piso en un punto: solo, y con otro ya encontrado apenas más bajo y apenas más alto. En `hit` queda el que gana. */
function floorsAt(monuments: Monuments, x: number, z: number, y: number): (number | string)[] {
  const floor = monuments.deckAt(x, z, y);
  if (floor === -Infinity) return [String(floor)];
  return [-NEARLY, NEARLY].flatMap((gap) => {
    const hit: DeckHit = { y: 0, surface: '' };
    return [floor, monuments.deckAt(x, z, y, floor + gap, hit), hit.y, hit.surface];
  });
}

function answersOf({ monuments }: Built): string {
  const probes = probesOf(monuments, ground.sample.bind(ground), monumentsConfig.clearance);
  const floors: (number | string)[] = [];
  const [walls, passing, taken, solid]: number[][] = [[], [], [], []];
  const near = new Solids();
  for (const { x, z, heights } of probes) {
    near.clear();
    monuments.solidsNear(x, z, REACH, near);
    solid.push(near.count, ...near.list.slice(0, near.count).flatMap((s) => [s.x, s.z, s.radius, s.low, s.high]));
    // Se atraviesa solo el primero que dio `solidsNear`: las dos tienen que hablar del mismo poste.
    const first = near.count ? near.list[0] : null;
    const pass = { lets: (kind: string, px: number, pz: number) => kind === 'props' && px === first?.x && pz === first.z };
    for (const y of heights) {
      floors.push(...floorsAt(monuments, x, z, y));
      walls.push(monuments.wallTop(x, z, y));
      passing.push(monuments.wallTop(x, z, y, pass));
    }
    taken.push(Number(monuments.cleared(x, z)), ...MARGINS.map((margin) => Number(monuments.occupied(x, z, margin))));
  }
  const sum = (list: number[]): string => digest(Float64Array.from(list));
  return `${probes.length} puntos\npisos ${exact(floors)}\nmuros ${sum(walls)}\nmuros sin un poste ${sum(passing)}\nocupado ${sum(taken)}\npostes ${sum(solid)}\n`;
}

const places = (await eachPlace()).map((place) => ({ id: place.id, place }));

test.each(places)('lo que contesta la física: $id', async ({ id, place }) => {
  await expect(answersOf(place)).toMatchFileSnapshot(`golden/answers/${id}.txt`);
});

/** Diez segundos después, a las tres y media de la tarde del juego y con las luces prendidas. */
const [SECONDS, HOURS] = [10, 15.5];

/** Las mallas que ya no están como al armarse, con quien mira parado en el lugar. */
async function movedIn({ monuments }: Built): Promise<string> {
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
      .map((line) => `${root.name} · ${line}\n`);
  });
  if (monuments.reflectedCount) lines.push(`reflejos ${exact(reflections(monuments))}\n`);
  return lines.join('') || 'nada\n';
}

test.each(places)('lo que se mueve o se prende con el tiempo: $id', async ({ id, place }) => {
  nightLight.uLightsOn.value = 1;
  await expect(await movedIn(place)).toMatchFileSnapshot(`golden/moving/${id}.txt`);
});

test.each(['answers', 'moving'])('ninguna huella de %s quedó sin su lugar', async (folder) => {
  const known = new Set(places.map(({ id }) => `${id}.txt`));
  const kept = await readdir(new URL(`golden/${folder}/`, import.meta.url));
  expect(kept.filter((file) => !known.has(file))).toEqual([]);
});
