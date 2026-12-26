/** Dónde se juntan dos canchas: el shader lee esos texeles sin mezclarlos. */
import { describe, expect, test } from 'vitest';
import { APRON, COURT_JOINT, COURT_SEAM } from '../src/formats/ground';
import { courtLines } from '../src/world/streets/courtLines';
import { type Court, joinCourts, markCourtSeams, paveBetween } from '../src/world/streets/courtSeams';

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
    expect(across(COURT_JOINT / 2, 9)[0]).toBeLessThan(0);
    expect(across(COURT_JOINT / 2, 10.5)).toEqual([]);
  });
  test('se lo dice al shader solo donde ya había marca, y una sola vez', () => {
    const side = 41;
    const ground = new Float32Array(side * side * 4);
    for (let p = 0; p < side * side; p += 2) ground[p * 4 + 2] = 18 + COURT_SEAM;
    const near: Court[] = [[-5.2, 0, 1, 0, 5, 5], [5.2, 0, 1, 0, 5, 5], [5.2, 0.1, 1, 0, 5, 5]];
    joinCourts(near, ground, { x0: -5, z0: -5, t: 0.25, side });
    expect(new Set(ground.filter((_, k) => k % 4 === 2))).toEqual(new Set([0, 18 + COURT_SEAM, 18 + 2 * COURT_SEAM]));
    expect(2 * COURT_SEAM).toBeLessThan(0.5);
  });
  test('no sigue si de verdad están separadas', () => {
    expect(across(COURT_JOINT * 1.2, 0)).toEqual([]);
  });
});

describe('las líneas de una cancha', () => {
  const court: Court = [10, 5, 1, 0, 14, 7.5];
  const at = (ring: [number, number][]): number[] => courtLines(court, ring.flatMap(([u, v]) => [10 + u, 5 + v])).map((v) => Math.round(v * 100) / 100 + 0);

  test('en un rectángulo son las de siempre', () => {
    expect(at([[-14, -7.5], [14, -7.5], [14, 7.5], [-14, 7.5]])).toEqual([10, 5, 1, 0, 14, 7.5]);
  });
  test('un lado torcido mete su línea hasta que casi toda cae en el piso, y los demás no se mueven', () => {
    // La de abajo empieza 1 m más adentro: a 9 décimas del lado le faltan 0,9 m.
    const [x, z, , , long, wide] = at([[-14, -7.5], [14, -7.5], [14, 7.5], [-14, 6.5]]);
    expect([x, long]).toEqual([10, 14]);
    expect(z + wide).toBeCloseTo(12.5 - 0.9, 1);
    expect(z - wide).toBeCloseTo(-2.5, 5);
  });
  test('a una esquina cortada no le hace caso, y un triángulo no encoge la cancha', () => {
    expect(at([[-14, -7.5], [13, -7.5], [14, -7], [14, 7.5], [-14, 7.5]])).toEqual([10, 5, 1, 0, 14, 7.5]);
    const [, , , , long, wide] = at([[-14, -7.5], [14, -7.5], [0, 7.5]]);
    expect([long, wide]).toEqual([11.9, 6.94]);
  });
});

test('entre dos canchas duras a menos de 3 m hay piso, y no más allá de su final', () => {
  const [side, t] = [24, 1.25];
  const raster = { x0: 0, z0: 0, t, side };
  const paved = (gap: number): string[] => {
    const ground = new Float32Array(side * side * 4);
    paveBetween([[7, 14, 1, 0, 6, 6], [13 + gap + 6, 14, 1, 0, 6, 6]], ground, raster);
    return Array.from({ length: side }, (_, j) => Array.from({ length: side }, (__, i) => (ground[(j * side + i) * 4 + 3] === APRON.mark ? 'X' : '.')).join(''));
  };
  expect(paved(3.5).join('')).not.toContain('X');
  const rows = paved(2.5);
  expect(rows[12]).toMatch(/^\.{9,10}X{4,6}\.+$/);
  expect(rows.filter((row) => row.includes('X')).length).toBeLessThanOrEqual(Math.ceil(12 / t) + 2);
});
