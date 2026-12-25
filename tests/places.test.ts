/**
 * La huella de cada lugar modelado: lo que se dibuja, su física y lo que le da a la ciudad. Falla si algo se movió,
 * aunque sea un milímetro, y dice qué lugar. Si el cambio es a propósito: `npm test -- -u`, y lo que cambió en
 * tests/golden/ va en el mismo commit.
 *
 * No mira texturas ni los nodos de los materiales, ni los bronces que llegan después (bronzes.test.ts).
 */
import { readdir } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { arriveAt } from './figures';
import { fingerprint } from './fingerprint';
import { distancesOf, eachPlace, givesOf, physicsOf, solidsOf, wholeCity } from './places';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

const places = await eachPlace();
const roots = places.flatMap((place) => place.monuments.group.children.map((root) => ({ place, root, name: root.name })));

test('física', async () => {
  await expect(`${places.flatMap(physicsOf).join('\n')}\n`).toMatchFileSnapshot('golden/places-physics.txt');
});

test('lo que cada lugar le da a la ciudad', async () => {
  await expect(`${places.map(givesOf).join('\n')}\n`).toMatchFileSnapshot('golden/places-gives.txt');
});

test('ningún lugar está dos veces', () => {
  const names = roots.map(({ name }) => name);
  expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
});

test('juntos dejan las mismas piezas y contornos que por separado', async () => {
  const together = solidsOf(await wholeCity());
  const apart = places.map(solidsOf);
  // Sin mirar el orden: los que se ven desde toda la ciudad están antes que los que llegan.
  expect([...together.pieces].sort()).toEqual(apart.flatMap(({ pieces }) => pieces).sort());
  expect([...together.outlines].sort()).toEqual(apart.flatMap(({ outlines }) => outlines).sort());
});

const ready = roots.filter(({ root }) => root.children.length);
test.each(ready)('desde el inicio: $name', async ({ place, root, name }) => {
  await expect(fingerprint(root) + distancesOf(place, root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

// Los que solo traen su física y se arman al acercarse. Los paraderos son una sola entrada con muchos lugares.
const arriving = roots.flatMap(({ place, root, name }) => {
  const task = place.monuments.unseen.find((t) => t.x === root.position.x && t.z === root.position.z);
  return task ? [{ place, root, name, task }] : [];
});
test.each(arriving)('al acercarse: $name', async ({ place, root, name, task }) => {
  expect(root.children, 'otro lugar puso sus cosas en este').toHaveLength(0);
  await arriveAt(task);
  expect(root.children, 'no puso nada en la escena').not.toHaveLength(0);
  await expect(fingerprint(root) + distancesOf(place, root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

test('ninguna huella quedó sin su lugar', async () => {
  const known = new Set(roots.map(({ name }) => `${name}.txt`));
  const kept = await readdir(new URL('golden/places/', import.meta.url));
  expect(kept.filter((file) => !known.has(file))).toEqual([]);
});
