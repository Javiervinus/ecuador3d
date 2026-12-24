import type { WorldManifest } from '../../core/types';
import { STEP } from '../graph';
import type { Bore } from './bore';

type TrafficInfo = NonNullable<WorldManifest['traffic']>;

/** Marca de los tramos que van por dentro de un túnel (las del pipeline son 1 y 2). */
export const TUNNEL_FLAG = 4;
/** Columnas de un byte por tramo de traffic.bin, en su orden. */
const COLUMNS = ['forward', 'backward', 'speed', 'kind', 'flags', 'flowForward', 'flowBackward'] as const;

/** Una calle que pasa más que esto (m) por donde el falso túnel asoma sobre el terreno se queda sin tráfico. */
const CROSSING = 8;

/**
 * Suma a la red de calles un tramo por túnel, unido a las calles que llegan a cada boca, y les da a esas
 * el tráfico del túnel: en los datos eran callejones sin salida. Va en pasos cortos: con cuatro túneles, de una
 * vez trababa la imagen del celular medio segundo recién entrado.
 */
export function* addRoads(buffer: ArrayBuffer, info: TrafficInfo, bores: readonly Bore[]): Generator<void, { buffer: ArrayBuffer; info: TrafficInfo }> {
  const { edges: E, points: P, unit } = info;
  const from = new Uint32Array(buffer, 0, E);
  const to = new Uint32Array(buffer, E * 4, E);
  const start = new Uint32Array(buffer, E * 8, E + 1);
  const old = new Int16Array(buffer, E * 12 + 4, P * 2);
  const columns = COLUMNS.map((_, k) => new Uint8Array(buffer, E * 12 + 4 + P * 4 + k * E, E).slice());
  /** Los tramos de los túneles: de qué nodo a cuál, dónde empiezan sus puntos y sus columnas. */
  const roads: { from: number; to: number; start: number; columns: number[] }[] = [];
  const added: number[] = [];

  for (let e = 0; e < E; e++) {
    if (e % STEP === STEP - 1) yield;
    // Casi ninguna calle pasa cerca de un túnel: se descarta por su caja, sin recorrerla.
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = start[e] * 2; i < start[e + 1] * 2; i += 2) {
      const [x, z] = [old[i], old[i + 1]];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    if (!bores.some((bore) => bore.reaches(x0 * unit, z0 * unit, x1 * unit, z1 * unit))) continue;
    let over = 0;
    for (let k = start[e] + 1; k < start[e + 1]; k++) {
      const [ax, az, bx, bz] = [old[k * 2 - 2], old[k * 2 - 1], old[k * 2], old[k * 2 + 1]].map((v) => v * unit);
      const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) / steps;
        if (bores.some((bore) => bore.deckAt(ax + (bx - ax) * t, az + (bz - az) * t, Infinity) > -Infinity)) over += Math.hypot(bx - ax, bz - az) / steps;
      }
    }
    if (over > CROSSING) columns[0][e] = columns[1][e] = 0;
  }

  for (const bore of bores) {
    const { traffic, section } = bore.cfg;
    const { axis, nodes = [axis[0], axis[axis.length - 1]], closed = [] } = bore.info;
    /** El nodo que está en ese punto; con él, las calles que le llegan. */
    const node = (p: readonly number[]): number => {
      let [best, at] = [traffic.snap, -1];
      const look = (k: number, n: number): void => {
        const dx = old[k * 2] * unit - p[0];
        if (Math.abs(dx) >= best) return;
        const d = Math.hypot(dx, old[k * 2 + 1] * unit - p[1]);
        if (d < best) [best, at] = [d, n];
      };
      for (let e = 0; e < E; e++) {
        look(start[e], from[e]);
        look(start[e + 1] - 1, to[e]);
      }
      if (at < 0) throw new Error(`config/tunnels.json: ninguna calle llega a la boca de ${bore.info.id} en ${p.join()}`);
      return at;
    };
    yield;
    const [a, b] = [node(nodes[0]), node(nodes[1])];
    for (const [ax, az, bx, bz] of closed) {
      yield;
      const [m, n] = [node([ax, az]), node([bx, bz])];
      for (let e = 0; e < E; e++) if ((from[e] === m && to[e] === n) || (from[e] === n && to[e] === m)) columns[0][e] = columns[1][e] = 0;
    }
    // Las calles de una sola salida que llegan a la entrada o salen de la salida, hasta el primer cruce.
    const uses = (n: number): number[] => {
      const list: number[] = [];
      for (let e = 0; e < E; e++) {
        if (from[e] === n) list.push(e);
        if (to[e] === n) list.push(e);
      }
      return list;
    };
    for (const [first, onward] of [[a, false], [b, true]] as const) {
      let at = first;
      for (let k = 0; k < 6; k++) {
        yield;
        const list = uses(at);
        const e = list.find((it) => columns[0][it] > 0 && (onward ? from[it] : to[it]) === at);
        if (e === undefined || list.filter((it) => columns[0][it] + columns[1][it] > 0).length > 2 || columns[5][e] >= traffic.flow) break;
        columns[5][e] = traffic.flow;
        // La boca puede quedar antes de la punta de la calle.
        for (let i = start[e]; i < start[e + 1]; i++) if (!Number.isNaN(bore.under(old[i * 2] * unit, old[i * 2 + 1] * unit))) columns[4][e] |= TUNNEL_FLAG;
        at = onward ? to[e] : from[e];
      }
    }
    const begins = P + added.length / 2;
    const [s0, s1] = nodes.map((p) => {
      bore.line.project(p[0], p[1]);
      return bore.line.at.s;
    });
    const n = Math.ceil((s1 - s0) / traffic.points);
    for (let k = 0; k <= n; k++) {
      const p = bore.line.point(s0 + ((s1 - s0) * k) / n, 0);
      added.push(Math.round(p.x / unit), Math.round(p.z / unit));
    }
    roads.push({ from: a, to: b, start: begins, columns: [section.lanes, 0, traffic.speed, Math.max(0, info.classes.indexOf(traffic.kind)), TUNNEL_FLAG, traffic.flow, 0] });
  }

  const [edges, points] = [E + roads.length, P + added.length / 2];
  const out = new ArrayBuffer(edges * 12 + 4 + points * 4 + edges * COLUMNS.length);
  /** Una columna de los datos y, a continuación, la de los túneles. */
  const put = (into: Uint32Array | Int16Array | Uint8Array, data: ArrayLike<number>, more: number[]): void => {
    into.set(data);
    into.set(more, data.length);
  };
  put(new Uint32Array(out, 0, edges), from, roads.map((it) => it.from));
  put(new Uint32Array(out, edges * 4, edges), to, roads.map((it) => it.to));
  put(new Uint32Array(out, edges * 8, edges + 1), start.subarray(0, E), [...roads.map((it) => it.start), points]);
  put(new Int16Array(out, edges * 12 + 4, points * 2), old, added);
  columns.forEach((column, k) => put(new Uint8Array(out, edges * 12 + 4 + points * 4 + k * edges, edges), column, roads.map((it) => it.columns[k])));
  return { buffer: out, info: { ...info, edges, points } };
}
