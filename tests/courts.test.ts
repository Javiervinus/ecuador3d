/** Dónde se juntan dos canchas: el shader lee esos texeles sin mezclarlos. */
import { describe, expect, test } from 'vitest';
import { COURT_JOINT, COURT_SEAM } from '../src/formats/ground';
import { type Court, joinCourts, markCourtSeams } from '../src/world/streets/courtSeams';

/** El dibujo de quién es dueña de cada texel → el mismo con una X donde quedó la marca. */
function marks(rows: string[]): string[] {
  const side = rows.length;
  const owner = Uint16Array.from(rows.join(''), Number);
  const ground = new Float32Array(side * side * 4);
  markCourtSeams(owner, ground, side);
  expect(ground.every((v, k) => v === 0 || (k % 4 === 2 && v === COURT_SEAM))).toBe(true);
  return rows.map((_, j) => Array.from({ length: side }, (__, i) => (ground[(j * side + i) * 4 + 2] ? 'X' : '.')).join(''));
}

describe('la junta de dos canchas', () => {
  test('una cancha suelta no lleva marca', () => {
    expect(marks(['0000', '0110', '0110', '0000'])).toEqual(['....', '....', '....', '....']);
  });
  test('la llevan los texeles de los dos lados, una sola vez', () => {
    expect(marks(['1122', '1122', '1122', '1122'])).toEqual(['.XX.', '.XX.', '.XX.', '.XX.']);
  });
  test('también en diagonal, y no cruza de una fila a la siguiente', () => {
    expect(marks(['1100', '1100', '0022', '0022'])).toEqual(['....', '.X..', '..X.', '....']);
    expect(marks(['0002', '1000', '0002', '1000'])).toEqual(['....', '....', '....', '....']);
  });
});

describe('el piso entre dos canchas', () => {
  /** Una fila de texeles de 0,25 m que cruza de una cancha a la otra, por el medio y más allá de su final. */
  const across = (gap: number, z: number): number[] => {
    const courts: Court[] = [[-5 - gap / 2, 0, 0, 1, 10, 5], [5 + gap / 2, 0, 0, 1, 10, 5]];
    const side = 121;
    const ground = new Float32Array(side * side * 4).fill(9);
    joinCourts(courts, ground, { x0: -15, z0: -15, t: 0.25, side });
    const j = Math.round((z + 15) / 0.25 + 0.5);
    return Array.from({ length: side }, (_, i) => ground[(j * side + i) * 4 + 1]).filter((v) => v < 9);
  };
  test('sigue si están casi pegadas, y termina donde terminan ellas', () => {
    const middle = across(COURT_JOINT / 2, 0);
    expect(middle.length).toBeGreaterThan(1);
    expect(Math.max(...middle)).toBeLessThan(0);
    expect(across(COURT_JOINT / 2, 9)[0]).toBeCloseTo(-1, 0);
    expect(across(COURT_JOINT / 2, 10.5)).toEqual([]);
  });
  test('no sigue si de verdad están separadas', () => {
    expect(across(COURT_JOINT * 1.2, 0)).toEqual([]);
  });
});
