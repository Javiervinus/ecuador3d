import type pavement from '../../../config/pavement.json';
import type clutter from '../../../config/clutter.json';
import { rand } from '../rings';

/**
 * El carril de la Metrovía: en los datos, una vía de servicio de una mano y sin vereda entre el parterre y su avenida.
 * `lane`: su clase y de qué medio ancho en adelante; `avenue`: desde qué clase es avenida; `apart`: entre qué distancias van los dos
 * ejes y `gap`: desde qué franja entre las dos calzadas ya no se tocan; `step`: cada cuánto se mide; `share` o `least`: qué parte de
 * la avenida, o cuántos metros, tiene que tenerlo al lado; `past`: cuánto se toma del suelo que sigue, si no hay otra calle más cerca.
 */
export type BusLaneConfig = (typeof pavement)['streets']['busLane'];
export type BlockConfig = (typeof clutter)['spots']['block'];

export interface BusRoad {
  priority: number;
  /** Medio ancho de la calzada, sin el estacionamiento, y sus carriles. */
  half: number;
  lanes: number;
  oneway: boolean;
  /** Vereda de cada lado, en los datos. */
  walks: [number, number];
  xz: number[];
  s: number[];
  /** Del eje al borde izquierdo de la calzada en `at` (m). */
  left(at: number): number;
}

/**
 * El carril del bus a la izquierda de una avenida, cada `step` m desde `from`: a cuánto del borde de ella termina (0 = no hay) y a
 * cuánto va su eje. `roads`: qué calles son.
 */
export interface BusLane {
  from: number;
  step: number;
  edge: Float32Array;
  axis: Float32Array;
  most: number;
  roads: Set<number>;
}

/** Desde aquí (coseno) dos calles van juntas. */
const ALIKE = 0.96;

/** Por cada calle, el carril del bus que lleva a su izquierda (null = ninguno). */
export function busLanes(roads: BusRoad[], cfg: BusLaneConfig): (BusLane | null)[] {
  const buses = [...roads.entries()].filter(([, r]) => r.oneway && r.priority === cfg.lane.priority && !r.lanes && r.half >= cfg.lane.half && r.walks[0] <= 0 && r.walks[1] <= 0);
  if (!buses.length) return roads.map(() => null);
  return roads.map((road) => {
    const { xz, s } = road;
    if (!road.oneway || road.priority < cfg.avenue) return null;
    const [first, last] = [s[0], s[s.length - 1]];
    const count = Math.floor((last - first) / cfg.step) + 1;
    const [edge, axis, used] = [new Float32Array(count), new Float32Array(count), new Set<number>()];
    let found = 0;
    let k = 0;
    for (let c = 0; c < count; c++) {
      const at = first + c * cfg.step;
      while (k + 2 < s.length && s[k + 1] < at) k++;
      const [ex, ez] = [xz[k * 2 + 2] - xz[k * 2], xz[k * 2 + 3] - xz[k * 2 + 1]];
      const long = Math.hypot(ex, ez);
      if (!(long > 0)) continue;
      const [dx, dz] = [ex / long, ez / long];
      const [x, z] = [xz[k * 2] + dx * (at - s[k]), xz[k * 2 + 1] + dz * (at - s[k])];
      const bus = beside(buses, x, z, dx, dz, cfg);
      if (!bus) continue;
      const apart = bus.apart - road.left(at);
      // Con una franja entre los dos ya es un parterre angosto, con su bordillo (strips.ts).
      if (apart - bus.half >= cfg.gap || apart + bus.half <= 0) continue;
      axis[c] = apart;
      edge[c] = apart + bus.half;
      used.add(bus.road);
      found++;
    }
    if (found * cfg.step < cfg.least && found < cfg.share * count) return null;
    // Un hueco corto, donde los datos parten el carril, sigue como lo de al lado.
    for (let c = 1; c + 1 < count; c++) if (!edge[c] && edge[c - 1] && (edge[c + 1] || edge[c + 2])) [edge[c], axis[c]] = [edge[c - 1], axis[c - 1]];
    return { from: first, step: cfg.step, edge, axis, most: edge.reduce((m, v) => Math.max(m, v), 0) + cfg.past, roads: used };
  });
}

/** El carril del bus más cercano a la izquierda de un punto de la avenida, que va hacia (dx, dz). */
function beside(buses: [number, BusRoad][], x: number, z: number, dx: number, dz: number, cfg: BusLaneConfig): { apart: number; half: number; road: number } | null {
  let best: { apart: number; half: number; road: number } | null = null;
  for (const [road, { xz, half }] of buses) {
    for (let k = 0; k + 3 < xz.length; k += 2) {
      const [ex, ez] = [xz[k + 2] - xz[k], xz[k + 3] - xz[k + 1]];
      const turn = ex * dz - ez * dx;
      // Dónde cruza la perpendicular de la avenida: a `u` de este pedazo y a `apart` del eje. La izquierda es (dz, −dx).
      const along = ex * dx + ez * dz;
      if (along <= 0 || along * along < ALIKE * ALIKE * (along * along + turn * turn)) continue;
      const u = ((x - xz[k]) * dx + (z - xz[k + 1]) * dz) / along;
      if (u < 0 || u > 1) continue;
      const apart = (xz[k] + ex * u - x) * dz - (xz[k + 1] + ez * u - z) * dx;
      if (apart >= cfg.apart[0] && apart <= cfg.apart[1] && (!best || apart < best.apart)) best = { apart, half, road };
    }
  }
  return best;
}

/** A cuánto del borde izquierdo de su avenida termina el carril del bus en `at` (m; 0 = no hay). */
export function busEdge({ from, step, edge }: BusLane, at: number): number {
  return edge[Math.min(edge.length - 1, Math.max(0, Math.round((at - from) / step)))];
}

/** ¿Le queda ahí al bus su ancho? Su eje tiene que ir al menos a `room` m del borde de la avenida. */
export function busFits({ from, step, axis }: BusLane, at: number, room: number): boolean {
  return axis[Math.min(axis.length - 1, Math.max(0, Math.round((at - from) / step)))] >= room;
}

/** De qué avenida es cada texel si el carril del bus, y el parterre que le sigue a su izquierda, cuentan como de la suya. */
export function withBuses(owner: Float32Array, across: Float32Array, buses: (BusLane | null)[]): Float32Array {
  const whose = new Map<number, number>();
  buses.forEach((bus, n) => bus?.roads.forEach((road) => whose.set(road, n)));
  return whose.size ? owner.map((n, p) => (across[p] < 0 ? (whose.get(n) ?? n) : n)) : owner;
}

/**
 * La fila de bloques entre el carril del bus y su avenida: a lo largo, cada `every` m, con alguno que falta. `clear` dice si el
 * punto sigue siendo de esa avenida y queda lejos de un cruce o de un paso cebra. Van donde al bus le queda su ancho (`room`).
 */
export function busBlocks(road: BusRoad, lane: BusLane, seed: number, cfg: BlockConfig, clear: (x: number, z: number) => boolean, put: (x: number, z: number, angle: number, seed: number) => void): void {
  const { xz, s } = road;
  let k = 0;
  for (let c = Math.ceil(s[0] / cfg.every); c * cfg.every <= s[s.length - 1]; c++) {
    const at = c * cfg.every;
    const n = Math.min(lane.axis.length - 1, Math.max(0, Math.round((at - lane.from) / lane.step)));
    if (!lane.edge[n] || lane.axis[n] < cfg.room || rand(seed + c, 71) < cfg.gone) continue;
    while (k + 2 < s.length && s[k + 1] < at) k++;
    const [ex, ez] = [xz[k * 2 + 2] - xz[k * 2], xz[k * 2 + 3] - xz[k * 2 + 1]];
    const long = Math.hypot(ex, ez);
    if (!(long > 0)) continue;
    const [dx, dz] = [ex / long, ez / long];
    const off = road.left(at) + cfg.out;
    const [x, z] = [xz[k * 2] + dx * (at - s[k]) + dz * off, xz[k * 2 + 1] + dz * (at - s[k]) - dx * off];
    if (clear(x, z)) put(x, z, Math.atan2(dz, dx), rand(seed + c, 72));
  }
}
