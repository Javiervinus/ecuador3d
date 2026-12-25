/** Una cuadra inventada, con el mismo formato que los tramos del mapa: casas de todas las formas y calles de todos los tipos. */

/** Lado de un tramo (m), y dónde empieza el primero. */
export const TILE = 500;
export const GRID = { size: TILE, xmin: 0, zmin: 0 };

/** Entre calles: el largo de una cuadra y su fondo, dos filas de lotes espalda con espalda. */
const BLOCK = { long: 96, deep: 40, street: 14 };
const LOT = { wide: 8, deep: 17 };
/** Altos de las casas, uno tras otro: de una planta a una torre. */
const HEIGHTS = [3.2, 3.6, 6.1, 6.4, 9.3, 3.3, 12.6, 6.2, 18.4, 31, 3.4];

type House = [y0: number, y1: number, seed: number, ...rings: number[][]];

const box = (x: number, z: number, wide: number, deep: number): number[] => [x, z, x + wide, z, x + wide, z + deep, x, z + deep];

/** Lo que no es una casa rectangular en su lote: en fila aparte, cada uno con su espacio. */
function oddOnes(x: number, z: number): { houses: House[]; roofs: number[][]; stands: number[] } {
  const shapes: { y1: number; rings: number[][] }[] = [
    // Una huella ancha y baja: son varias casas pegadas.
    { y1: 3.5, rings: [box(x, z, 48, 9)] },
    // Un galpón.
    { y1: 8, rings: [box(x + 60, z, 55, 40)] },
    // En L, y con patio adentro.
    { y1: 6.5, rings: [[x, z + 20, x + 20, z + 20, x + 20, z + 28, x + 9, z + 28, x + 9, z + 40, x, z + 40]] },
    { y1: 9.5, rings: [box(x + 26, z + 20, 22, 20), box(x + 33, z + 26, 8, 8)] },
    // Techos de teja: a dos aguas y a cuatro.
    { y1: 5.5, rings: [box(x, z + 48, 10, 14)] },
    { y1: 5.5, rings: [box(x + 20, z + 48, 10, 14)] },
    // Una fila de gradería.
    { y1: 2.5, rings: [box(x + 40, z + 52, 30, 3)] },
  ];
  return {
    houses: shapes.map(({ y1, rings }, k) => [0, y1, 101 + k * 977, ...rings]),
    // Índice, tipo (1 dos aguas, 2 cuatro), ángulo de la cumbrera, pendiente y altura de la cumbrera.
    roofs: [[4, 1, Math.PI / 2, 0.4, 5.5], [5, 2, Math.PI / 2, 0.4, 5.5]],
    stands: [6],
  };
}

export interface HouseTile {
  b: House[];
  r: number[][];
  g: number[];
  s: number[][];
  sn: string[];
}

/** Las casas de un tramo, con la esquina en (`x`, `z`). Las primeras son las raras; después, las cuadras. */
export function housesAt(x: number, z: number): HouseTile {
  const odd = oddOnes(x + 150, z + 320);
  const houses = [...odd.houses];
  for (let row = 0; row < 3; row++) {
    for (let lot = 0; lot < BLOCK.long / LOT.wide; lot++) {
      for (const back of [0, 1]) {
        const k = houses.length;
        const left = x + 150 + lot * LOT.wide;
        const top = z + 150 + row * (BLOCK.deep + BLOCK.street) + back * (BLOCK.deep - LOT.deep);
        // Una de cada cinco deja un pasillo al costado: si no, ninguna tendría muros laterales a la vista.
        houses.push([0, HEIGHTS[k % HEIGHTS.length], (k * 7919 + 13) % 65536, box(left, top, k % 5 ? LOT.wide : LOT.wide - 2, LOT.deep)]);
      }
    }
  }
  const first = odd.houses.length;
  return {
    b: houses,
    r: odd.roofs,
    g: odd.stands,
    // Casa, si toda su planta baja es de locales, los dos tipos más comunes, con qué parte del primero, y sus letreros (x, z, tipo, texto).
    s: [
      [first, 0, 3, 5, 60],
      [first + 4, 1, 0, 2, 50, x + 150 + 2 * LOT.wide + 4, z + 150, 0, 0],
      [first + 8, 1, 3, 11, 70, x + 150 + 4 * LOT.wide + 2, z + 150, 3, 1],
    ],
    sn: ['FARMACIA UNO', 'COMEDOR LA ESQUINA'],
  };
}

/** Una calle recta de (`ax`, `az`) a (`bx`, `bz`), con el formato de roads/{i}_{j}.json (ver roadWorker.ts). */
interface Street {
  a: [number, number];
  b: [number, number];
  half: number;
  material: number;
  rank: number;
  lanes?: number;
  oneway?: boolean;
  /** Metros desde el principio: centros de las intersecciones y pasos cebra. */
  crossings?: number[];
  zebras?: number[];
  walks?: [number, number];
  parking?: [number, number];
}

function rowOf({ a, b, half, material, rank, lanes = 0, oneway = false, crossings = [], zebras = [], walks = [1.5, 1.5], parking = [0, 0] }: Street): unknown[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const tone = 1;
  return [rank, half, ...walks, material, lanes, oneway ? 1 : 0, tone, [...a, ...b], [0, length], crossings.flatMap((s) => [s, 5]), zebras, ...parking];
}

/** El suelo de un tramo: avenida de dos manos, calles de cada material, plazoleta, parque con pasto y una cancha de cada deporte. */
export function streetsAt(x: number, z: number): object {
  const [left, right] = [x + 20, x + 480];
  const between = BLOCK.deep + BLOCK.street;
  const streets: Street[] = [
    { a: [left, z + 138], b: [right, z + 138], half: 5, material: 0, rank: 6, lanes: 3, oneway: true, crossings: [115], zebras: [106, 124], walks: [0, 2.4], parking: [0, 2.2] },
    { a: [right, z + 124], b: [left, z + 124], half: 5, material: 0, rank: 6, lanes: 3, oneway: true, crossings: [345], zebras: [336], walks: [0, 2.4] },
    ...[1, 2, 3].map((k): Street => ({ a: [left, z + 143 + k * between], b: [right, z + 143 + k * between], half: 3.4, material: k, rank: 3, lanes: 2, crossings: [115] })),
    { a: [x + 135, z + 100], b: [x + 135, z + 440], half: 4, material: 0, rank: 4, lanes: 2, crossings: [31, 97, 151, 205], zebras: [90] },
    // Un pasaje en diagonal.
    { a: [x + 300, z + 420], b: [x + 380, z + 470], half: 1.4, material: 1, rank: 1, walks: [0, 0] },
  ];
  const court = (k: number, sport: number, surface: number): unknown[] => {
    const [cx, cz] = [x + 330 + k * 36, z + 60];
    return [sport, surface, cx, cz, 0, 1, 15, 8, box(cx - 10, cz - 18, 20, 36)];
  };
  return {
    r: streets.map(rowOf),
    a: [[1, box(x + 40, z + 340, 60, 30)]],
    p: [[box(x + 30, z + 20, 120, 70)]],
    g: [[box(x + 40, z + 30, 50, 40), box(x + 55, z + 40, 10, 10)]],
    f: [court(0, 1, 2), court(1, 2, 3), court(2, 3, 5), court(3, 4, 6)],
  };
}
