/**
 * Los lugares llegan de a uno y en cualquier orden, con preguntas de por medio: al final, la ciudad contesta lo mismo que si
 * hubieran estado todos desde el inicio.
 */
import { expect, test, vi } from 'vitest';
import game from '../config/game.json';
import monumentsConfig from '../config/monuments.json';
import treesConfig from '../config/trees.json';
import { Course } from '../src/core/course';
import { onFailure } from '../src/core/failures';
import { InFlight } from '../src/core/inFlight';
import { Solids } from '../src/vehicles/solids';
import type { ArrivingPlace } from '../src/world/places/arriving';
import type { Monuments } from '../src/world/monuments';
import { Trees } from '../src/world/trees';
import { ground, open } from './places';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

const { list } = monumentsConfig;
const tower = list.find(({ type }) => type === 'tower')!;
const waiting = (monuments: Monuments): ArrivingPlace[] => [...monuments['arriving']];

/** Todos de pie, uno detrás de otro en ese orden, con una vuelta de preguntas antes de cada uno. */
async function city(order: (places: ArrivingPlace[]) => ArrivingPlace[], ask: (monuments: Monuments) => unknown = () => {}): Promise<Monuments> {
  const { monuments } = await open('ciudad', list);
  for (const place of order(waiting(monuments))) {
    ask(monuments);
    await place.stand();
  }
  return monuments;
}

const inOrder = await city((places) => places);
/** Unos cuantos puntos de cada pedazo de la ciudad: su centro, cerca y en el borde. */
const points = inOrder['physics'].sites.flatMap(({ x, z, r }) => [0, 0.4, 0.98].map((far, k) => ({ x: x + Math.cos(k * 2 + r) * r * far, z: z + Math.sin(k * 2 + r) * r * far })));

/** Lo que se contesta en cada uno: el piso, el muro, si está ocupado y los postes de alrededor. */
function answers(monuments: Monuments): unknown[] {
  const near = new Solids();
  return points.map(({ x, z }) => {
    const y = ground.sample(x, z) + 1;
    near.clear();
    monuments.solidsNear(x, z, 5, near);
    const posts = near.list.slice(0, near.count).map((post) => JSON.stringify(post));
    return [monuments.deckAt(x, z, y), monuments.deckAt(x, z, Infinity), monuments.wallTop(x, z, y), monuments.occupied(x, z), monuments.occupied(x, z, 0.8), posts.sort()];
  });
}

const backwards = await city((places) => [...places].reverse(), answers);

test('en el orden en que lleguen, y aunque ya se haya preguntado, contestan lo mismo', () => {
  expect(answers(backwards)).toEqual(answers(inOrder));
});

test('hasta que un lugar está de pie, donde llega no se reparte nada', async () => {
  const { monuments } = await open('ciudad', list);
  const [place] = waiting(monuments);
  const { x, z } = place.frame;
  expect(monuments.settled(x, z, 0)).toBe(false);
  await monuments.stand(x, z, 0);
  expect(monuments.settled(x, z, 0)).toBe(true);
  // Los que no lo tocan siguen esperando.
  expect(waiting(monuments).some(({ standing }) => !standing)).toBe(true);
});

test('su archivo se suelta entre la física y lo que se ve, y se lee una sola vez si van seguidas', async () => {
  const { monuments } = await open('uno', [tower]);
  const [place] = waiting(monuments);
  const read = vi.spyOn(place['needs'], 'fileOf');
  const task = monuments.unseen[0];
  await place.stand();
  expect(read).toHaveBeenCalledTimes(1);
  await task.load!();
  for (const step of task.steps()) await step;
  expect(read).toHaveBeenCalledTimes(2);
  expect(place['asked']).toBeNull();

  const other = (await open('otro', [tower])).monuments;
  const again = vi.spyOn(waiting(other)[0]['needs'], 'fileOf');
  await other.unseen[0].load!();
  for (const step of other.unseen[0].steps()) await step;
  expect(again).toHaveBeenCalledTimes(1);
});

/** Un tramo de árboles en fila que cruza `monuments`, plantado cada vez que se mira, hasta que esté. */
async function plant(monuments: Monuments, { x, z }: { x: number; z: number }): Promise<{ trees: number[]; looks: number }> {
  const size = 200;
  const manifest = { chunks: { nx: 1, nz: 1, size, xmin: x - size / 2, zmin: z - size / 2 }, trees: { url: '{i}_{j}', stride: 8, chunks: [[0, 0, 400]] } };
  const row = Float32Array.from({ length: 400 * 8 }, (_, k) => [x - 100 + Math.floor(k / 8) / 2, 0, z, 5, 1, 0.2, 0.4, 0.1][k % 8]);
  const uploads = { line: () => null, run: async (job: () => unknown) => job(), tree: async () => {} };
  const trees = new Trees('http://localhost/', manifest as never, treesConfig, game.streaming, { limitFar() {} } as never, uploads as never, new InFlight(game.streaming.atOnce), (tx, tz) => monuments.occupied(tx, tz));
  trees.before = (tx, tz, half) => monuments.stand(tx, tz, half);
  const { fetch } = globalThis;
  globalThis.fetch = async () => new Response(row.buffer);
  let looks = 0;
  for (; !trees.settled(0, 0); looks++) {
    trees.update(x, z, new Course(game.streaming));
    await vi.waitUntil(() => !trees['loading'].size);
  }
  globalThis.fetch = fetch;
  return { trees: [...trees['loaded'].get(0)!.canopy.instanceMatrix.array], looks };
}

test('el tramo queda igual si el archivo de su lugar falla una vez', async () => {
  const [fine, failing] = await Promise.all(['bien', 'mal'].map(async (id) => (await open(id, [tower])).monuments));
  const [place] = waiting(failing);
  vi.spyOn(place['needs'], 'fileOf').mockRejectedValueOnce(new Error('sin red'));
  const missing = vi.fn<(reason: Error) => void>();
  onFailure({ startFailed: () => {}, missing });
  vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
  const [once, twice] = [await plant(fine, place.frame), await plant(failing, place.frame)];
  expect(missing.mock.calls.map(([{ message }]) => message)).toEqual([`Lugar ${place.summary.place.id}: Error: sin red`]);
  expect([once.looks, twice.looks]).toEqual([1, 2]);
  expect(once.trees.length / 16).toBeLessThan(400);
  expect(twice.trees).toEqual(once.trees);
});
