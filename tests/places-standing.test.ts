/**
 * Los lugares llegan de a uno y en cualquier orden, con preguntas de por medio: al final, la ciudad contesta lo mismo que si
 * hubieran estado todos desde el inicio.
 */
import { expect, test, vi } from 'vitest';
import game from '../config/game.json';
import { Solids } from '../src/vehicles/solids';
import type { ArrivingPlace } from '../src/world/places/arriving';
import type { Monuments } from '../src/world/monuments';
import { ground, open } from './places';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

const { list } = game.monuments;
const waiting = (monuments: Monuments): ArrivingPlace[] => [...monuments['arriving']];

/** Todos de pie, uno detrás de otro en ese orden, con una vuelta de preguntas antes de cada uno. */
async function city(order: (places: ArrivingPlace[]) => ArrivingPlace[], ask: (monuments: Monuments) => unknown = () => {}): Promise<Monuments> {
  const { monuments } = open('ciudad', list);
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
  const { monuments } = open('ciudad', list);
  const [place] = waiting(monuments);
  const { x, z } = place.frame;
  expect(monuments.settled(x, z, 0)).toBe(false);
  await monuments.stand(x, z, 0);
  expect(monuments.settled(x, z, 0)).toBe(true);
  // Los que no lo tocan siguen esperando.
  expect(waiting(monuments).some(({ standing }) => !standing)).toBe(true);
});

test('su archivo se suelta entre la física y lo que se ve, y se lee una sola vez si van seguidas', async () => {
  const { monuments } = open('uno', [list.find(({ type }) => type === 'tower')!]);
  const [place] = waiting(monuments);
  const read = vi.spyOn(place['needs'], 'fileOf');
  const task = monuments.unseen[0];
  await place.stand();
  expect(read).toHaveBeenCalledTimes(1);
  await task.load!();
  for (const step of task.steps()) await step;
  expect(read).toHaveBeenCalledTimes(2);
  expect(place['asked']).toBeNull();

  const other = open('otro', [list.find(({ type }) => type === 'tower')!]).monuments;
  const again = vi.spyOn(waiting(other)[0]['needs'], 'fileOf');
  await other.unseen[0].load!();
  for (const step of other.unseen[0].steps()) await step;
  expect(again).toHaveBeenCalledTimes(1);
});
