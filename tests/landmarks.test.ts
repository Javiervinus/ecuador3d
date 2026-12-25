/** Los lugares que se ven desde toda la ciudad avisan al abrir si a su archivo le falta una parte. */
import { describe, expect, test } from 'vitest';
import monumentsConfig from '../config/monuments.json';
import { fileOf, typeOf } from '../src/world/places/list';
import { fromRepo, placesOf } from '../src/world/places/repo';

const places = (await placesOf(monumentsConfig as Parameters<typeof placesOf>[0])).filter((m) => typeOf(m).landmark);
const landmarks = await Promise.all(places.map(async (place) => ({ id: place.id, type: typeOf(place), file: (await fileOf(place, fromRepo)) as Record<string, unknown> })));

describe.each(landmarks)('$id', ({ file, type: { check } }) => {
  test('su archivo pasa', () => expect(() => check(file, 'archivo')).not.toThrow());

  test.each(Object.keys(file))('sin "%s" no abre', (part) => {
    expect(() => check({ ...file, [part]: undefined }, 'archivo')).toThrow(`archivo: falta ${part}`);
  });
});
