import { readFile } from 'node:fs/promises';
import buildingsConfig from '../../config/buildings.json';
import game from '../../config/game.json';
import pedestriansConfig from '../../config/pedestrians.json';
import { GeoFrame } from '../../src/core/geo';
import type { WorldManifest } from '../../src/core/types';
import { EdgeGraph, indexedNow } from '../../src/world/graph';
import { ReliefMesh } from '../../src/world/relief/build';
import { type Footprint, Surroundings, type Wall } from '../../src/world/relief/compose';
import type { DistrictStyle } from '../../src/world/relief/districts';
import { type FenceBlock, FenceLines, buildFence, fenceBlocks, layFence } from '../../src/world/relief/fences';
import { type StreetSources, loadStreets } from '../../src/world/relief/streets';
import { insideRing, signedArea } from '../../src/world/rings';
import type { RoadError, RoadRequest, RoadResult } from '../../src/world/roadWorker';

/** Un tramo de pipeline/checks/check_fences.ts. */

const world = new URL('../../../public/world/', import.meta.url);
globalThis.fetch = async (url) => new Response(await readFile(new URL(String(url), world)));

const manifest = JSON.parse(await readFile(new URL('manifest.json', world), 'utf8')) as WorldManifest;
const geo = new GeoFrame(manifest);
const cfg = buildingsConfig.relief.fences;
const { size, xmin, zmin } = manifest.chunks;
const has = new Set(manifest.buildings.chunks.map(([i, j]) => `${i},${j}`));
const hasRoads = new Set(manifest.roads!.chunks.map(([i, j]) => `${i},${j}`));

/** Frentes medidos en cada barrio (medidas-barrios/resumen.md); [lat, lon] del centro de la muestra. */
const AREAS: Record<string, { at: [number, number]; front: DistrictStyle['front'] }> = {
  Urdesa: { at: [-2.1665, -79.9075], front: { wall: 0.42, fence: 0.2, both: 0.06, open: 0, height: [2, 2.9], setback: [2, 6] } },
  Alborada: { at: [-2.1405, -79.9015], front: { wall: 0.16, fence: 0.07, both: 0.09, open: 0, height: [1.9, 2.8], setback: [2, 4] } },
  Sauces: { at: [-2.1265, -79.8945], front: { wall: 0.02, fence: 0.06, both: 0.05, open: 0, height: [2.3, 2.7], setback: [1, 6] } },
  Guasmo: { at: [-2.269, -79.893], front: { wall: 0.01, fence: 0.07, both: 0.04, open: 0, height: [1.3, 2.6], setback: [1, 3] } },
  Suburbio: { at: [-2.2115, -79.929], front: { wall: 0.03, fence: 0, both: 0.02, open: 0, height: [1.7, 2.9], setback: [1, 3.2] } },
  Centro: { at: [-2.1975, -79.8885], front: { wall: 0, fence: 0.06, both: 0, open: 0, height: [2.5, 2.7], setback: [1, 3.6] } },
};
const centres = Object.entries(AREAS).map(([name, a]) => ({ name, front: a.front, ...geo.toLocal(...a.at) }));

type RawBuilding = [number, number, number, number[], ...number[][]];
const cache = new Map<string, Promise<{ b: RawBuilding[]; r?: number[][]; s?: number[][] }>>();
function buildingsOf(i: number, j: number): Promise<{ b: RawBuilding[]; r?: number[][]; s?: number[][] }> {
  const key = `${i},${j}`;
  let job = cache.get(key);
  if (!job) cache.set(key, (job = readFile(new URL(`buildings/${i}_${j}.json`, world), 'utf8').then((t) => JSON.parse(t))));
  if (cache.size > 40) cache.delete(cache.keys().next().value!);
  return job;
}

const footprint = (ring: number[]): Footprint => {
  const f = { ring, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = 0; k < ring.length; k += 2) {
    f.minX = Math.min(f.minX, ring[k]);
    f.maxX = Math.max(f.maxX, ring[k]);
    f.minZ = Math.min(f.minZ, ring[k + 1]);
    f.maxZ = Math.max(f.maxZ, ring[k + 1]);
  }
  return f;
};

/** Los muros de una huella como los ve compose.ts, sin decidir sus vanos. */
function wallsOf(ring: number[], around: Surroundings): Wall[] {
  const walls: Wall[] = [];
  for (let k = 0; k < ring.length; k += 2) {
    const m = (k + 2) % ring.length;
    const [ax, az, bx, bz] = [ring[k], ring[k + 1], ring[m], ring[m + 1]];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.05) continue;
    const [tx, tz] = [(bx - ax) / length, (bz - az) / length];
    const blocked = (d: number): boolean =>
      [0.25, 0.5, 0.75].filter((s) => around.occupied(ax + (bx - ax) * s - tz * d, az + (bz - az) * s + tx * d, ring)).length >= 2;
    const { party, yard } = buildingsConfig.relief.sides;
    const side = blocked(party) ? 'party' : yard.some(blocked) ? 'yard' : 'street';
    walls.push({ ax, az, bx, bz, length, tx, tz, nx: -tz, nz: tx, side, photo: false, perimeter: 0, address: 0, margin: 0, bay: length, bays: 0, cells: [], flags: 0, shut: [false, false] });
  }
  return walls;
}

/** Las calles de un tramo, armadas por el mismo código del juego. */
let answer: (r: RoadResult | RoadError) => void;
const scope = globalThis as unknown as { self: unknown; postMessage: typeof answer; onmessage: (e: { data: RoadRequest }) => void };
scope.self = globalThis;
scope.postMessage = (r) => answer(r);
await import('../../src/world/roadWorker');
const rasterize = scope.onmessage;
async function rasterOf(i: number, j: number): Promise<RoadResult | null> {
  if (!hasRoads.has(`${i},${j}`)) return null;
  const { raster, drawOrder, crosswalk } = game.roads;
  const file = await (await fetch(`roads/${i}_${j}.json`)).arrayBuffer();
  const job = new Promise<RoadResult | RoadError>((resolve) => (answer = resolve));
  rasterize({
    data: {
      id: 0,
      file,
      x0: xmin + i * size,
      z0: zmin + j * size,
      size,
      raster,
      channelOf: manifest.roads!.materials.map((m) => drawOrder.indexOf(m)),
      stoneChannel: drawOrder.indexOf('paving'),
      slabChannel: drawOrder.indexOf('concrete'),
      crossing: crosswalk.length,
      fit: null,
      spare: [],
    },
  });
  const done = await job;
  if (!done.ok) throw new Error(`calles del tramo ${i}_${j}: ${done.error}`);
  return done;
}

function half(h: number): number {
  const e = (h >> 10) & 31;
  const m = h & 1023;
  const v = e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15);
  return h & 0x8000 ? -v : v;
}

/** Lo que el suelo dibuja en un punto, con el mismo filtrado que la GPU: metros hasta el borde de la vereda (negativo = encima). */
function drawn(r: RoadResult, x: number, z: number): number {
  const t = size / (r.side - 2);
  const at = (texture: Uint16Array, channel: number): number => {
    const [u, v] = [x / t + 0.5, z / t + 0.5];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    let sum = 0;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const [c, q] = [Math.min(r.side - 1, i + di), Math.min(r.side - 1, j + dj)];
      sum += half(texture[(q * r.side + c) * 4 + channel]) * (di ? u - i : 1 - u + i) * (dj ? v - j : 1 - v + j);
    }
    return sum;
  };
  return Math.min(...[0, 1, 2, 3].map((c) => at(r.data[0], c))) - at(r.data[1], 0);
}

/** Por dónde camina la gente (pedestrians.ts): cada vereda y sendero en sus dos extremos de ancho, y el paso de un tramo al siguiente. */
const info = manifest.walks!;
class Net extends EdgeGraph {
  readonly columns = Array.from({ length: 11 }, () => this.column());
}
const walks = await readFile(new URL(info.url, world));
const net = indexedNow(new Net(walks.buffer.slice(walks.byteOffset, walks.byteOffset + walks.byteLength) as ArrayBuffer, info, pedestriansConfig.cell), 'walks');
const metres = (c: number, e: number): number => net.columns[c][e] * info.widthUnit;

/** Punto a `s` m del comienzo de un tramo, corrido `offset` m a la derecha (con la normal suavizada del juego). */
function walkPoint(e: number, s: number, offset: number): [number, number] {
  const [k0, k1] = [net.start[e], net.start[e + 1] - 1];
  let k = k0;
  while (k + 1 < k1 && net.arc[k + 1] <= s) k++;
  const f = Math.min(1, Math.max(0, (s - net.arc[k]) / (net.arc[k + 1] - net.arc[k] || 1)));
  const normal = (q: number): [number, number] => {
    const [ex, ez] = [net.x[q + 1] - net.x[q], net.z[q + 1] - net.z[q]];
    const l = Math.hypot(ex, ez) || 1;
    return [-ez / l, ex / l];
  };
  const own = normal(k);
  const mean = (q: number): [number, number] => (q < k0 || q >= k1 ? own : [(own[0] + normal(q)[0]) / 2, (own[1] + normal(q)[1]) / 2]);
  const [a, b] = [mean(k - 1), mean(k + 1)];
  const [nx, nz] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const l = Math.hypot(nx, nz) || 1;
  return [net.x[k] + (net.x[k + 1] - net.x[k]) * f + (nx / l) * offset, net.z[k] + (net.z[k + 1] - net.z[k]) * f + (nz / l) * offset];
}

interface Exit {
  e: number;
  end: 0 | 1;
}
const exits = new Map<number, Exit[]>();
for (let e = 0; e < net.edges; e++) {
  for (const [node, end] of [[net.from[e], 0], [net.to[e], 1]] as const) exits.set(node, [...(exits.get(node) ?? []), { e, end }]);
}

const lanes = (e: number): { side: number; lo: number; hi: number }[] => {
  const [h, left, right, parkLeft, parkRight] = [0, 1, 2, 3, 4].map((c) => metres(c, e));
  const margin = pedestriansConfig.avoid.edgeMargin;
  if (left + right === 0) return [{ side: 0, lo: -h * pedestriansConfig.walking.pathLane, hi: h * pedestriansConfig.walking.pathLane }];
  const out: { side: number; lo: number; hi: number }[] = [];
  if (left > 0) out.push({ side: -1, lo: -(h + parkLeft + margin * left), hi: -(h + parkLeft + (1 - margin) * left) });
  if (right > 0) out.push({ side: 1, lo: h + parkRight + margin * right, hi: h + parkRight + (1 - margin) * right });
  return out;
};

/** Dónde está quien sale o llega a la punta de un tramo por ese lado. */
function tip(x: Exit, side: number, offset: number): [number, number] {
  const L = net.length[x.e];
  const trims = [5, 6, 7, 8].map((c) => metres(c, x.e));
  const of = (end: number): number => (side < 0 ? trims[end * 2] : side > 0 ? trims[end * 2 + 1] : Math.max(trims[end * 2], trims[end * 2 + 1]));
  const [first, last] = [of(0), of(1)];
  const s = first + last <= L ? (x.end ? L - last : first) : (L * first) / Math.max(first + last, 1e-6);
  return walkPoint(x.e, s, offset);
}

/** Todos los recorridos posibles cerca de un tramo, como puntos cada 0,3 m. */
function walked(x0: number, z0: number): number[] {
  const out: number[] = [];
  const near: number[] = [];
  net.near(x0 + size / 2, z0 + size / 2, size * 0.75, near, new Set());
  const inside = (x: number, z: number): boolean => x > x0 - 30 && x < x0 + size + 30 && z > z0 - 30 && z < z0 + size + 30;
  const nodes = new Set<number>();
  for (const e of near) {
    nodes.add(net.from[e]).add(net.to[e]);
    for (const { lo, hi } of lanes(e)) {
      for (const offset of [lo, (lo + hi) / 2, hi]) {
        for (let s = 0; s <= net.length[e]; s += 0.3) {
          const [x, z] = walkPoint(e, s, offset);
          if (inside(x, z)) out.push(x, z);
        }
      }
    }
  }
  for (const node of nodes) {
    const list = exits.get(node)!;
    for (const a of list) {
      for (const la of lanes(a.e)) {
        for (const u of [0.05, 0.95]) {
          const from = tip(a, la.side, la.lo + (la.hi - la.lo) * u);
          if (!inside(...from)) continue;
          for (const b of list) {
            if (b === a) continue;
            // El lado del otro tramo que le queda más cerca, como en `choose`.
            let to: [number, number] | null = null;
            for (const lb of lanes(b.e)) {
              const p = tip(b, lb.side, lb.lo + (lb.hi - lb.lo) * u);
              if (!to || Math.hypot(p[0] - from[0], p[1] - from[1]) < Math.hypot(to[0] - from[0], to[1] - from[1])) to = p;
            }
            const n = Math.ceil(Math.hypot(to![0] - from[0], to![1] - from[1]) / 0.3);
            for (let k = 0; k <= n; k++) out.push(from[0] + ((to![0] - from[0]) * k) / Math.max(1, n), from[1] + ((to![1] - from[1]) * k) / Math.max(1, n));
          }
        }
      }
    }
  }
  return out;
}

/** Puntos en una grilla de 1 m, para preguntar qué hay cerca. */
class Dots {
  private readonly cells = new Map<number, number[]>();
  constructor(points: ArrayLike<number>, stride = 2) {
    for (let k = 0; k + 1 < points.length; k += stride) {
      const key = this.key(Math.floor(points[k]), Math.floor(points[k + 1]));
      const list = this.cells.get(key);
      if (list) list.push(points[k], points[k + 1]);
      else this.cells.set(key, [points[k], points[k + 1]]);
    }
  }
  private key(i: number, j: number): number {
    return (i + 32768) * 65536 + j + 32768;
  }
  within(x: number, z: number, r: number): boolean {
    for (let i = Math.floor(x - r); i <= Math.floor(x + r); i++) {
      for (let j = Math.floor(z - r); j <= Math.floor(z + r); j++) {
        const list = this.cells.get(this.key(i, j));
        for (let k = 0; list && k < list.length; k += 2) if (Math.hypot(list[k] - x, list[k + 1] - z) < r) return true;
      }
    }
    return false;
  }
}

const lampInfo = manifest.lamps!;
const lampFile = await readFile(new URL(lampInfo.url, world));
const lamps: number[] = [];
for (let k = 0; k < lampInfo.count; k++) lamps.push(lampFile.readInt16LE(k * lampInfo.stride) * lampInfo.unit, lampFile.readInt16LE(k * lampInfo.stride + 2) * lampInfo.unit);
const lampDots = new Dots(lamps);

const parkingInfo = manifest.parking!;
const parkingFile = await readFile(new URL(parkingInfo.url, world));
/** El contorno de cada auto estacionado de un tramo, como puntos cada 0,3 m. */
function parked(i: number, j: number): number[] {
  const out: number[] = [];
  for (const [ci, cj, first, n] of parkingInfo.chunks) {
    if (ci !== i || cj !== j) continue;
    for (let c = first; c < first + n; c++) {
      const o = c * parkingInfo.stride;
      const x = xmin + i * size + (parkingFile.readUInt16LE(o) / 65535) * size;
      const z = zmin + j * size + (parkingFile.readUInt16LE(o + 2) / 65535) * size;
      const a = (parkingFile.readUInt8(o + 4) / 256) * Math.PI * 2;
      for (let u = -2.4; u <= 2.4; u += 0.3) for (const v of [-0.95, 0.95]) out.push(x + Math.cos(a) * u - Math.sin(a) * v, z + Math.sin(a) * u + Math.cos(a) * v);
    }
  }
  return out;
}

export async function checkChunk(i: number, j: number, real: boolean): Promise<unknown> {
  const counts: Record<string, number> = { houses: 0, fences: 0, points: 0, triangles: 0 };
  for (const k of ['calle o vereda (dibujo)', 'calle, vereda o sendero (cuenta)', 'paso de peatones', 'edificio vecino', 'auto estacionado', 'poste', 'puerta tapada']) counts[`bad:${k}`] = 0;
  const areas: Record<string, Record<string, number>> = {};
  const examples: string[] = [];
  const lines: number[] = [];
  const [x0, z0] = [xmin + i * size, zmin + j * size];
  const data = await buildingsOf(i, j);
  const around: number[][] = [];
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) around.push([i + di, j + dj]);
  const beside = (await Promise.all(around.filter(([a, b]) => (a !== i || b !== j) && has.has(`${a},${b}`)).map(([a, b]) => buildingsOf(a, b)))).flatMap((d) => d.b.map((b) => footprint(b[3])));
  const own = data.b.map((b) => footprint(b[3]));
  const roads = around.filter(([a, b]) => hasRoads.has(`${a},${b}`)).map(([a, b]) => `roads/${a}_${b}.json`);
  const sources: StreetSources = { roads, walks: { url: info.url, info }, bridges: manifest.bridges!.url, lamps: { url: manifest.lamps!.url, info: manifest.lamps! }, areas: [], circles: [] };
  const bounds = {
    minX: Math.min(...own.map((f) => f.minX)) - cfg.reach - 2,
    maxX: Math.max(...own.map((f) => f.maxX)) + cfg.reach + 2,
    minZ: Math.min(...own.map((f) => f.minZ)) - cfg.reach - 2,
    maxZ: Math.max(...own.map((f) => f.maxZ)) + cfg.reach + 2,
  };
  const near = beside.filter((f) => f.maxX > bounds.minX && f.minX < bounds.maxX && f.maxZ > bounds.minZ && f.minZ < bounds.maxZ);
  const space = new Surroundings([...own, ...near]);
  // La segunda vez los archivos ya están leídos, como en el juego después del primer tramo.
  await loadStreets(sources, bounds);
  const walls = data.b.map((b) => wallsOf(b[3], space));
  const withShops = new Set((data.s ?? []).map((s) => s[0]));
  const laid = new FenceLines();
  const started = performance.now();
  const streets = await loadStreets(sources, bounds);
  const mesh = new ReliefMesh();
  const fences: { b: number; fence: NonNullable<ReturnType<typeof layFence>>; blocks: FenceBlock[] }[] = [];
  for (let b = 0; b < data.b.length; b++) {
    const [y0, y1, seed, ring, ...holes] = data.b[b];
    if (y1 - y0 >= buildingsConfig.highRiseThreshold || holes.length || Math.abs(signedArea(ring)) >= buildingsConfig.industrial.minArea) continue;
    counts.houses++;
    const zone = centres.find((c) => Math.hypot(ring[0] - c.x, ring[1] - c.z) < 900);
    const tally = zone && (areas[zone.name] ??= { houses: 0 });
    if (tally) tally.houses++;
    const near = centres.reduce((a, c) => (Math.hypot(ring[0] - c.x, ring[1] - c.z) < Math.hypot(ring[0] - a.x, ring[1] - a.z) ? c : a));
    // En la prueba dura todas quieren cerca, con las medidas de su barrio.
    const front = real ? near.front : { ...near.front, wall: 1 };
    const fence = layFence({ seed, y0, ring, own: ring, walls: walls[b], front, iron: { bars: 1 }, blocked: withShops.has(b), around: space, streets, cfg, laid }, (reason) => {
      counts[`no:${reason}`] = (counts[`no:${reason}`] ?? 0) + 1;
      if (tally) tally[`no:${reason}`] = (tally[`no:${reason}`] ?? 0) + 1;
    });
    if (!fence) continue;
    for (const barred of [false, true]) buildFence(mesh, fence, [200, 200, 200], cfg, buildingsConfig.relief.iron, barred);
    fences.push({ b, fence, blocks: fenceBlocks(fence, cfg) });
    counts.fences++;
    if (tally) {
      tally.fences = (tally.fences ?? 0) + 1;
      tally.depth = (tally.depth ?? 0) + fence.depth;
      if (fence.gates.some((g) => g.car)) tally.cars = (tally.cars ?? 0) + 1;
      if (fence.runs.length > 5 || fence.runs.some((r) => r.length > fence.depth + 3 && r !== fence.runs[fence.gates[0].run])) tally.corners = (tally.corners ?? 0) + 1;
    }
  }
  const ms = performance.now() - started;
  counts.triangles = mesh.indices / 3;

  if (fences.length) {
    const people = new Dots(walked(x0, z0));
    const cars = new Dots(around.flatMap(([a, b]) => parked(a, b)));
    const rasters = new Map<string, RoadResult | null>();
    for (const [a, b] of around) rasters.set(`${a},${b}`, await rasterOf(a, b));
    let current = 0;
    const bad = (kind: string, x: number, z: number): void => {
      counts[`bad:${kind}`]++;
      if (examples.length < 3) examples.push(`${kind} en ${x.toFixed(1)}, ${z.toFixed(1)} (tramo ${i}_${j}, edificio ${current})`);
    };
    for (const { b, fence, blocks } of fences) {
      current = b;
      const ring = data.b[b][3];
      for (const r of fence.runs) {
        lines.push(j * 1000 + i, r.ax, r.az, r.bx, r.bz);
        const [dx, dz] = [(r.bx - r.ax) / r.length, (r.bz - r.az) / r.length];
        const n = Math.max(1, Math.ceil(r.length / 0.2));
        for (let k = 0; k <= n; k++) {
          for (const d of [-fence.thickness / 2, fence.thickness / 2]) {
            const x = r.ax + (r.bx - r.ax) * (k / n) - dz * d;
            const z = r.az + (r.bz - r.az) * (k / n) + dx * d;
            counts.points++;
            if (streets.at(x, z) !== 'free') bad('calle, vereda o sendero (cuenta)', x, z);
            const [ci, cj] = [Math.floor((x - xmin) / size), Math.floor((z - zmin) / size)];
            const raster = rasters.get(`${ci},${cj}`);
            // La textura mide 1,25 m por punto: en las esquinas se corre unos centímetros.
            if (raster && drawn(raster, x - xmin - ci * size, z - zmin - cj * size) < -0.1) bad('calle o vereda (dibujo)', x, z);
            if (people.within(x, z, 0.12)) bad('paso de peatones', x, z);
            if (cars.within(x, z, 0.16)) bad('auto estacionado', x, z);
            if (lampDots.within(x, z, 0.15)) bad('poste', x, z);
            if (space.occupied(x, z, ring)) bad('edificio vecino', x, z);
          }
        }
      }
      // Por la puerta peatonal se tiene que poder pasar: 1,1 m libres hasta el patio.
      const gate = fence.gates.find((g) => !g.car)!;
      const r = fence.runs[gate.run];
      const [dx, dz] = [(r.bx - r.ax) / r.length, (r.bz - r.az) / r.length];
      for (const u of [-0.54, 0, 0.54]) {
        for (let d = 0.4; d >= -0.6; d -= 0.1) {
          const x = r.ax + dx * (gate.at + u) - dz * d;
          const z = r.az + dz * (gate.at + u) + dx * d;
          if (blocks.some((q) => insideRing(q.ring, x, z)) || (d < 0 && space.occupied(x, z, []))) bad('puerta tapada', x, z);
        }
      }
    }
  }
  return { counts, areas, lines, milliseconds: fences.length ? [ms] : [], examples };
}
