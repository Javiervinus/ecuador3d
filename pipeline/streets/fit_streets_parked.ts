import trafficConfig from '../../config/traffic.json';
import cfg from '../../config/streets-fit.json';
import type { WorldManifest } from '../../src/core/types';
import { EdgeGraph } from '../../src/world/graph';
import { type FitColumns, GONE, laneOffset, type StreetFit } from '../../src/world/streets/fit';
import { SegmentGrid } from '../../src/world/streets/segments';
import { isStop, possibleStops, type Stop, type StopNet } from '../../src/world/streets/stops';

/**
 * Dónde queda cada auto estacionado de los datos (parking.bin) con las calzadas ya ajustadas: entero en su
 * carril, sin pisar el de circulación ni la vereda, y lejos de por donde pasa el tráfico. El que no cabe en su
 * puesto busca otro en el mismo lado de la cuadra, sin tapar cruces, garajes, paraderos ni a otro auto; si no
 * hay, no va.
 */

type TrafficInfo = NonNullable<WorldManifest['traffic']>;

/** La red del tráfico: por tramo, carriles de ida y de vuelta, clase y marcas. */
export class LaneNet extends EdgeGraph implements StopNet {
  /** Carriles de ida y de vuelta de cada tramo. */
  readonly ways = [this.column(), this.column()];
  readonly speed = this.column();
  readonly kind = this.column();
  readonly flags = this.column();

  constructor(
    buffer: ArrayBuffer,
    readonly info: TrafficInfo,
  ) {
    super(buffer, info, 500);
  }

  lanes(e: number, back: number): number {
    return this.ways[back][e];
  }
}
/** Un auto de los datos: dónde está y su rumbo (rad). */
export interface Pose {
  x: number;
  z: number;
  turn: number;
}
export interface ParkedTally {
  moved: number;
  /** Encontraron puesto más allá. */
  slid: number;
  gone: number;
  /** De los que no van, los que tenían carril: por ahí pasa el tráfico, o el puesto era de otro. */
  traffic: number;
  taken: number;
  /** Estaban frente a un paradero, o sobre un paso cebra o la calle que cruza. */
  stop: number;
  crossing: number;
  /** Estaban en pleno campo, sin una casa cerca. */
  alone: number;
}

interface Spot {
  car: number;
  s: number;
  /** Del eje de la vía al medio del auto. */
  across: number;
}

type Settled = 'ok' | 'gone' | 'traffic' | 'taken' | 'stop' | 'crossing';

const STRIDE = 7;
const CELL = 6;
const keyOf = (x: number, z: number): number => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);

/** Tríos x, z, cuánto hay que apartarse (m), por celda de CELL m. */
export type LanePoints = Map<number, number[]>;
/** El medio de cada carril del tráfico, cada metro, y cuánto hay que apartarse de él (por donde van buses y camiones, más), en una grilla. */
export function lanePoints(fit: StreetFit, net: LaneNet): LanePoints {
  const points = new Map<number, number[]>();
  const edge = new Float32Array(6);
  const { body, wide } = cfg.parked;
  const heavy = new Set(trafficConfig.kinds.find((k) => k.name === 'bus')!.classes);
  for (let e = 0; e < net.edges; e++) {
    if (net.flags[e] & net.info.flags.bridge) continue;
    const lanes = net.lanes(e, 0) + net.lanes(e, 1);
    const clear = heavy.has(net.info.classes[net.kind[e]]) ? wide : body;
    let v = net.start[e];
    for (let s = 0; s <= net.length[e]; s++) {
      while (v + 2 < net.start[e + 1] && net.arc[v + 1] < s) v++;
      const l = net.arc[v + 1] - net.arc[v] || 1;
      const [dx, dz] = [(net.x[v + 1] - net.x[v]) / l, (net.z[v + 1] - net.z[v]) / l];
      let [lane, middle, width] = [net.info.laneWidth, 0, Infinity];
      if (fit.edge('drive', e, s / (net.length[e] || 1), edge)) [lane, middle, width] = [Math.min(lane, (edge[0] + edge[1]) / (lanes || 1)), (edge[1] - edge[0]) / 2, edge[0] + edge[1]];
      for (let n = 0; n < lanes; n++) {
        const off = laneOffset(lanes, n, lane, width) + middle;
        const [x, z] = [net.x[v] + dx * (s - net.arc[v]) - dz * off, net.z[v] + dz * (s - net.arc[v]) + dx * off];
        const key = keyOf(x, z);
        const list = points.get(key);
        if (list) list.push(x, z, clear);
        else points.set(key, [x, z, clear]);
      }
    }
  }
  return points;
}

/** ¿Tocaría un auto que va por el medio de su carril algo de radio `radius` parado en (x, z)? */
export function brushed(lanes: LanePoints, x: number, z: number, radius: number): boolean {
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const list = lanes.get(keyOf(x + i * CELL, z + j * CELL));
    for (let k = 0; list && k < list.length; k += 3) if (Math.hypot(list[k] - x, list[k + 1] - z) < cfg.parked.body + radius) return true;
  }
  return false;
}

/** Dónde para un bus: lo que hay a la derecha del paradero, a lo largo de un bus (`clear.stop`: m atrás y adelante). */
function stopZones(net: LaneNet): (x: number, z: number, turn: number) => boolean {
  const [behind, ahead] = cfg.parked.clear.stop;
  const { long } = cfg.parked;
  const area = 200;
  const cells = new Map<string, Stop[]>();
  const around = (x: number, z: number): Stop[] => [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => cells.get(`${Math.floor(x / area) + i},${Math.floor(z / area) + j}`) ?? []));
  const edges = Array.from({ length: net.edges }, (_, e) => e).filter((e) => !net.flags[e]);
  const all = possibleStops(net, edges);
  const fill = (stops: readonly Stop[]): void => {
    cells.clear();
    for (const a of stops) {
      const key = `${Math.floor(a.x / area)},${Math.floor(a.z / area)}`;
      const list = cells.get(key);
      if (list) list.push(a);
      else cells.set(key, [a]);
    }
  };
  fill(all);
  fill(all.filter((a) => isStop(a, around(a.x, a.z))));
  return (x, z, turn) =>
    around(x, z).some((a) => {
      const [dx, dz] = [x - a.x, z - a.z];
      const along = dx * a.dx + dz * a.dz;
      const right = dz * a.dx - dx * a.dz;
      return right > 0 && right < 14 && along > -behind - long && along < ahead + long && Math.abs(Math.cos(turn) * a.dx + Math.sin(turn) * a.dz) > 0.8;
    });
}

export function fitParked(columns: FitColumns, fit: StreetFit, cars: readonly Pose[], net: LaneNet, lanes: LanePoints, settled: (x: number, z: number) => boolean): ParkedTally {
  const { half, long, over, spare, slide, apart, clear, none } = cfg.parked;
  const { start, x, z, s, full, priority, markStart, markAt, markHalf } = columns;
  const atStop = stopZones(net);
  const section = new Float32Array(6);
  const tally: ParkedTally = { moved: 0, slid: 0, gone: 0, traffic: 0, taken: 0, stop: 0, crossing: 0, alone: 0 };

  /** ¿Cae donde nadie se estaciona, como las islas de un peaje (`none`)? */
  const barred = (px: number, pz: number): boolean => none.some(({ at: [cx, cz], radius }) => Math.hypot(px - cx, pz - cz) < radius);
  /** ¿Pasa algún carril tan cerca que un carro lo rozaría? */
  const inTheWay = (px: number, pz: number, turn: number): boolean => {
    const [c, w] = [Math.cos(turn), Math.sin(turn)];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = lanes.get(keyOf(px + i * CELL, pz + j * CELL));
      if (!list) continue;
      for (let k = 0; k < list.length; k += 3) {
        const [dx, dz] = [list[k] - px, list[k + 1] - pz];
        const ahead = Math.max(0, Math.abs(dx * c + dz * w) - long);
        const aside = Math.max(0, Math.abs(dz * c - dx * w) - half);
        if (ahead * ahead + aside * aside < list[k + 2] ** 2) return true;
      }
    }
    return false;
  };

  // Los que ya tienen puesto, para que ninguno quede encima de otro (en una esquina, el de la otra calle).
  const parked = new Map<number, [number, number, number, number][]>();
  const place = (px: number, pz: number, turn: number): boolean => {
    const [c, w] = [Math.cos(turn), Math.sin(turn)];
    const { half, long } = cfg.parked;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const [x2, z2, c2, w2] of parked.get(keyOf(px + i * CELL, pz + j * CELL)) ?? []) {
        const [dx, dz, along, aside] = [x2 - px, z2 - pz, Math.abs(c * c2 + w * w2), Math.abs(c * w2 - w * c2)];
        const [far, wide] = [long + long * along + half * aside, half + long * aside + half * along];
        if (Math.abs(dx * c + dz * w) < far && Math.abs(dz * c - dx * w) < wide && Math.abs(dx * c2 + dz * w2) < far && Math.abs(dz * c2 - dx * w2) < wide) return false;
      }
    }
    const list = parked.get(keyOf(px, pz));
    if (list) list.push([px, pz, c, w]);
    else parked.set(keyOf(px, pz), [[px, pz, c, w]]);
    return true;
  };

  // Los ejes de las vías con estacionamiento, y qué otra vía sale de cada uno de sus puntos.
  const segments: number[] = [];
  const nodes = new Map<string, number[]>();
  for (let w = 0; w < priority.length; w++) {
    for (let k = start[w]; k < start[w + 1]; k++) {
      const node = `${Math.round(x[k] / 10)},${Math.round(z[k] / 10)}`;
      const list = nodes.get(node);
      if (list) list.push(w);
      else nodes.set(node, [w]);
      if (k + 1 < start[w + 1] && (full[w * 6 + 2] || full[w * 6 + 3])) segments.push(x[k] / 100, z[k] / 100, x[k + 1] / 100, z[k + 1] / 100, w, s[k] / 100, s[k + 1] / 100);
    }
  }
  const axes = new SegmentGrid(Float64Array.from(segments), STRIDE, 24);

  /** El eje de una vía en `at`: el punto y hacia dónde va. */
  const axis = (w: number, at: number): [number, number, number, number] => {
    const cm = at * 100;
    let k = start[w];
    while (k + 2 < start[w + 1] && s[k + 1] < cm) k++;
    const [dx, dz] = [x[k + 1] - x[k], z[k + 1] - z[k]];
    const l = Math.hypot(dx, dz) || 1;
    const t = Math.min(1, Math.max(0, (cm - s[k]) / (s[k + 1] - s[k] || 1)));
    return [(x[k] + dx * t) / 100, (z[k] + dz * t) / 100, dx / l, dz / l];
  };
  /** Hacia el lado `side` (0 izquierda, 1 derecha) de un eje: x = este, z = sur. */
  const outward = (side: number, dx: number, dz: number): [number, number] => (side ? [-dz, dx] : [dz, -dx]);

  /** ¿Tapa un paso cebra o la calle que cruza, en su puesto de los datos? */
  const onCrossing = (w: number, at: number): boolean => {
    for (let m = markStart[w]; m < markStart[w + 1]; m++) if (Math.abs(at - markAt[m] / 100) < long + (markHalf[m] ? markHalf[m] / 100 + clear.over[0] : clear.over[1])) return true;
    return false;
  };
  /** Lo que un auto que se corre no puede tapar de una vía: desde qué `s` y hasta cuál, seguidos. */
  const shutOf = (w: number): number[] => {
    const out = [-Infinity, s[start[w]] / 100 + clear.end, s[start[w + 1] - 1] / 100 - clear.end, Infinity];
    for (let m = markStart[w]; m < markStart[w + 1]; m++) {
      const reach = markHalf[m] ? markHalf[m] / 100 + clear.corner : clear.crossing;
      out.push(markAt[m] / 100 - reach, markAt[m] / 100 + reach);
    }
    for (let k = start[w]; k < start[w + 1]; k++) {
      for (const other of nodes.get(`${Math.round(x[k] / 10)},${Math.round(z[k] / 10)}`)!) {
        if (other === w) continue;
        const wide = Math.max(full[other * 6] + full[other * 6 + 2], full[other * 6 + 1] + full[other * 6 + 3]) * cfg.quantum;
        const reach = priority[other] < 2 ? clear.crossing : priority[other] === 2 ? clear.garage : wide + clear.corner;
        out.push(s[k] / 100 - reach, s[k] / 100 + reach);
      }
    }
    return out;
  };

  /** Del eje al medio del auto en `at`: lo más cerca posible de `wish`, y pegado al bordillo; null si no cabe a todo su largo. */
  const fits = (w: number, side: number, at: number, wish: number): [number, number] | null => {
    const [ax, az, ux, uz] = axis(w, at);
    let [low, high] = [-Infinity, Infinity];
    let [cut, free] = [0, 0];
    for (const d of [-long, 0, long]) {
      fit.section(w, at + d, section);
      const [bx, bz, dx, dz] = axis(w, at + d);
      const [ox, oz] = outward(side, dx, dz);
      // En una curva las puntas del auto quedan más cerca o más lejos del eje.
      const bend = (ax + ux * d - bx) * ox + (az + uz * d - bz) * oz;
      low = Math.max(low, section[side] + half - bend);
      high = Math.min(high, section[side] + section[2 + side] - half - bend);
      if (!d) [cut, free] = [section[side] + section[2 + side], (full[w * 6 + side] + full[w * 6 + 2 + side]) * cfg.quantum];
    }
    if (low > high + over) return null;
    return [Math.min(high, Math.max(low + spare, wish + cut - free)), high];
  };

  // Cada auto en su vía y su lado.
  const sides = new Map<number, Spot[]>();
  cars.forEach((car, k) => {
    const alone = !settled(car.x, car.z);
    if (alone) tally.alone++;
    if (alone || barred(car.x, car.z)) {
      columns.parking.set([GONE, GONE], k * 2);
      tally.gone++;
      return;
    }
    let best = 1;
    let found = -1;
    const spot: Spot = { car: k, s: 0, across: 0 };
    axes.each(car.x - 14, car.z - 14, car.x + 14, car.z + 14, (o) => {
      const g = axes.data;
      const [ex, ez, rx, rz] = [g[o + 2] - g[o], g[o + 3] - g[o + 1], car.x - g[o], car.z - g[o + 1]];
      const l = Math.hypot(ex, ez) || 1;
      const u = (rx * ex + rz * ez) / (l * l);
      if (u < -0.02 || u > 1.02) return;
      const across = (ex * rz - ez * rx) / l;
      const [w, side] = [g[o + 4], across < 0 ? 0 : 1];
      const park = full[w * 6 + 2 + side] * cfg.quantum;
      const off = Math.abs(Math.abs(across) - full[w * 6 + side] * cfg.quantum - park / 2);
      if (!park || off >= best) return;
      [best, found] = [off, w * 2 + side];
      [spot.s, spot.across] = [g[o + 5] + u * (g[o + 6] - g[o + 5]), Math.abs(across)];
    });
    if (found >= 0) {
      const list = sides.get(found);
      if (list) list.push(spot);
      else sides.set(found, [spot]);
    } else if (inTheWay(car.x, car.z, car.turn) || !place(car.x, car.z, car.turn)) {
      columns.parking.set([GONE, GONE], k * 2);
      tally.gone++;
    }
  });

  const put = (k: number, dx: number, dz: number): void => {
    if (Math.hypot(dx, dz) < 0.03) return;
    columns.parking.set([Math.round(dx / cfg.nudge), Math.round(dz / cfg.nudge)], k * 2);
    tally.moved++;
  };
  for (const [key, list] of sides) {
    const [w, side] = [key >> 1, key & 1];
    const taken: number[] = [];
    /** Lo pone en `at`, si ahí cabe y no estorba; si no, dice por qué. */
    const settle = (spot: Spot, at: number): Settled => {
      const across = fits(w, side, at, spot.across);
      if (across === null) return 'gone';
      const car = cars[spot.car];
      const [ax, az, dx, dz] = axis(w, at);
      const [ox, oz] = outward(side, dx, dz);
      // Pegado al bordillo si hace falta: los carriles del tráfico vienen redondeados y pueden quedar más cerca.
      const off = across.find((d) => !inTheWay(ax + ox * d, az + oz * d, car.turn)) ?? across[1];
      const [px, pz] = [ax + ox * off, az + oz * off];
      if (Math.max(Math.abs(px - car.x), Math.abs(pz - car.z)) > 126 * cfg.nudge) return 'gone';
      if (barred(px, pz)) return 'gone';
      if (onCrossing(w, at)) return 'crossing';
      if (atStop(px, pz, car.turn)) return 'stop';
      if (inTheWay(px, pz, car.turn)) return 'traffic';
      if (!place(px, pz, car.turn)) return 'taken';
      taken.push(at);
      put(spot.car, px - car.x, pz - car.z);
      return 'ok';
    };
    // Primero los que ya están bien; los demás, en lo que quede.
    const left = list.map((spot) => ({ spot, why: settle(spot, spot.s) })).filter((l) => l.why !== 'ok');
    const shut = left.length ? shutOf(w) : [];
    for (const { spot, why } of left) {
      let done = false;
      for (let n = 1; !done && n <= slide * 4; n++) {
        const at = spot.s + (n % 2 ? 0.25 : -0.25) * (n + (n % 2));
        if (taken.some((t) => Math.abs(t - at) < apart)) continue;
        let blocked = false;
        for (let m = 0; !blocked && m < shut.length; m += 2) blocked = at + long > shut[m] && at - long < shut[m + 1];
        done = !blocked && settle(spot, at) === 'ok';
      }
      if (done) {
        tally.slid++;
        continue;
      }
      columns.parking.set([GONE, GONE], spot.car * 2);
      tally.gone++;
      if (why !== 'gone' && why !== 'ok') tally[why]++;
    }
  }
  return tally;
}
