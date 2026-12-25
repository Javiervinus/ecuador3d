/** Los lugares que se ven desde toda la ciudad avisan al abrir si a su archivo le falta una parte. */
import { describe, expect, test } from 'vitest';
import game from '../config/game.json';
import { type Place, siteFile } from '../src/world/placeKit';
import { placesOf, typeOf } from '../src/world/places/list';

const landmarks = placesOf(game.monuments as Parameters<typeof placesOf>[0]).filter((m): m is Place => !!typeOf(m)?.landmark);

describe.each(landmarks)('$id', (place) => {
  const file = siteFile<Record<string, unknown>>(place.file);
  const { check } = typeOf(place)!;

  test('su archivo pasa', () => expect(() => check(file, 'archivo')).not.toThrow());

  test.each(Object.keys(file))('sin "%s" no abre', (part) => {
    expect(() => check({ ...file, [part]: undefined }, 'archivo')).toThrow(`archivo: falta ${part}`);
  });
});
