import type { WorldManifest } from '../../src/core/types';
import { Heightmap } from '../../src/world/heightmap';
import cfg from '../../config/streets-fit.json';

/**
 * La rampa de un puente es una pared para la calle que corre a su lado: sin saberlo, la calzada que una casa
 * empuja se iba contra el muro, o debajo de donde el tablero todavía va bajo. Solo cuentan los puentes que puso
 * el paso `overpasses` (`fitted`): los demás siguen como estaban.
 */
interface Deck {
  kind: string;
  width: number;
  margin: number;
  deck: number;
  pts: number[];
  part: number[];
  open?: number[];
  fitted?: number;
}

/** Contrato con pipeline/overpasses.py: parte de rampa (maciza) y lados sin borde. */
const RAMP = 1;
const OPEN = { left: 1, right: 2 } as const;
const CELL = 16;
const PIECE = 3;

/** Del punto hacia (dx, dz), a cuántos metros está el costado de una rampa (Infinity: ninguna antes de `reach`, o el punto va sobre un tablero). */
export type RampFinder = (x: number, z: number, dx: number, dz: number, reach: number) => number;

export async function findRamps(base: string, manifest: WorldManifest): Promise<RampFinder> {
  if (!manifest.bridges) return () => Infinity;
  const hm = await Heightmap.load(base, manifest.heightmap);
  const { bridges } = (await (await fetch(new URL(manifest.bridges.url, base))).json()) as { bridges: Deck[] };
  /** ax, az, bx, bz de cada costado. */
  const sides: number[] = [];
  /** ax, az, bx, bz, medio ancho de cada tramo de tablero. */
  const decks: number[] = [];
  const cells = { sides: new Map<string, number[]>(), decks: new Map<string, number[]>() };
  const put = (map: Map<string, number[]>, id: number, x0: number, z0: number, x1: number, z1: number, pad: number): void => {
    for (let i = Math.floor((Math.min(x0, x1) - pad) / CELL); i <= Math.floor((Math.max(x0, x1) + pad) / CELL); i++)
      for (let j = Math.floor((Math.min(z0, z1) - pad) / CELL); j <= Math.floor((Math.max(z0, z1) + pad) / CELL); j++) {
        const list = map.get(`${i},${j}`);
        if (list) list.push(id);
        else map.set(`${i},${j}`, [id]);
      }
  };
  for (const b of bridges) {
    if (!b.fitted || b.kind !== 'road') continue;
    const half = b.width / 2 + b.margin;
    for (let k = 0; k + 1 < b.part.length; k++) {
      const [ax, az, ay, bx, bz, by] = b.pts.slice(k * 3, k * 3 + 6);
      const long = Math.hypot(bx - ax, bz - az);
      if (long < 1e-6) continue;
      const [tx, tz] = [(bx - ax) / long, (bz - az) / long];
      put(cells.decks, decks.length, ax, az, bx, bz, half);
      decks.push(ax, az, bx, bz, half);
      const solid = b.part[k] === RAMP || b.part[k + 1] === RAMP;
      const n = Math.ceil(long / PIECE);
      for (let i = 0; i < n; i++) {
        const [u0, u1] = [(long * i) / n, (long * (i + 1)) / n];
        const mid = (u0 + u1) / 2 / long;
        const y = ay + (by - ay) * mid - hm.sample(ax + (bx - ax) * mid, az + (bz - az) * mid);
        if (y < cfg.ramp.from || (!solid && y - b.deck > cfg.ramp.clear)) continue;
        // Hacia la derecha del eje: (−tz, tx).
        for (const [side, open] of [[-1, OPEN.left], [1, OPEN.right]] as const) {
          if ((b.open?.[k] ?? 0) & open) continue;
          const [ox, oz] = [-tz * half * side, tx * half * side];
          const wall = [ax + tx * u0 + ox, az + tz * u0 + oz, ax + tx * u1 + ox, az + tz * u1 + oz] as const;
          put(cells.sides, sides.length, ...wall, 0);
          sides.push(...wall);
        }
      }
    }
  }
  const onDeck = (x: number, z: number): boolean =>
    (cells.decks.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []).some((o) => {
      const [ex, ez] = [decks[o + 2] - decks[o], decks[o + 3] - decks[o + 1]];
      const u = Math.min(1, Math.max(0, ((x - decks[o]) * ex + (z - decks[o + 1]) * ez) / (ex * ex + ez * ez)));
      return Math.hypot(x - decks[o] - u * ex, z - decks[o + 1] - u * ez) < decks[o + 4];
    });
  return (x, z, dx, dz, reach) => {
    let best = Infinity;
    const [x1, z1] = [x + dx * reach, z + dz * reach];
    for (let i = Math.floor(Math.min(x, x1) / CELL); i <= Math.floor(Math.max(x, x1) / CELL); i++)
      for (let j = Math.floor(Math.min(z, z1) / CELL); j <= Math.floor(Math.max(z, z1) / CELL); j++)
        for (const o of cells.sides.get(`${i},${j}`) ?? []) {
          const [ex, ez] = [sides[o + 2] - sides[o], sides[o + 3] - sides[o + 1]];
          const det = dx * ez - dz * ex;
          if (Math.abs(det) < 1e-9) continue;
          const [rx, rz] = [sides[o] - x, sides[o + 1] - z];
          const d = (rx * ez - rz * ex) / det;
          const u = (rx * dz - rz * dx) / det;
          if (u >= 0 && u <= 1 && d > 0 && d < best && d <= reach) best = d;
        }
    return best < Infinity && !onDeck(x, z) ? best : Infinity;
  };
}
