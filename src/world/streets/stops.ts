import config from '../../../config/character.json';
import { type EdgeGraph, pointOn } from '../graph';
import { rand } from '../rings';

/** La red del tráfico, lo que hace falta para saber dónde para un bus: clase de cada tramo y si va o viene por él. */
export interface StopNet extends EdgeGraph {
  readonly info: { classes: readonly string[] };
  readonly kind: Uint8Array;
  lanes(e: number, back: number): number;
}

/** Un paradero: tramo, sentido, a cuántos metros de donde arranca, dónde está en el eje y hacia dónde se avanza. */
export interface Stop {
  e: number;
  back: number;
  s: number;
  x: number;
  z: number;
  dx: number;
  dz: number;
  rank: number;
}

const SALT = 11;

/** Los paraderos posibles en unos tramos: antes de un cruce, a la derecha de la marcha. */
export function possibleStops(net: StopNet, edges: Iterable<number>): Stop[] {
  const cfg = config.stops;
  const wanted = new Set(cfg.classes);
  const all: Stop[] = [];
  for (const e of edges) {
    if (!wanted.has(net.info.classes[net.kind[e]]) || net.length[e] < cfg.minLength) continue;
    for (const back of [0, 1]) {
      if (!net.lanes(e, back)) continue;
      const s = net.length[e] - cfg.before;
      const p = pointOn(net, e, back ? net.length[e] - s : s);
      all.push({ e, back, s, x: p.x, z: p.z, dx: back ? -p.dx : p.dx, dz: back ? -p.dz : p.dz, rank: rand(e * 2 + back, SALT) });
    }
  }
  return all;
}

/** ¿Queda este? De los que compiten en la misma avenida, uno: el mismo desde cualquier celda, y nunca dos muy juntos. */
export function isStop(a: Stop, all: readonly Stop[]): boolean {
  const cfg = config.stops;
  return a.rank <= cfg.share && !all.some((b) => b !== a && b.rank < a.rank && a.dx * b.dx + a.dz * b.dz > 0.7 && Math.hypot(a.x - b.x, a.z - b.z) < cfg.apart);
}
