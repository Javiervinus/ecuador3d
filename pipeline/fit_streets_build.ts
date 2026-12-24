import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import districtsConfig from '../config/districts.json';
import game from '../config/game.json';
import pavement from '../config/pavement.json';
import cfg from '../config/streets-fit.json';
import type { WorldManifest } from '../src/core/types';
import { districtFinder, loadDistricts } from '../src/world/relief/districts';
import { signedArea } from '../src/world/rings';
import { encodeFit, type FitColumns, GONE, LEG, nudge, StreetFit } from '../src/world/streets/fit';
import { EdgeGraph, type GraphInfo, indexedNow } from '../src/world/graph';
import { findPieces } from './fit_streets_pieces';
import { type Arm, paintCorners, StreetWear } from '../src/world/streetWear';
import { GROUND, NARROW } from '../src/world/streets/pieces';
import { fitSection, narrowest, type Section, type StreetClass } from '../src/world/streets/rule';

/** La cuenta de pipeline/fit_streets.ts (se arma con vite para usar el mismo código del juego). */

const world = new URL('../../../public/world/', import.meta.url);
globalThis.fetch = async (url) => new Response(await readFile(new URL(String(url).replace('http://world/', ''), world)));
const manifest = JSON.parse(await readFile(new URL('manifest.json', world), 'utf8')) as WorldManifest;
const { size, nx, nz, xmin, zmin } = manifest.chunks;
const quiet = process.argv.includes('--quiet');
const started = performance.now();
const say = (text: string): void => {
  if (!quiet) console.log(`${((performance.now() - started) / 1000).toFixed(1)} s  ${text}`);
};

// ---------------------------------------------------------------- calles: los pedazos de cada tramo, unidos por vía

type Row = [number, number, number, number, number, number, number, number, number[], number[], number[], number[], number?, number?];
interface Way extends StreetClass {
  full: Section;
  s: number[];
  xz: number[];
  /** Una muestra cada `step` m desde s = 0. */
  sections: Section[];
  front: [number, number][];
  median: [boolean, boolean][];
  /** Lo que hay hasta la calzada de al lado (m), si es un parterre. */
  gap: [number, number][];
  changed: boolean;
}
const ways: Way[] = [];
const roadChunks = manifest.roads!.chunks;
const rowsOf: number[][] = [];
{
  const known = new Map<string, number>();
  for (const [i, j] of roadChunks) {
    const { r } = JSON.parse(await readFile(new URL(`roads/${i}_${j}.json`, world), 'utf8')) as { r: Row[] };
    const mine: number[] = [];
    for (const row of r) {
      const [priority, half, left, right, mat, lanes, oneway, tone, xz, s, , , parkL = 0, parkR = 0] = row;
      const head = [priority, half, left, right, mat, lanes, oneway, tone, parkL, parkR].map((v) => Math.round(v * 1000)).join();
      const keys = s.map((at, k) => `${head}|${Math.round(xz[k * 2] * 5)},${Math.round(xz[k * 2 + 1] * 5)},${Math.round(at * 2)}`);
      let id = -1;
      for (const key of keys) id = Math.max(id, known.get(key) ?? -1);
      if (id < 0) {
        id = ways.length;
        ways.push({ priority, lanes, oneway: oneway === 1, full: { travel: [half, half], park: [parkL, parkR], walk: [left, right] }, s: [...s], xz: [...xz], sections: [], front: [], median: [], gap: [], changed: false });
      } else {
        const way = ways[id];
        s.forEach((at, k) => {
          let to = way.s.findIndex((v) => v > at - 0.05);
          if (to < 0) to = way.s.length;
          else if (Math.abs(way.s[to] - at) <= 0.05) return;
          way.s.splice(to, 0, at);
          way.xz.splice(to * 2, 0, xz[k * 2], xz[k * 2 + 1]);
        });
      }
      for (const key of keys) known.set(key, id);
      mine.push(id);
    }
    rowsOf.push(mine);
  }
}
say(`${ways.length} vías en ${roadChunks.length} tramos`);

// ---------------------------------------------------------------- grillas

class Grid {
  private start: Int32Array | null = null;
  private items = new Int32Array(0);
  private readonly cols: number;
  private readonly rows: number;
  constructor(private readonly cell: number, readonly segments: number[]) {
    this.cols = Math.ceil((nx * size) / cell);
    this.rows = Math.ceil((nz * size) / cell);
  }
  private span(o: number, pad: number): [number, number, number, number] {
    const g = this.segments;
    const c = (v: number, origin: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor((v - origin) / this.cell)));
    return [
      c(Math.min(g[o], g[o + 2]) - pad, xmin, this.cols), c(Math.max(g[o], g[o + 2]) + pad, xmin, this.cols),
      c(Math.min(g[o + 1], g[o + 3]) - pad, zmin, this.rows), c(Math.max(g[o + 1], g[o + 3]) + pad, zmin, this.rows),
    ];
  }
  build(stride: number): this {
    const count = new Int32Array(this.cols * this.rows + 1);
    for (let pass = 0; pass < 2; pass++) {
      for (let o = 0; o < this.segments.length; o += stride) {
        const [a, b, c, d] = this.span(o, 0);
        for (let j = c; j <= d; j++) for (let i = a; i <= b; i++) {
          const cell = j * this.cols + i;
          if (pass) this.items[count[cell]++] = o;
          else count[cell + 1]++;
        }
      }
      if (pass) break;
      for (let k = 0; k < this.cols * this.rows; k++) count[k + 1] += count[k];
      this.items = new Int32Array(count[this.cols * this.rows]);
      this.start = count.slice();
    }
    return this;
  }
  /** Segmentos (con repetidos) en las celdas del recuadro. */
  each(x0: number, z0: number, x1: number, z1: number, visit: (o: number) => void): void {
    const c = (v: number, origin: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor((v - origin) / this.cell)));
    const [i0, i1, j0, j1] = [c(Math.min(x0, x1), xmin, this.cols), c(Math.max(x0, x1), xmin, this.cols), c(Math.min(z0, z1), zmin, this.rows), c(Math.max(z0, z1), zmin, this.rows)];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cell = j * this.cols + i;
      for (let k = this.start![cell]; k < this.start![cell + 1]; k++) visit(this.items[k]);
    }
  }
}

const walls = new Grid(8, []);
const footprints: number[][] = [];
for (const [i, j] of manifest.buildings.chunks) {
  const { b } = JSON.parse(await readFile(new URL(`buildings/${i}_${j}.json`, world), 'utf8')) as { b: [number, number, number, number[]][] };
  for (const [, , , ring] of b) {
    footprints.push(ring);
    if (Math.abs(signedArea(ring)) < cfg.minFootprint) continue;
    for (let k = 0; k < ring.length; k += 2) {
      const m = (k + 2) % ring.length;
      walls.segments.push(ring[k], ring[k + 1], ring[m], ring[m + 1]);
    }
  }
}
walls.build(4);
say(`${walls.segments.length / 4} muros`);

/** ax, az, bx, bz, vía, s del inicio. */
const axes = new Grid(16, []);
ways.forEach((way, id) => {
  for (let k = 0; k + 1 < way.s.length; k++) axes.segments.push(way.xz[k * 2], way.xz[k * 2 + 1], way.xz[k * 2 + 2], way.xz[k * 2 + 3], id, way.s[k]);
});
axes.build(6);

/** Del punto hacia (dx, dz), a cuánto está la primera pared (Infinity si no hay antes de `reach`). */
function wallAt(x: number, z: number, dx: number, dz: number, reach: number): number {
  let best = Infinity;
  const g = walls.segments;
  walls.each(x, z, x + dx * reach, z + dz * reach, (o) => {
    const [ex, ez] = [g[o + 2] - g[o], g[o + 3] - g[o + 1]];
    const det = dx * ez - dz * ex;
    if (Math.abs(det) < 1e-9) return;
    const [rx, rz] = [g[o] - x, g[o + 1] - z];
    const d = (rx * ez - rz * ex) / det;
    const u = (rx * dz - rz * dx) / det;
    if (u >= 0 && u <= 1 && d > 0 && d < best && d <= reach) best = d;
  });
  return best;
}

/** ¿Está el punto sobre la calzada de otra calle de carros? */
function onOther(x: number, z: number, self: number): boolean {
  let hit = false;
  const g = axes.segments;
  axes.each(x - 10, z - 10, x + 10, z + 10, (o) => {
    if (hit || g[o + 4] === self) return;
    const other = ways[g[o + 4]];
    if (other.priority < cfg.minPriority) return;
    const [ex, ez] = [g[o + 2] - g[o], g[o + 3] - g[o + 1]];
    const u = Math.min(1, Math.max(0, ((x - g[o]) * ex + (z - g[o + 1]) * ez) / (ex * ex + ez * ez || 1)));
    if (Math.hypot(x - g[o] - u * ex, z - g[o + 1] - u * ez) < other.full.travel[0]) hit = true;
  });
  return hit;
}

// ---------------------------------------------------------------- medidas y ajuste

const { step } = cfg;
const at = (way: Way, s: number): [number, number, number, number] => {
  let k = 0;
  while (k + 2 < way.s.length && way.s[k + 1] < s) k++;
  const [ax, az, bx, bz] = [way.xz[k * 2], way.xz[k * 2 + 1], way.xz[k * 2 + 2], way.xz[k * 2 + 3]];
  const l = Math.hypot(bx - ax, bz - az) || 1;
  const t = Math.min(1, Math.max(0, (s - way.s[k]) / ((way.s[k + 1] - way.s[k]) || 1)));
  return [ax + (bx - ax) * t, az + (bz - az) * t, (bx - ax) / l, (bz - az) / l];
};
const inScope = (way: Way): boolean => way.priority >= cfg.minPriority && way.priority <= cfg.maxPriority && way.s.length > 1;
/** A la izquierda del dibujo queda (dz, −dx): x = este, z = sur. */
const outward = (side: number, dx: number, dz: number): [number, number] => (side === 0 ? [dz, -dx] : [-dz, dx]);

for (const [id, way] of ways.entries()) {
  if (!inScope(way)) continue;
  const count = Math.floor(way.s[way.s.length - 1] / step) + 2;
  for (let n = 0; n < count; n++) {
    const front: [number, number] = [Infinity, Infinity];
    const median: [boolean, boolean] = [false, false];
    const gap: [number, number] = [Infinity, Infinity];
    if (n * step >= way.s[0] - step && n * step <= way.s[way.s.length - 1] + step) {
      for (const side of [0, 1]) {
        const curb = way.full.travel[side] + way.full.park[side];
        const reach = curb + cfg.reach;
        for (let q = 0; q < cfg.rays; q++) {
          const s = (n + (q - (cfg.rays - 1) / 2) / cfg.rays) * step;
          if (s < way.s[0] || s > way.s[way.s.length - 1]) continue;
          const [x, z, dx, dz] = at(way, s);
          const [ox, oz] = outward(side, dx, dz);
          const d = wallAt(x, z, ox, oz, reach);
          // Otra calzada antes de la pared: es un parterre o una esquina.
          let cut = Infinity;
          for (let r = curb * 0.6; r < Math.min(d, curb + 5); r += 0.25) {
            if (!onOther(x + ox * r, z + oz * r, id)) continue;
            cut = r;
            break;
          }
          if (cut < Infinity) {
            median[side] = true;
            gap[side] = Math.min(gap[side], cut - curb);
          }
          // El borde de afuera de la vereda no se mueve: ahí empiezan los cerramientos (relief/streets.ts).
          else if (d < Infinity) front[side] = Math.min(front[side], d, curb + (way.full.walk[side] || cfg.verge));
        }
      }
    }
    way.front.push(front);
    way.median.push(median);
    way.gap.push(gap);
  }
}
say('fachadas medidas');

const copy = (s: Section): Section => ({ travel: [...s.travel], park: [...s.park], walk: [...s.walk] });
const SMALL = 1.5;
for (const way of ways) {
  if (!inScope(way)) continue;
  const n = way.front.length;
  // La pared más cercana a lo largo de una muestra a cada lado; una que tapa el eje es un error de los datos.
  const near = way.front.map((_, k) =>
    [0, 1].map((side) => Math.min(...[k - 1, k, k + 1].filter((q) => q >= 0 && q < n).map((q) => (way.front[q][side] < SMALL ? Infinity : way.front[q][side])))) as [number, number],
  );
  const thinnest = narrowest(cfg, way, way.full.travel[0] + way.full.travel[1]);
  way.sections = near.map((front, k) => {
    const s = copy(fitSection(cfg, way, way.full, front));
    // Un parterre que las dos calzadas casi se comen: cada una le cede algo.
    for (const side of [0, 1]) {
      const spare = Math.min(cfg.divider.give, (cfg.divider.width - way.gap[k][side]) / 2, s.travel[0] + s.travel[1] - thinnest);
      if (way.gap[k][side] > cfg.divider.from && spare > 0) s.travel[side] -= spare;
    }
    return s;
  });
  // Sin quiebres: el borde se mete y se sale de a poco.
  for (const side of [0, 1]) {
    for (const key of ['park', 'travel'] as const) {
      const v = way.sections.map((s) => s[key][side]);
      for (let k = 1; k < n; k++) v[k] = Math.min(v[k], v[k - 1] + cfg.slope[key] * step);
      for (let k = n - 2; k >= 0; k--) v[k] = Math.min(v[k], v[k + 1] + cfg.slope[key] * step);
      way.sections.forEach((s, k) => (s[key][side] = v[k]));
    }
  }
}

// ---------------------------------------------------------------- vereda, y continuidad entre vías que se siguen

{
  // Donde termina una vía y sigue otra derecho, las dos quedan con el borde más angosto.
  const ends = new Map<string, { way: Way; k: number; dx: number; dz: number }[]>();
  for (const way of ways) {
    if (!inScope(way)) continue;
    const last = way.s.length - 1;
    for (const end of [0, 1]) {
      const v = end ? last : 0;
      const [, , dx, dz] = at(way, end ? way.s[last] : way.s[0]);
      const key = `${Math.round(way.xz[v * 2] * 2)},${Math.round(way.xz[v * 2 + 1] * 2)}`;
      const list = ends.get(key) ?? [];
      list.push({ way, k: end ? 1 : 0, dx, dz });
      ends.set(key, list);
    }
  }
  const edge = (w: Way, end: number): number => (end ? w.sections.length - 1 : Math.floor(w.s[0] / step));
  for (const list of ends.values()) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const [p, q] = [list[a], list[b]];
      const along = p.dx * q.dx + p.dz * q.dz;
      if (Math.abs(along) < 0.94 || p.way.priority !== q.way.priority || p.way === q.way) continue;
      for (const side of [0, 1]) {
        const other = along > 0 ? side : 1 - side;
        const [u, w] = [p.way.sections[edge(p.way, p.k)], q.way.sections[edge(q.way, q.k)]];
        for (const key of ['travel', 'park'] as const) {
          const cutU = p.way.full[key][side] - u[key][side];
          const cutW = q.way.full[key][other] - w[key][other];
          const cut = Math.max(cutU, cutW);
          if (key === 'park' && (!p.way.full.park[side] || !q.way.full.park[other])) continue;
          u[key][side] = Math.max(0, p.way.full[key][side] - cut);
          w[key][other] = Math.max(0, q.way.full[key][other] - cut);
        }
      }
    }
  }
  for (const way of ways) {
    if (!inScope(way)) continue;
    const n = way.sections.length;
    for (const side of [0, 1]) for (const key of ['park', 'travel'] as const) {
      const v = way.sections.map((s) => s[key][side]);
      for (let k = 1; k < n; k++) v[k] = Math.min(v[k], v[k - 1] + cfg.slope[key] * step);
      for (let k = n - 2; k >= 0; k--) v[k] = Math.min(v[k], v[k + 1] + cfg.slope[key] * step);
      way.sections.forEach((s, k) => (s[key][side] = v[k]));
    }
  }
}
for (const way of ways) {
  if (!inScope(way)) continue;
  const { target, max } = cfg.sidewalk;
  const least = narrowest(cfg, way, way.full.travel[0] + way.full.travel[1], true);
  way.sections.forEach((s, k) => {
    const lack = least - s.travel[0] - s.travel[1];
    if (lack <= 0) return;
    // Lo que se comió de más el suavizado se devuelve por el lado que tiene lugar.
    const spare = [0, 1].map((side) => Math.max(0, Math.min(way.front[k][side], target * 4) - s.travel[side] - s.park[side] - cfg.sidewalk.min));
    const left = Math.min(lack, Math.max(0, Math.min(spare[0], Math.max(lack / 2, lack - spare[1]))));
    s.travel = [s.travel[0] + left, s.travel[1] + lack - left];
  });
  way.sections.forEach((s, k) => {
    for (const side of [0, 1]) {
      const curb = s.travel[side] + s.park[side];
      const old = way.full.travel[side] + way.full.park[side];
      const own = way.full.walk[side];
      const front = way.front[k][side] < SMALL ? Infinity : way.front[k][side];
      let walk = own > 0 ? own + (old - curb) : 0;
      if (!way.median[k][side] && front < Infinity) walk = Math.max(walk, target);
      s.walk[side] = Math.max(0, Math.min(walk, max, front - curb));
    }
  });
  way.changed = way.sections.some((s) => [0, 1].some((side) => way.full.travel[side] - s.travel[side] > 0.04 || way.full.park[side] - s.park[side] > 0.04 || Math.abs(s.walk[side] - way.full.walk[side]) > 0.04));
}
// Una avenida con el ancho de su parterre medido: lo que sobra hasta la otra calzada es asfalto, del lado de adentro.
// El parterre lleva bordillo en todo su contorno, también junto a los retornos, y es de césped.
const planted = new Set<Way>();
for (const avenue of cfg.avenues) {
  const [x0, z0, x1, z1] = avenue.box;
  const own = ways.filter((w) => w.oneway && w.priority === avenue.priority && w.s.length > 1 && w.xz.some((v, k) => k % 2 === 0 && v > x0 && v < x1 && w.xz[k + 1] > z0 && w.xz[k + 1] < z1));
  const wide = (z: number): number => {
    const m = avenue.median;
    const k = m.findIndex(([to]) => to <= z);
    if (k <= 0) return m[k < 0 ? m.length - 1 : 0][1];
    return m[k - 1][1] + ((m[k][1] - m[k - 1][1]) * (z - m[k - 1][0])) / (m[k][0] - m[k - 1][0]);
  };
  /** Metros hasta el eje de la calzada de vuelta, y su medio ancho, mirando a la izquierda (se circula por la derecha). */
  const across = (x: number, z: number, dx: number, dz: number): [number, number] | null => {
    let best: [number, number] | null = null;
    for (const w of own) {
      for (let k = 0; k + 1 < w.s.length; k++) {
        const [ax, az] = [w.xz[k * 2] - x, w.xz[k * 2 + 1] - z];
        const [ex, ez] = [w.xz[k * 2 + 2] - w.xz[k * 2], w.xz[k * 2 + 3] - w.xz[k * 2 + 1]];
        if (ex * dx + ez * dz > 0) continue;
        const [ox, oz] = outward(0, dx, dz);
        const det = ox * ez - oz * ex;
        if (Math.abs(det) < 1e-6) continue;
        const [far, u] = [(ax * ez - az * ex) / det, (ax * oz - az * ox) / det];
        if (u >= -0.01 && u <= 1.01 && far > 0 && far < (best?.[0] ?? avenue.reach)) best = [far, w.sections[0].travel[0]];
      }
    }
    return best;
  };
  // Aquí no se angosta por un estorbo suelto: el borde y su línea van seguidos.
  for (const way of own) {
    way.sections.forEach((s, k) => {
      const [x, z] = at(way, Math.min(way.s[way.s.length - 1], Math.max(way.s[0], k * step)));
      if (x < x0 || x > x1 || z < z0 || z > z1) return;
      s.walk[1] = Math.max(0, s.walk[1] - way.full.travel[1] + s.travel[1]);
      s.travel = [...way.full.travel];
    });
  }
  /** El carril de retorno que va a lo largo, por dentro del parterre: metros hasta su borde y si va en contra; null si no hay. */
  const lanes = ways.filter((w) => w.priority === avenue.turns && w.s.length > 1 && w.xz.every((v, k) => (k % 2 ? v > z0 && v < z1 : v > x0 && v < x1)));
  const beside = (x: number, z: number, dx: number, dz: number, reach: number): { gap: number; against: boolean } | null => {
    const [ox, oz] = outward(0, dx, dz);
    let best: { far: number; gap: number; against: boolean } | null = null;
    for (const w of lanes) {
      for (let k = 0; k + 1 < w.s.length; k++) {
        const [ax, az] = [w.xz[k * 2] - x, w.xz[k * 2 + 1] - z];
        const [ex, ez] = [w.xz[k * 2 + 2] - w.xz[k * 2], w.xz[k * 2 + 3] - w.xz[k * 2 + 1]];
        const ahead = ex * dx + ez * dz;
        if (Math.abs(ahead) < avenue.beside * Math.hypot(ex, ez)) continue;
        const det = ox * ez - oz * ex;
        const [far, u] = [(ax * ez - az * ex) / det, (ax * oz - az * ox) / det];
        if (u >= -0.01 && u <= 1.01 && far > 0 && far < (best?.far ?? reach)) best = { far, gap: far - w.sections[0].travel[0], against: ahead < 0 };
      }
    }
    return best;
  };
  // Un carril de retorno va pegado a la calzada de su mismo sentido; de la contraria lo aparta un separador, y si no cabe, ella cede.
  const strips = own.map((way) =>
    way.sections.map((s, k) => {
      const [x, z, dx, dz] = at(way, Math.min(way.s[way.s.length - 1], Math.max(way.s[0], k * step)));
      const hit = x > x0 && x < x1 && z > z0 && z < z1 ? across(x, z, dx, dz) : null;
      if (!hit) return 0;
      const lane = beside(x, z, dx, dz, hit[0]);
      if (lane) {
        const free = lane.gap - s.travel[0];
        if (lane.against) return Math.max(-avenue.give, Math.min(0, free - avenue.divider));
        return free < avenue.divider ? Math.min(avenue.most, Math.max(0, free)) : 0;
      }
      return Math.min(avenue.most, Math.max(0, (hit[0] - hit[1] - s.travel[0] - wide(z)) / 2));
    }),
  );
  own.forEach((way, n) => {
    const v = strips[n];
    for (let k = 1; k < v.length; k++) v[k] = Math.min(v[k], v[k - 1] + avenue.slope * step);
    for (let k = v.length - 2; k >= 0; k--) v[k] = Math.min(v[k], v[k + 1] + avenue.slope * step);
    way.sections.forEach((s, k) => {
      s.park[0] += Math.max(0, v[k]);
      s.travel[0] += Math.min(0, v[k]);
      const [x, z] = at(way, Math.min(way.s[way.s.length - 1], Math.max(way.s[0], k * step)));
      if (x > x0 && x < x1 && z > z0 && z < z1) s.walk[0] = avenue.kerb;
    });
    way.changed = true;
    planted.add(way);
  });
  for (const way of ways) {
    if (way.priority !== avenue.turns || way.xz.some((v, k) => (k % 2 ? v < z0 || v > z1 : v < x0 || v > x1))) continue;
    for (const s of way.sections) s.walk = [avenue.kerb, avenue.kerb];
    way.changed = true;
  }
  say(`${avenue.name}: ${own.length} vías, franja de adentro de hasta ${Math.max(...strips.flat()).toFixed(1)} m`);
}
say('calzadas ajustadas');

// ---------------------------------------------------------------- informe

const districts = await loadDistricts(districtsConfig as never, 'http://world/manifest.json', manifest);
const find = districtFinder(districts);
interface Tally { fronts: number; before: number; after: number; runsBefore: number; runsAfter: number; narrow: number; parks: number }
const tally = new Map<string, Tally>();
const examples: string[] = [];
for (const way of ways) {
  if (!inScope(way)) continue;
  for (const side of [0, 1]) {
    let [wasBad, isBad] = [false, false];
    way.sections.forEach((s, k) => {
      const curb = way.full.travel[side] + way.full.park[side];
      const front = way.front[k][side];
      const applies = front < curb + cfg.sidewalk.max && front >= SMALL && !way.median[k][side];
      const [x, z] = at(way, Math.min(way.s[way.s.length - 1], Math.max(way.s[0], k * step)));
      const name = applies || wasBad || isBad ? find(x, z, 1).id : '';
      const old = applies && Math.min(way.full.walk[side], front - curb) < cfg.sidewalk.min - 0.05;
      const now = applies && Math.min(s.walk[side], front - s.travel[side] - s.park[side]) < cfg.sidewalk.min - 0.05;
      if (applies) {
        for (const id of [name, 'TODA']) {
          const t = tally.get(id) ?? tally.set(id, { fronts: 0, before: 0, after: 0, runsBefore: 0, runsAfter: 0, narrow: 0, parks: 0 }).get(id)!;
          t.fronts += step;
          if (old) t.before += step;
          if (now) t.after += step;
          if (old && !wasBad) t.runsBefore++;
          if (now && !isBad) t.runsAfter++;
          if (way.full.travel[side] - s.travel[side] > 0.04) t.narrow += step;
          if (way.full.park[side] - s.park[side] > 0.5) t.parks += step;
        }
      }
      if (now && !isBad && examples.length < 4000) examples.push(`${way.priority} ${way.lanes} ${way.oneway} (${x.toFixed(0)}, ${z.toFixed(0)}) lado ${side} pared ${front.toFixed(1)} borde ${(s.travel[side] + s.park[side]).toFixed(1)} vereda ${s.walk[side].toFixed(1)}`);
      [wasBad, isBad] = [old, now];
    });
  }
}
console.log('barrio            frente km | sin 1 m: antes km (trechos) → después km (trechos) | angostado km | sin estacionar km');
for (const [id, t] of [...tally].sort((a, b) => b[1].fronts - a[1].fronts)) {
  const km = (v: number): string => (v / 1000).toFixed(1).padStart(8);
  console.log(`${id.padEnd(16)} ${km(t.fronts)} | ${km(t.before)} (${t.runsBefore}) → ${km(t.after)} (${t.runsAfter}) | ${km(t.narrow)} | ${km(t.parks)}`);
}
console.log(examples.filter((_, k) => k % Math.ceil(examples.length / 12) === 0).join('\n'));
const changed = ways.filter((w) => w.changed);
say(`${changed.length} vías cambian, ${changed.reduce((sum, w) => sum + w.sections.length, 0)} muestras`);
if (process.argv.includes('--dry')) process.exit(0);

// ---------------------------------------------------------------- el archivo

const cm = (v: number): number => Math.round(v * 100);
const q = (v: number): number => Math.min(255, Math.max(0, Math.round(v / cfg.quantum)));
const parts = (s: Section): number[] => [...s.travel, ...s.park, ...s.walk].map(q);

// Todas, enteras; las de servicio y los senderos no se ajustan.
const slot = new Map<Way, number>();
for (const way of ways) if (way.s.length > 1) slot.set(way, slot.size);
const kept = [...slot.keys()];

/** Pasos cebra e intersecciones de cada vía: los mismos que pinta roadWorker.ts en cada tramo. */
const marks = new Map<Way, [number, number][]>();
for (const [c, [i, j]] of roadChunks.entries()) {
  const { r } = JSON.parse(await readFile(new URL(`roads/${i}_${j}.json`, world), 'utf8')) as { r: Row[] };
  const arms = r.map((row): Arm => ({
    priority: row[0], half: row[1] + Math.max(row[12] ?? 0, row[13] ?? 0), xz: row[8], s: row[9], boxes: [...row[10]], crossings: [...row[11]],
    zebra: new StreetWear(pavement.streets, find, row.slice(0, 8) as number[], row[1], row[8], row[9]).zebra,
  }));
  paintCorners(arms, pavement.streets.zebra, game.roads.crosswalk.length);
  const [x0, z0] = [xmin + i * size, zmin + j * size];
  arms.forEach((arm, n) => {
    const way = ways[rowsOf[c][n]];
    if (!slot.has(way)) return;
    const list = marks.get(way) ?? marks.set(way, []).get(way)!;
    const add = (s: number, half: number): void => {
      const [x, z] = at(way, s);
      if (x < x0 || z < z0 || x >= x0 + size || z >= z0 + size) return;
      if (!list.some(([o, h]) => (h > 0) === half > 0 && Math.abs(o - s) < 0.5)) list.push([s, half]);
    };
    for (const s of arm.crossings) add(s, 0);
    for (let b = 0; b < arm.boxes.length; b += 2) add(arm.boxes[b], arm.boxes[b + 1]);
  });
}

const changedCount = kept.reduce((sum, w) => sum + (w.changed ? w.sections.length : 0), 0);
// Las calzadas sin eje, una vez cada una (se repiten en los tramos que tocan).
const rings = { starts: [0], areas: [] as number[], xz: [] as number[] };
{
  const known = new Set<string>();
  for (const [i, j] of roadChunks) {
    const { a = [] } = JSON.parse(await readFile(new URL(`roads/${i}_${j}.json`, world), 'utf8')) as { a?: [number, ...number[][]][] };
    for (const [, ...own] of a) {
      const key = own[0].slice(0, 8).join();
      if (known.has(key)) continue;
      known.add(key);
      for (const ring of own) {
        rings.areas.push(known.size - 1);
        rings.xz.push(...ring.map(cm));
        rings.starts.push(rings.xz.length / 2);
      }
    }
  }
}

const columns: FitColumns = {
  priority: Uint8Array.from(kept, (w) => w.priority),
  start: new Int32Array(kept.length + 1),
  x: Int32Array.from(kept.flatMap((w) => w.xz.filter((_, k) => k % 2 === 0).map(cm))),
  z: Int32Array.from(kept.flatMap((w) => w.xz.filter((_, k) => k % 2 === 1).map(cm))),
  s: Int32Array.from(kept.flatMap((w) => w.s.map(cm))),
  full: Uint8Array.from(kept.flatMap((w) => parts(w.full))),
  first: new Int32Array(kept.length).fill(-1),
  count: new Int32Array(kept.length),
  samples: new Uint8Array(changedCount * 6),
  markStart: new Int32Array(kept.length + 1),
  markAt: Int32Array.from(kept.flatMap((w) => (marks.get(w) ?? []).map(([s]) => cm(s)))),
  markHalf: Int32Array.from(kept.flatMap((w) => (marks.get(w) ?? []).map(([, half]) => cm(half)))),
  pieceStart: new Int32Array(kept.length + 1), pieceAt: new Int32Array(0), piece: new Uint8Array(0),
  ringStart: Int32Array.from(rings.starts), ringArea: Int32Array.from(rings.areas), ringXZ: Int32Array.from(rings.xz),
  rowStart: new Int32Array(rowsOf.length + 1),
  rowWay: Int32Array.from(rowsOf.flatMap((rows) => rows.map((id) => slot.get(ways[id]) ?? -1))),
  walkFirst: new Int32Array(0), walkAt: new Int32Array(0), walkWay: new Int32Array(0), walkFrom: new Int32Array(0), walkTo: new Int32Array(0),
  driveFirst: new Int32Array(0), driveAt: new Int32Array(0), driveWay: new Int32Array(0), driveFrom: new Int32Array(0), driveTo: new Int32Array(0),
  parking: new Int8Array(manifest.parking!.count * 2),
  lamps: new Int8Array(manifest.lamps!.count * 2),
  trees: new Int8Array(manifest.trees!.count * 2),
};
let filled = 0;
kept.forEach((w, k) => {
  columns.start[k + 1] = columns.start[k] + w.s.length;
  columns.markStart[k + 1] = columns.markStart[k] + (marks.get(w)?.length ?? 0);
  if (!w.changed) return;
  columns.first[k] = filled;
  columns.count[k] = w.sections.length;
  w.sections.forEach((s, n) => parts(s).forEach((v, p) => (columns.samples[p * changedCount + filled + n] = v)));
  filled += w.sections.length;
});
rowsOf.forEach((rows, k) => (columns.rowStart[k + 1] = columns.rowStart[k] + rows.length));

/** La vía que pasa por un punto en esa dirección, y su `s` ahí. `same`: la que ya se venía siguiendo, que se queda si está casi igual de cerca. */
function wayAt(x: number, z: number, dx: number, dz: number, reach: number, same = -1): { id: number; s: number; along: number } | null {
  let best = reach;
  let found: { id: number; s: number; along: number } | null = null;
  const g = axes.segments;
  axes.each(x - reach, z - reach, x + reach, z + reach, (o) => {
    if (ways[g[o + 4]].priority < 2) return;
    const [ex, ez] = [g[o + 2] - g[o], g[o + 3] - g[o + 1]];
    const l = Math.hypot(ex, ez);
    const along = (ex * dx + ez * dz) / (l || 1);
    if (Math.abs(along) < 0.9) return;
    const u = Math.min(1, Math.max(0, ((x - g[o]) * ex + (z - g[o + 1]) * ez) / (l * l || 1)));
    const far = Math.hypot(x - g[o] - u * ex, z - g[o + 1] - u * ez);
    const d = g[o + 4] === same && far < reach ? far - cfg.legs.keep : far;
    if (d >= best) return;
    best = d;
    found = { id: g[o + 4], s: g[o + 5] + u * l, along };
  });
  return found;
}

/** La red del tráfico: carriles de ida y de vuelta, velocidad, clase y marcas de cada tramo. */
class Lanes extends EdgeGraph {
  readonly columns = Array.from({ length: 5 }, () => this.column());
}

/** Una red con la clase de cada tramo; `before` = cuántas columnas van antes en su archivo. */
class Classed extends EdgeGraph {
  readonly kind: Uint8Array;
  constructor(buffer: ArrayBuffer, info: GraphInfo, before: number) {
    super(buffer, info, 500);
    for (let k = 0; k < before; k++) this.column();
    this.kind = this.column();
  }
}

/** Un trecho de un tramo: de `a` a `b` m va por una vía, en ese sentido, con `s` en sus dos puntas. */
interface Leg {
  id: number;
  sign: number;
  a: number;
  b: number;
  from: number;
  to: number;
}
/** Las vías por las que pasa cada tramo de una red (walks, traffic): se buscan cada pocos metros. */
async function edges(name: 'walks' | 'traffic'): Promise<Int32Array[]> {
  const info = manifest[name]!;
  const file = await readFile(new URL(info.url, world));
  const graph = indexedNow(new Classed(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, info, name === 'walks' ? 9 : 3), name);
  const { reach, least, drift, cover, paths } = cfg.legs;
  const [first, ats, way, from, to]: number[][] = [[0], [], [], [], []];
  let [missing, several] = [0, 0];
  for (let e = 0; e < graph.edges; e++) {
    const L = graph.length[e];
    const n = Math.max(1, Math.ceil(L / cfg.legs.step));
    let legs: Leg[] = [];
    let k = graph.start[e];
    for (let i = 0; i < n; i++) {
      const m = ((i + 0.5) * L) / n;
      while (k + 2 < graph.start[e + 1] && graph.arc[k + 1] < m) k++;
      const l = graph.arc[k + 1] - graph.arc[k] || 1;
      const [dx, dz] = [(graph.x[k + 1] - graph.x[k]) / l, (graph.z[k + 1] - graph.z[k]) / l];
      const last = legs[legs.length - 1];
      const hit = wayAt(graph.x[k] + dx * (m - graph.arc[k]), graph.z[k] + dz * (m - graph.arc[k]), dx, dz, reach, last?.id);
      if (!hit) continue;
      const sign = Math.sign(hit.along);
      if (last && last.id === hit.id && last.sign === sign && Math.abs(hit.s - last.to - sign * (m - last.b)) < drift) [last.b, last.to] = [m, hit.s];
      else legs.push({ id: hit.id, sign, a: m, b: m, from: hit.s, to: hit.s });
    }
    // Un cruce o un pedazo suelto no es una calle aparte.
    const long = legs.filter((leg) => leg.b - leg.a >= least);
    if (long.length) legs = long;
    else legs = legs.sort((p, q) => q.b - q.a - p.b + p.a).slice(0, 1);
    // Si casi todo el tramo va por otro lado, tampoco es esa calle; un sendero o una escalera, nunca.
    if (paths.includes(info.classes[graph.kind[e]]) || legs.reduce((sum, leg) => sum + leg.b - leg.a + L / n, 0) < cover * L) legs = [];
    if (!legs.length) {
      missing++;
      legs.push({ id: -1, sign: 1, a: 0, b: L, from: 0, to: 0 });
    }
    // Cada trecho llega hasta el siguiente, y los de afuera hasta la punta: un hueco sin vía sería un salto de ancho.
    const stretch = (leg: Leg, a: number, b: number): Leg => {
      const slope = leg.b - leg.a > least ? (leg.to - leg.from) / (leg.b - leg.a) : leg.sign;
      return { ...leg, a, b, from: leg.from - slope * (leg.a - a), to: leg.to + slope * (b - leg.b) };
    };
    const seams = [0, ...legs.slice(1).map((leg, i) => (legs[i].b + leg.a) / 2), L];
    const whole = legs.map((leg, i) => (leg.id < 0 ? leg : stretch(leg, seams[i], seams[i + 1])));
    if (whole.length > 1) several++;
    for (const leg of whole) {
      ats.push(Math.round((leg.a / (L || 1)) * LEG));
      way.push(leg.id < 0 ? -1 : slot.get(ways[leg.id])!);
      from.push(cm(leg.from));
      to.push(cm(leg.to));
    }
    first.push(ats.length);
  }
  say(`${name}: ${graph.edges} tramos, ${graph.edges - missing} con vía de carros (${several} pasan por varias), ${missing} sin ella`);
  if (missing > graph.edges * cfg.maxMissing) throw new Error(`${name}: ${missing} de ${graph.edges} tramos sin vía; algo no calza y no se guarda nada`);
  return [first, ats, way, from, to].map((v) => Int32Array.from(v));
}
[columns.walkFirst, columns.walkAt, columns.walkWay, columns.walkFrom, columns.walkTo] = await edges('walks');
[columns.driveFirst, columns.driveAt, columns.driveWay, columns.driveFrom, columns.driveTo] = await edges('traffic');

const fit = new StreetFit(columns);
const move = (column: Int8Array, k: number, dx: number, dz: number): void => {
  const [a, b] = [Math.round(dx / cfg.nudge), Math.round(dz / cfg.nudge)];
  const far = Math.max(Math.abs(a), Math.abs(b)) > 127;
  column.set(far ? [GONE, GONE] : [a, b], k * 2);
};

// Autos estacionados: al medio del carril que quedó, o no van.
{
  const info = manifest.parking!;
  const file = await readFile(new URL(info.url, world));
  let [moved, gone] = [0, 0];
  for (const [i, j, first, n] of info.chunks) for (let k = first; k < first + n; k++) {
    const o = k * info.stride;
    const x = xmin + i * size + (file.readUInt16LE(o) / 65535) * size;
    const z = zmin + j * size + (file.readUInt16LE(o + 2) / 65535) * size;
    const hit = nearestLane(x, z);
    if (!hit) continue;
    const { way, side, s, nx, nz, across } = hit;
    // A lo largo de todo el auto: ni pisa el carril ni se sube a la vereda. Si ahí no cabe, un poco más adelante o atrás.
    const { half, long, over, spare, slide } = cfg.parked;
    let put: [number, number] | null = null;
    for (let n = 0; !put && n <= slide * 4; n++) {
      const along = (n % 2 ? 0.5 : -0.5) * Math.ceil(n / 2);
      const [ax, az] = at(way, s + along);
      let [low, high] = [-Infinity, Infinity];
      for (const d of [-long, 0, long]) {
        const now = sectionAt(way, s + along + d);
        const [bx, bz, dx, dz] = at(way, s + along + d);
        const [ox, oz] = outward(side, dx, dz);
        // En una curva las puntas del auto quedan más cerca o más lejos del eje.
        const bend = (ax - nz * d * (side ? -1 : 1) - bx) * ox + (az + nx * d * (side ? -1 : 1) - bz) * oz;
        low = Math.max(low, now.travel[side] + half - bend);
        high = Math.min(high, now.travel[side] + now.park[side] - half - bend);
      }
      if (low > high + over) continue;
      const now = sectionAt(way, s + along);
      const own = across + now.travel[side] + now.park[side] - way.full.travel[side] - way.full.park[side];
      // Pegado al bordillo si hace falta: los carriles del tráfico vienen redondeados y pueden quedar más cerca.
      const off = Math.min(high, Math.max(low + spare, own));
      put = [ax + nx * off - x, az + nz * off - z];
    }
    if (!put) {
      columns.parking.set([GONE, GONE], k * 2);
      gone++;
      continue;
    }
    if (Math.hypot(...put) < 0.03) continue;
    move(columns.parking, k, ...put);
    moved++;
  }
  // Los carriles del tráfico no siempre calzan con lo dibujado: el que aun así estorba, no va.
  const cars = new Map<number, number[]>();
  const spot = { x: 0, z: 0 };
  const poses: number[] = [];
  const cell = 6;
  const keyOf = (x: number, z: number): number => Math.floor(x / cell) * 65536 + Math.floor(z / cell);
  for (const [i, j, first, n] of info.chunks) for (let k = first; k < first + n; k++) {
    const o = k * info.stride;
    spot.x = xmin + i * size + (file.readUInt16LE(o) / 65535) * size;
    spot.z = zmin + j * size + (file.readUInt16LE(o + 2) / 65535) * size;
    const turn = (file.readUInt8(o + 4) / 256) * Math.PI * 2;
    poses.push(spot.x, spot.z, Math.cos(turn), Math.sin(turn));
    if (!nudge(columns.parking, k, spot)) continue;
    poses.splice(k * 4, 2, spot.x, spot.z);
    const key = keyOf(spot.x, spot.z);
    cars.set(key, [...(cars.get(key) ?? []), k]);
  }
  const net = manifest.traffic!;
  const lanesFile = await readFile(new URL(net.url, world));
  const graph = indexedNow(new Lanes(lanesFile.buffer.slice(lanesFile.byteOffset, lanesFile.byteOffset + lanesFile.byteLength) as ArrayBuffer, net, 500), 'traffic');
  const edge = new Float32Array(6);
  const { half, long, body } = cfg.parked;
  let shut = 0;
  for (let e = 0; e < graph.edges; e++) {
    if (graph.columns[4][e] & net.flags.bridge) continue;
    const lanes = graph.columns[0][e] + graph.columns[1][e];
    let v = graph.start[e];
    for (let s = 0; s <= graph.length[e]; s++) {
      while (v + 2 < graph.start[e + 1] && graph.arc[v + 1] < s) v++;
      const l = graph.arc[v + 1] - graph.arc[v] || 1;
      const [dx, dz] = [(graph.x[v + 1] - graph.x[v]) / l, (graph.z[v + 1] - graph.z[v]) / l];
      let [lane, middle] = [net.laneWidth, 0];
      if (fit.edge('drive', e, s / (graph.length[e] || 1), edge)) [lane, middle] = [Math.min(lane, (edge[0] + edge[1]) / (lanes || 1)), (edge[1] - edge[0]) / 2];
      for (let n = 0; n < lanes; n++) {
        const off = (lanes / 2 - n - 0.5) * lane + middle;
        const [x, z] = [graph.x[v] + dx * (s - graph.arc[v]) - dz * off, graph.z[v] + dz * (s - graph.arc[v]) + dx * off];
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of cars.get(keyOf(x + i * cell, z + j * cell)) ?? []) {
          const [px, pz, c, w] = [x - poses[k * 4], z - poses[k * 4 + 1], poses[k * 4 + 2], poses[k * 4 + 3]];
          const ahead = Math.abs(px * c + pz * w) - long;
          const aside = Math.abs(pz * c - px * w) - half;
          if (columns.parking[k * 2] === GONE || Math.hypot(Math.max(0, ahead), Math.max(0, aside)) >= body) continue;
          columns.parking.set([GONE, GONE], k * 2);
          shut++;
        }
      }
    }
  }
  say(`estacionados: ${moved} se corren, ${gone} no van y ${shut} estorbaban en un carril`);
}
/** Las medidas de una vía en `s`, entre dos muestras, tal como se guardan. */
function sectionAt(way: Way, s: number): { travel: number[]; park: number[] } {
  const f = Math.min(way.sections.length - 1, Math.max(0, s / step));
  const [a, b] = [way.sections[Math.floor(f)], way.sections[Math.ceil(f)]];
  const mix = (key: 'travel' | 'park'): number[] => [0, 1].map((side) => (q(a[key][side]) * (1 - (f % 1)) + q(b[key][side]) * (f % 1)) * cfg.quantum);
  return { travel: mix('travel'), park: mix('park') };
}
function nearestLane(x: number, z: number): { way: Way; side: number; s: number; nx: number; nz: number; across: number } | null {
  let best = 1;
  let found: { way: Way; side: number; s: number; nx: number; nz: number; across: number } | null = null;
  const g = axes.segments;
  axes.each(x - 14, z - 14, x + 14, z + 14, (o) => {
    const way = ways[g[o + 4]];
    if (!way.changed) return;
    const [ex, ez] = [g[o + 2] - g[o], g[o + 3] - g[o + 1]];
    const l = Math.hypot(ex, ez) || 1;
    const u = ((x - g[o]) * ex + (z - g[o + 1]) * ez) / (l * l);
    if (u < -0.02 || u > 1.02) return;
    const across = (ex * (z - g[o + 1]) - ez * (x - g[o])) / l;
    const side = across < 0 ? 0 : 1;
    if (!way.full.park[side]) return;
    const off = Math.abs(Math.abs(across) - way.full.travel[side] - way.full.park[side] / 2);
    if (off >= best) return;
    best = off;
    const [nx, nz] = outward(side, ex / l, ez / l);
    found = { way, side, s: g[o + 5] + u * l, nx, nz, across: Math.abs(across) };
  });
  return found;
}

// Postes: siempre por la regla; donde no hay vereda (carreteras) se quedan si no pisan la calzada.
{
  const info = manifest.lamps!;
  const file = await readFile(new URL(info.url, world));
  let [moved, gone, stay] = [0, 0, 0];
  for (let k = 0; k < info.count; k++) {
    const [x, z] = [file.readInt16LE(k * info.stride) * info.unit, file.readInt16LE(k * info.stride + 2) * info.unit];
    const spot = fit.spot(x, z);
    if (spot) {
      move(columns.lamps, k, spot.x - x, spot.z - z);
      moved++;
    } else if (fit.sidewalkNear(x, z) || fit.roadway(x, z, 0.3)) {
      columns.lamps.set([GONE, GONE], k * 2);
      gone++;
    } else stay++;
  }
  say(`postes: ${moved} en su vereda, ${stay} sin vereda cerca, ${gone} no van`);
}

// Árboles de la foto: los que caen en la calzada o en una vereda, por la misma regla.
{
  const info = manifest.trees!;
  let [moved, gone] = [0, 0];
  let k = 0;
  for (const [i, j, n] of info.chunks) {
    const file = await readFile(new URL(info.url.replace('{i}', String(i)).replace('{j}', String(j)), world));
    for (let t = 0; t < n; t++, k++) {
      const o = t * info.stride * 4;
      const [x, z] = [file.readFloatLE(o), file.readFloatLE(o + 8)];
      if (!fit.roadway(x, z, cfg.tree.body) && !fit.sidewalkNear(x, z, 0)) continue;
      const spot = fit.spot(x, z, cfg.tree);
      if (spot) {
        move(columns.trees, k, spot.x - x, spot.z - z);
        moved++;
      } else {
        columns.trees.set([GONE, GONE], k * 2);
        gone++;
      }
    }
  }
  say(`árboles: ${moved} se corren, ${gone} no van`);
}
// De qué es cada pieza de suelo, mirada desde las calles que la rodean.
{
  const roads: number[] = [];
  const edge = new Float32Array(6);
  const { start, x, z, s } = columns;
  for (let w = 0; w < kept.length; w++) for (let k = start[w]; kept[w].priority >= 2 && k + 1 < start[w + 1]; k++) {
    fit.section(w, (s[k] + s[k + 1]) / 200, edge);
    roads.push(x[k] / 100, z[k] / 100, x[k + 1] / 100, z[k + 1] / 100, Math.max(edge[0] + edge[2], edge[1] + edge[3]));
  }
  const pieces = await findPieces({ x0: xmin, z0: zmin, width: nx * size, depth: nz * size, roads, footprints, overview: new URL('overview.jpg', world).pathname, find });
  const [ats, codes]: [number[], number[]] = [[], []];
  kept.forEach((way, w) => {
    for (const side of [0, 1]) {
      let last = -1;
      for (let d = way.s[0]; way.priority >= 2 && d <= way.s[way.s.length - 1]; d += step / 2) {
        const [px, pz, dx, dz] = at(way, d);
        const [ox, oz] = outward(side, dx, dz);
        fit.section(w, d, edge);
        const off = edge[side] + edge[2 + side] + cfg.pieces.beyond;
        const code = side === 0 && planted.has(way) ? NARROW | GROUND.grass : pieces.at(px + ox * off, pz + oz * off);
        if (code < 0 || code === last) continue;
        ats.push(cm(d));
        codes.push(code * 2 + side);
        last = code;
      }
    }
    columns.pieceStart[w + 1] = ats.length;
  });
  columns.pieceAt = Int32Array.from(ats);
  columns.piece = Uint8Array.from(codes);
  say(`${pieces.count} piezas de suelo, ${ats.length} tramos de vereda`);
}

const out = new URL('../../../public/streets/', import.meta.url);
await mkdir(out, { recursive: true });
const raw = encodeFit(columns);
const packed = gzipSync(raw, { level: 9 });
await writeFile(new URL('fit.bin', out), packed);
say(`public/streets/fit.bin: ${(packed.length / 1e6).toFixed(2)} MB (${(raw.length / 1e6).toFixed(1)} MB sin comprimir)`);
