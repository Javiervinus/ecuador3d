/**
 * El índice de los lugares (`virtual:places`) contra los propios lugares: lo que la ciudad sabe de uno antes de que llegue
 * su archivo tiene que ser lo mismo que sale al armarlo.
 */
import index from 'virtual:places';
import { expect, test } from 'vitest';
import game from '../config/game.json';
import { placesOf } from '../src/world/places/list';
import { onItsGround, summarize } from '../src/world/places/summarize';
import { geo, ground } from './places';

const places = placesOf(game.monuments as Parameters<typeof placesOf>[0]);

test('están todos, y en su orden', () => {
  expect(index.map(({ place }) => place)).toEqual(places);
});

/** Como viaja, y sin fijarse en lo que redondea (m, rad). */
const near = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === 'number' ? expect.closeTo(v, 6) : v));

test.each(places.map((place, k) => ({ id: place.id, place, summary: index[k] })))('$id', ({ place, summary }) => {
  // Sobre un suelo que no es el del índice: lo que se apoya, se apoya igual. El alto cambia: los muros bajan hasta lo más hondo.
  const { height: _tall, ...built } = summarize(place, geo, ground);
  const { height: _known, ...known } = summary;
  expect(known).toEqual(near(built));
});

test('un árbol que no se apoya en su suelo detiene el armado, y dice de quién es', () => {
  const [place] = places;
  const tree = (lift: number) => ({ trees: [[1, 2, lift, 6, 2, 0, 0, 0] as const], palms: [], cars: [], seats: [] });
  expect(() => onItsGround(place, tree(0.15), tree(0.15))).not.toThrow();
  expect(() => onItsGround(place, tree(0.15), tree(0.4))).toThrow(`(${place.id}): la altura de su árbol en (1, 2)`);
});
