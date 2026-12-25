import sharp from 'sharp';
import pavement from '../../config/pavement.json';
import cfg from '../../config/streets-fit.json';
import type { FindDistrict } from '../../src/world/relief/districts';
import { rand } from '../../src/world/rings';
import { GROUND, NARROW, TILED } from '../../src/world/streets/pieces';

/**
 * Separa la ciudad en piezas (manzanas y parterres: lo que queda entre calzadas) y decide de qué es cada
 * una, una sola vez y entera. La foto satelital solo vota: gana lo que más hay en la pieza.
 */
export interface PieceInput {
  x0: number;
  z0: number;
  width: number;
  depth: number;
  /** Calzadas: ax, az, bx, bz, medio ancho. */
  roads: number[];
  /** Huellas de los edificios (x, z…): ahí la foto ve techos. */
  footprints: Iterable<number[]>;
  overview: string;
  find: FindDistrict;
}

export interface Pieces {
  count: number;
  /** Código de la pieza en (x, z); −1 en una calzada. */
  at(x: number, z: number): number;
}

export async function findPieces({ x0, z0, width, depth, roads, footprints, overview, find }: PieceInput): Promise<Pieces> {
  const { cell, green, soil, share, narrow, large } = cfg.pieces;
  const [cols, rows] = [Math.ceil(width / cell), Math.ceil(depth / cell)];
  /** 0 libre, 1 calzada, 2 techo. */
  const kind = new Uint8Array(cols * rows);
  for (const ring of footprints) {
    let [a, b] = [Infinity, -Infinity];
    for (let k = 1; k < ring.length; k += 2) [a, b] = [Math.min(a, ring[k]), Math.max(b, ring[k])];
    for (let j = Math.max(0, Math.ceil((a - z0) / cell - 0.5)); j <= Math.min(rows - 1, Math.floor((b - z0) / cell - 0.5)); j++) {
      const z = z0 + (j + 0.5) * cell;
      const cuts: number[] = [];
      for (let k = 0, m = ring.length - 2; k < ring.length; m = k, k += 2) {
        if (ring[k + 1] <= z === ring[m + 1] <= z) continue;
        cuts.push(ring[k] + ((z - ring[k + 1]) / (ring[m + 1] - ring[k + 1])) * (ring[m] - ring[k]));
      }
      cuts.sort((p, q) => p - q);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        for (let i = Math.max(0, Math.ceil((cuts[c] - x0) / cell - 0.5)); i <= Math.min(cols - 1, Math.floor((cuts[c + 1] - x0) / cell - 0.5)); i++) kind[j * cols + i] = 2;
      }
    }
  }
  for (let o = 0; o < roads.length; o += 5) {
    const [ax, az, bx, bz] = [roads[o], roads[o + 1], roads[o + 2], roads[o + 3]];
    // Un poco más ancha que la de verdad: una calle angosta no puede dejar pasar de una manzana a otra.
    const half = Math.max(roads[o + 4], cell * 0.75);
    const [ex, ez] = [bx - ax, bz - az];
    const len2 = ex * ex + ez * ez || 1;
    for (let j = Math.max(0, Math.floor((Math.min(az, bz) - half - z0) / cell)); j <= Math.min(rows - 1, Math.floor((Math.max(az, bz) + half - z0) / cell)); j++) {
      for (let i = Math.max(0, Math.floor((Math.min(ax, bx) - half - x0) / cell)); i <= Math.min(cols - 1, Math.floor((Math.max(ax, bx) + half - x0) / cell)); i++) {
        const [rx, rz] = [x0 + (i + 0.5) * cell - ax, z0 + (j + 0.5) * cell - az];
        const u = Math.min(1, Math.max(0, (rx * ex + rz * ez) / len2));
        if (Math.hypot(rx - u * ex, rz - u * ez) < half) kind[j * cols + i] = 1;
      }
    }
  }

  const { data, info } = await sharp(overview, { limitInputPixels: false }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const vote = (i: number, j: number): number => {
    const o = (Math.min(info.height - 1, Math.floor(((j + 0.5) / rows) * info.height)) * info.width + Math.min(info.width - 1, Math.floor(((i + 0.5) / cols) * info.width))) * info.channels;
    const [r, g, b] = [data[o], data[o + 1], data[o + 2]];
    const sum = r + g + b || 1;
    if ((2 * g - r - b) / sum > green) return GROUND.grass;
    return (r - b) / sum > soil ? GROUND.dirt : GROUND.cement;
  };

  const label = new Int32Array(cols * rows).fill(-1);
  const stack = new Int32Array(cols * rows);
  const codes: number[] = [];
  for (let seed = 0; seed < kind.length; seed++) {
    if (kind[seed] === 1 || label[seed] >= 0) continue;
    const id = codes.length;
    const votes = [0, 0, 0, 0];
    let [top, area, rim, sumI, sumJ] = [0, 0, 0, 0, 0];
    stack[top++] = seed;
    label[seed] = id;
    while (top) {
      const p = stack[--top];
      const i = p % cols;
      const j = (p - i) / cols;
      area++;
      sumI += i;
      sumJ += j;
      if (kind[p] === 0) votes[vote(i, j)]++;
      for (const [ok, q] of [[i > 0, p - 1], [i < cols - 1, p + 1], [j > 0, p - cols], [j < rows - 1, p + cols]] as const) {
        if (!ok || kind[q] === 1) {
          rim++;
          continue;
        }
        if (label[q] >= 0) continue;
        label[q] = id;
        stack[top++] = q;
      }
    }
    const [i, j] = [Math.round(sumI / area), Math.round(sumJ / area)];
    const [x, z] = [x0 + i * cell, z0 + j * cell];
    const district = (pavement.streets.districts as Record<string, { walkTiles: number; paved?: boolean }>)[find(x, z, i * 7 + j).id];
    const open = votes[1] + votes[2] + votes[3] || 1;
    // Ancho medio de una franja: dos veces su área entre su contorno.
    const thin = ((2 * area) / rim) * cell < narrow;
    let ground: number = votes[GROUND.grass] / open > share.grass ? GROUND.grass : votes[GROUND.dirt] / open > share.dirt ? GROUND.dirt : GROUND.cement;
    if (district?.paved && !thin && ground === GROUND.dirt) ground = GROUND.cement;
    // Un campo o una finca no es una pieza: ahí la foto sabe más.
    if (area * cell * cell > large) ground = GROUND.photo;
    const tiled = !thin && ground !== GROUND.grass && ground !== GROUND.dirt && !!district && rand(i * 3 + j * 11, 21) < district.walkTiles;
    codes.push(ground | (tiled ? TILED : 0) | (thin ? NARROW : 0));
  }
  return {
    count: codes.length,
    at: (x, z) => {
      const [i, j] = [Math.floor((x - x0) / cell), Math.floor((z - z0) / cell)];
      const id = i < 0 || j < 0 || i >= cols || j >= rows ? -1 : label[j * cols + i];
      return id < 0 ? -1 : codes[id];
    },
  };
}
