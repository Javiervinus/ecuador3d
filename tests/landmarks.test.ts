/** Los lugares que se ven desde toda la ciudad avisan al abrir si a su archivo le falta una parte. */
import { describe, expect, test } from 'vitest';
import monumentsConfig from '../config/monuments.json';
import { placeFile } from '../src/world/placeKit';
import { placesOf, typeOf } from '../src/world/places/list';

const landmarks = placesOf(monumentsConfig as Parameters<typeof placesOf>[0]).filter((m) => typeOf(m).landmark);

describe.each(landmarks)('$id', (place) => {
  const file = placeFile<Record<string, unknown>>(place.file, typeOf(place).folder);
  const { check } = typeOf(place);

  test('su archivo pasa', () => expect(() => check(file, 'archivo')).not.toThrow());

  test.each(Object.keys(file))('sin "%s" no abre', (part) => {
    expect(() => check({ ...file, [part]: undefined }, 'archivo')).toThrow(`archivo: falta ${part}`);
  });
});
