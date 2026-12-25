import type pavement from '../../../config/pavement.json';
import { rand } from '../rings';
import { type Arm, corner, meetings } from '../streetWear';

type Config = (typeof pavement)['streets']['grid'];

/**
 * Los rombos blancos de «no bloquear» de un cruce: desde una esquina (`x`, `z`), un lado a lo largo de cada calle
 * (`a` y `b`, vectores de un metro), cuánto mide cada uno (m) y en cuántos rombos se parte.
 */
export interface CrossGrid {
  x: number;
  z: number;
  a: [number, number];
  b: [number, number];
  length: [number, number];
  cells: [number, number];
}

/** Hasta dónde llega la calzada de una calle desde su eje, a su izquierda y a su derecha, cerca de `s`. */
export type Sides = (road: Arm, s: number) => [number, number];

/** Desde aquí (coseno) una calle va a lo largo de un lado de los rombos. */
const ALONG = 0.9;
/** Un paso cebra más adentro que esto (parte del lado) no los corta. */
const DEEPEST = 0.4;

/** Más de esto no cabe en el código de un texel. */
const MOST = 15;
/** Desde qué cerca de una calle del tramo se mira un cruce medido en la foto (m). */
const NEARBY = 80;

/**
 * Los cruces con semáforo (`lit`: x, z) que llevan rombos: los que se ven en una foto fechada, y de los demás una parte, según
 * el barrio. `crossing` es el ancho de un paso cebra (m). Los de `drawn` van tenga o no semáforo el mapa: su esquina, el giro
 * de un lado (grados) y lo que mide cada uno (m), contado en la foto; también paran antes del paso cebra.
 */
export function crossGrids(roads: Arm[], cfg: Config, lit: number[], sides: Sides, crossing: number): CrossGrid[] {
  const drawn = cfg.drawn.filter(([x, z]) => roads.some(({ xz }) => xz.some((v, k) => k % 2 === 0 && Math.hypot(v - x, xz[k + 1] - z) < NEARBY))).map(([x, z, turn, ...length]): CrossGrid => {
    const [dx, dz] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    return { x, z, a: [dx, dz], b: [-dz, dx], length: length as [number, number], cells: [0, 0] };
  });
  const finish = (grids: CrossGrid[]): CrossGrid[] => {
    if (grids.length) for (const zebra of zebras(roads)) for (const g of grids) stopBefore(g, zebra, crossing / 2 + cfg.clear);
    for (const g of grids) g.cells = cellsOf(g.length, cfg);
    return grids.filter((g) => Math.min(...g.length) >= cfg.min);
  };
  if (!lit.length) return finish(drawn);
  const always = new Set<string>();
  for (let k = 0; k < lit.length; k += 2) always.add(corner(lit[k], lit[k + 1]));
  const seen = (list: number[][], x: number, z: number): boolean => list.some(([a, b]) => Math.hypot(a - x, b - z) < cfg.near);
  const out: (CrossGrid & { own: boolean })[] = [];
  for (const [key, meets] of meetings(roads.filter((road) => road.priority >= cfg.minPriority && road.priority <= cfg.maxPriority && road.half >= cfg.minHalf))) {
    if (!always.has(key) || meets.reduce((sum, m) => sum + m.arms, 0) < 3) continue;
    // La más ancha manda; a igual ancho, la que va más de este a oeste: el mismo resultado desde cualquier tramo.
    const wider = (a: (typeof meets)[number], b: (typeof meets)[number]): number => b.road.half - a.road.half || Math.abs(b.dx) - Math.abs(a.dx);
    const [main, ...others] = [...meets].sort(wider);
    const cross = others.find((m) => Math.abs(main.dx * m.dz - main.dz * m.dx) > cfg.square);
    if (!cross) continue;
    const [i, j] = key.split(',').map(Number);
    const [x, z] = [i / 4, j / 4];
    if (drawn.some((g) => place(g, x, z).every((at, k) => at > 0 && at < g.length[k]))) continue;
    const own = seen(cfg.yes, x, z) || (!seen(cfg.no, x, z) && rand(i * 3 + j * 7, 17) <= Math.min(main.road.grid, cross.road.grid));
    // Entre los bordes de las dos: a lo largo de cada una, lo que mide la otra.
    const sin = main.dx * cross.dz - main.dz * cross.dx;
    const span = (road: Arm, s: number, turn: number): [number, number] => {
      const [left, right] = sides(road, s);
      const [from, to] = [-left / turn, right / turn].sort((p, q) => p - q);
      const inset = cfg.inset / Math.abs(turn);
      return [from + inset, to - inset];
    };
    const [b0, b1] = span(main.road, main.s, sin);
    const [a0, a1] = span(cross.road, cross.s, -sin);
    const length: [number, number] = [a1 - a0, b1 - b0];
    if (Math.min(...length) < cfg.min) continue;
    out.push({
      x: x + a0 * main.dx + b0 * cross.dx,
      z: z + a0 * main.dz + b0 * cross.dz,
      a: [main.dx, main.dz],
      b: [cross.dx, cross.dz],
      length,
      cells: [0, 0],
      own,
    });
  }
  // Una explanada de varias avenidas no lleva rombos.
  const whole = joined(out, cfg.join).filter((g) => Math.max(...g.length) <= cfg.max);
  return finish([...whole, ...drawn]);
}

const cellsOf = (length: number[], cfg: Config): [number, number] => length.map((l) => Math.min(MOST, Math.max(2, Math.round(l / cfg.cell)))) as [number, number];

/** Las dos puntas de un paso cebra, de un borde al otro de su calle, y hacia dónde va ella. */
interface Zebra {
  ends: [number, number][];
  dx: number;
  dz: number;
}

function zebras(roads: Arm[]): Zebra[] {
  const out: Zebra[] = [];
  for (const { xz, s, half, crossings } of roads) {
    for (const at of crossings) {
      let k = 1;
      while (k < s.length - 1 && s[k] < at) k++;
      const l = s[k] - s[k - 1];
      if (!(l > 0)) continue;
      const [dx, dz] = [(xz[k * 2] - xz[k * 2 - 2]) / l, (xz[k * 2 + 1] - xz[k * 2 - 1]) / l];
      const [x, z] = [xz[k * 2 - 2] + dx * (at - s[k - 1]), xz[k * 2 - 1] + dz * (at - s[k - 1])];
      out.push({ ends: [-half, half].map((w): [number, number] => [x - dz * w, z + dx * w]), dx, dz });
    }
  }
  return out;
}

/** Los rombos acaban `keep` m antes del medio de un paso cebra, que en los datos a veces queda dentro del cruce. */
function stopBefore(g: CrossGrid, { ends, dx, dz }: Zebra, keep: number): void {
  const [p, q] = ends.map(([x, z]) => place(g, x, z));
  const gap = keep / Math.abs(g.a[0] * g.b[1] - g.a[1] * g.b[0]);
  for (const [k, side] of [g.a, g.b].entries()) {
    if (Math.abs(side[0] * dx + side[1] * dz) < ALONG) continue;
    const [length, across] = [g.length[k], g.length[1 - k]];
    // Solo si cruza de verdad por delante, y no en medio del cruce.
    const met = Math.min(across, Math.max(p[1 - k], q[1 - k])) - Math.max(0, Math.min(p[1 - k], q[1 - k]));
    const from = Math.max(p[k], q[k]) + gap;
    const to = Math.min(p[k], q[k]) - gap;
    if (met < 1) continue;
    if (from > 0 && from < length * DEEPEST) {
      g.x += side[0] * from;
      g.z += side[1] * from;
      g.length[k] -= from;
      for (const e of [p, q]) e[k] -= from;
    } else if (to < length && to > length * (1 - DEEPEST)) g.length[k] = to;
  }
}

/** Dónde cae un punto en un cruce: a lo largo de cada uno de sus lados (m), desde su esquina. */
function place(g: CrossGrid, x: number, z: number): [number, number] {
  const [[ax, az], [bx, bz]] = [g.a, g.b];
  const sin = ax * bz - az * bx;
  return [((x - g.x) * bz - (z - g.z) * bx) / sin, (ax * (z - g.z) - az * (x - g.x)) / sin];
}

/**
 * Los que llevan rombos (`own`), cada uno entero: las dos calzadas de una avenida cruzan la misma calle con uno o dos
 * cruces en los datos, y si quedan a `gap` m o menos son uno solo, aunque a su mitad no le haya tocado.
 */
function joined(grids: (CrossGrid & { own: boolean })[], gap: number): CrossGrid[] {
  const out: CrossGrid[] = [];
  for (const g of [...grids].sort((p, q) => +q.own - +p.own || q.length[0] * q.length[1] - p.length[0] * p.length[1] || p.x - q.x)) {
    const ends = [0, g.length[0]].flatMap((u) => [0, g.length[1]].map((v): [number, number] => [g.x + u * g.a[0] + v * g.b[0], g.z + u * g.a[1] + v * g.b[1]]));
    const near = out.some((host) => {
      const at = ends.map(([x, z]) => place(host, x, z));
      const lo = [0, 1].map((k) => Math.min(...at.map((p) => p[k])));
      const hi = [0, 1].map((k) => Math.max(...at.map((p) => p[k])));
      if ([0, 1].some((k) => lo[k] > host.length[k] + gap || hi[k] < -gap)) return false;
      const turn = host.a[0] * g.a[0] + host.a[1] * g.a[1];
      if (Math.abs(turn) < 0.98 && Math.abs(turn) > 0.17) return true;
      const from = lo.map((v) => Math.min(0, v));
      const to = hi.map((v, k) => Math.max(host.length[k], v));
      host.x += from[0] * host.a[0] + from[1] * host.b[0];
      host.z += from[0] * host.a[1] + from[1] * host.b[1];
      host.length = [to[0] - from[0], to[1] - from[1]];
      return true;
    });
    if (!near && g.own) out.push(g);
  }
  return out;
}

/** Desde aquí, el número del remiendo de un texel (T4) dice en cuántos rombos se parte su cruce. */
export const GRID_CODE = 8;
/** Lo que se le suma al lugar a lo largo, para distinguirlo del vector a una tapa (más corto) y de donde no hay ninguna (más largo). */
export const GRID_AT = 8;

/** El número de un cruce para T4. */
export const gridCode = ({ cells: [n, m] }: CrossGrid): number => GRID_CODE + n + (MOST + 1) * m;
export const GRID_STRIDE = MOST + 1;

/**
 * Pone en `state` (T4), en cada texel de la calzada de un cruce y tres más alrededor, en cuántos rombos se parte y en qué
 * lugar cae, contado en rombos desde la esquina: `grid` (x0, z0, metros por texel y lado) es el tramo. Donde llegan dos
 * (las dos calzadas de una avenida) manda el que queda más cerca.
 */
export function markGrids(grids: CrossGrid[], state: Float32Array, curb: Float32Array, grid: { x0: number; z0: number; t: number; side: number }): void {
  const { x0, z0, t, side } = grid;
  const margin = 3 * t;
  const best = new Map<number, number>();
  for (const g of grids) {
    const [[la, lb], [n, m]] = [g.length, g.cells];
    const sin = g.a[0] * g.b[1] - g.a[1] * g.b[0];
    const code = gridCode(g);
    const reach = Math.hypot(la, lb) * 2 + margin;
    const [i0, i1] = [Math.max(0, Math.floor((g.x - reach - x0) / t + 0.5)), Math.min(side - 1, Math.ceil((g.x + reach - x0) / t + 0.5))];
    const [j0, j1] = [Math.max(0, Math.floor((g.z - reach - z0) / t + 0.5)), Math.min(side - 1, Math.ceil((g.z + reach - z0) / t + 0.5))];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [a, b] = place(g, x0 + (i - 0.5) * t, z0 + (j - 0.5) * t);
        const beyond = Math.max(-a, a - la, -b, b - lb) * Math.abs(sin);
        const p = j * side + i;
        if (beyond > margin || curb[p] > 1.5 * t || beyond >= (best.get(p) ?? Infinity)) continue;
        best.set(p, beyond);
        state[p * 4 + 1] = code;
        state[p * 4 + 2] = GRID_AT + (a / la) * n;
        state[p * 4 + 3] = (b / lb) * m;
      }
    }
  }
}
