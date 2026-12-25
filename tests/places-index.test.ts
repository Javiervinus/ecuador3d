/**
 * El índice de los lugares (`virtual:places`) contra los propios lugares: lo que la ciudad sabe de uno antes de que llegue
 * su archivo tiene que ser lo mismo que sale al armarlo.
 */
import { readFile } from 'node:fs/promises';
import index from 'virtual:places';
import { expect, test } from 'vitest';
import monumentsConfig from '../config/monuments.json';
import { fromServer } from '../src/world/places/files';
import { fileOf, typeOf } from '../src/world/places/list';
import { fromRepo, placesOf } from '../src/world/places/repo';
import { onItsGround, summarize } from '../src/world/places/summarize';
import { geo, ground } from './places';

const places = await placesOf(monumentsConfig as Parameters<typeof placesOf>[0]);

test('están todos, y en su orden', () => {
  expect(index.map(({ place }) => place)).toEqual(places);
});

/** Como viaja, y sin fijarse en lo que redondea (m, rad). */
const near = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === 'number' ? expect.closeTo(v, 6) : v));

test.each(places.map((place, k) => ({ id: place.id, place, summary: index[k] })))('$id', async ({ place, summary }) => {
  // Sobre un suelo que no es el del índice: lo que se apoya, se apoya igual. El alto cambia: los muros bajan hasta lo más hondo.
  const { height: _tall, ...built } = await summarize(place, geo, ground);
  const { height: _known, ...known } = summary;
  expect(known).toEqual(near(built));
});

test('los letreros viajan con su medida exacta, que por ella se buscan en el atlas', async () => {
  const files = await Promise.all(places.map((place) => fileOf(place, fromRepo)));
  expect(index.map(({ signs }) => signs)).toEqual(places.map((place, k) => typeOf(place).signs(files[k])));
});

test('lo que se baja de cada uno es el archivo del que salió', async () => {
  const { fetch } = globalThis;
  globalThis.fetch = async (url) => new Response(await readFile(new URL(`..${String(url).split('?')[0]}`, import.meta.url)));
  const [served, kept] = await Promise.all([fromServer, fromRepo].map((read) => Promise.all(places.map((place) => fileOf(place, read)))));
  globalThis.fetch = fetch;
  expect(served).toEqual(kept);
});

test('un árbol que no se apoya en su suelo detiene el armado, y dice de quién es', () => {
  const [place] = places;
  const tree = (lift: number) => ({ trees: [[1, 2, lift, 6, 2, 0, 0, 0] as const], palms: [], cars: [], seats: [] });
  expect(() => onItsGround(place, tree(0.15), tree(0.15))).not.toThrow();
  expect(() => onItsGround(place, tree(0.15), tree(0.4))).toThrow(`(${place.id}): la altura de su árbol en (1, 2)`);
});
