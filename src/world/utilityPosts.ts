import type { GameConfig } from '../core/types';
import type { Solids } from '../vehicles/solids';
import type { CurbSide } from './curbSide';
import { POLE } from './lampPoles';
import { pointOn } from './graph';
import { POLE } from './lampPoles';
import type { FindDistrict } from './relief/districts';
import { rand } from './rings';
import type { LampData } from './streetLamps';
import type { TrafficNetwork } from './traffic';

type WiresConfig = GameConfig['overheadWires'];
/** `secondary`: cables de baja tensión, si no son los de siempre. */
export type WireDistrict = WiresConfig['districts']['default'] & { secondary?: number };

/** Metros desde el eje de una calle hasta salir de la calzada hacia (nx, nz). */
export function edgeFrom(curb: CurbSide, x: number, z: number, nx: number, nz: number, reach: number): number {
  let d = 1;
  while (d < reach && curb.road(x + nx * d, z + nz * d)) d += 0.5;
  return d;
}

/** Un poste de la línea: el de un farol o uno que se agrega. */
export interface Post {
  x: number;
  y: number;
  z: number;
  h: number;
  /** Hacia la calle (rad, desde +x hacia +z). */
  arm: number;
  /** Lleva la red eléctrica; si no, solo telefonía. */
  power: boolean;
  /** Es un farol de los datos: lo dibuja el alumbrado. */
  lamp: boolean;
}

export interface PostsWorld {
  district: FindDistrict;
  /** Dónde cabe un poste en la vereda. */
  curb: CurbSide;
  ground: (x: number, z: number) => number;
  /** Donde no hay postes con cables: los faroles quedan solos. */
  clear: (x: number, z: number) => boolean;
  /** La red de calles; null si no se pudo cargar. */
  streets: () => TrafficNetwork | null;
}

/**
 * Los postes que llevan cables: los faroles de los datos y, donde no alcanzan, otros cada `spacing` m por
 * regla. Los datos ponen faroles en una sola vereda y dejan sin ninguno las cuadras cortas; en los barrios
 * de casas toda calle tiene su línea, y muchas otra por enfrente. Es una estimación hecha con fotos.
 */
export class UtilityPosts {
  /** Faroles de cada celda, por si cambian de lugar antes de llegar a ella. */
  private readonly index = new Map<string, number[]>();
  /** Los de dos brazos de cada celda: van en el medio de un parterre. */
  private readonly medians = new Map<string, number[]>();
  private readonly cells = new Map<string, Post[]>();
  /** Celdas a medio llenar: quien las pida sigue donde quedaron. */
  private readonly filling = new Map<string, Generator<void>>();
  private readonly classes: Set<string>;
  private readonly edges: number[] = [];
  private readonly seen = new Set<number>();

  constructor(
    private readonly lamps: LampData,
    private readonly cfg: WiresConfig,
    private readonly world: PostsWorld,
  ) {
    this.classes = new Set(cfg.plant.classes);
    for (let k = 0; k < lamps.count; k++) {
      if (lamps.elevated[k] || lamps.pole[k] === POLE.hung || lamps.h[k] < cfg.minHeight) continue;
      const key = this.key(lamps.x[k], lamps.z[k]);
      for (const index of lamps.pole[k] === POLE.twin ? [this.index, this.medians] : [this.index]) {
        const list = index.get(key);
        if (list) list.push(k);
        else index.set(key, [k]);
      }
    }
  }

  private key(x: number, z: number): string {
    return `${Math.floor(x / this.cfg.cell)},${Math.floor(z / this.cfg.cell)}`;
  }

  about(x: number, z: number): WireDistrict {
    const { districts } = this.cfg;
    return districts[this.world.district(x, z, 1).id as keyof typeof districts] ?? districts.default;
  }

  /** Los postes de una celda. */
  of(i: number, j: number): readonly Post[] {
    return this.cells.get(`${i},${j}`) ?? [];
  }

  /** Los postes a menos de `radius` m, más o menos: los de las celdas que toca. */
  *around(x: number, z: number, radius: number): Generator<Post> {
    const { cell } = this.cfg;
    // Uno agregado puede quedar unos metros fuera de su celda.
    radius += 16;
    for (let j = Math.floor((z - radius) / cell); j <= Math.floor((z + radius) / cell); j++) {
      for (let i = Math.floor((x - radius) / cell); i <= Math.floor((x + radius) / cell); i++) yield* this.of(i, j);
    }
  }

  /** Los postes agregados cercanos, para chocar con ellos (los faroles los da el alumbrado). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const p of this.around(x, z, reach)) if (!p.lamp && Math.abs(p.x - x) < reach && Math.abs(p.z - z) < reach) out.round(p.x, p.z, this.cfg.post.radius[0], p.y, p.y + p.h);
  }

  /** Los faroles de la celda y los postes que le faltan, de a una cuadra por paso. Hay que llamarla con sus calles y edificios ya puestos. */
  *prepare(i: number, j: number): Generator<void> {
    const key = `${i},${j}`;
    const started = this.filling.get(key);
    if (started) for (let step = started.next(); !step.done; step = started.next()) yield;
    if (this.cells.has(key)) return;
    const { lamps } = this;
    const list: Post[] = [];
    for (const k of this.index.get(key) ?? []) {
      if (this.carries(k) && !this.world.clear(lamps.x[k], lamps.z[k])) list.push({ x: lamps.x[k], y: lamps.y[k], z: lamps.z[k], h: lamps.h[k], arm: lamps.arm[k], power: true, lamp: true });
    }
    this.cells.set(key, list);
    const net = this.world.streets();
    if (!net) return;
    const job = this.fill(net, i, j);
    this.filling.set(key, job);
    for (let step = job.next(); !step.done; step = job.next()) yield;
    this.filling.delete(key);
  }

  private *fill(net: TrafficNetwork, i: number, j: number): Generator<void> {
    const { cell, plant } = this.cfg;
    net.near((i + 0.5) * cell, (j + 0.5) * cell, cell * 0.71, this.edges, this.seen);
    for (const e of [...this.edges].sort((a, b) => a - b)) {
      if (net.flags[e] || !this.classes.has(net.info.classes[net.kind[e]]) || net.length[e] < plant.minLength) continue;
      const n = Math.max(1, Math.round((net.length[e] - 2 * plant.corner) / plant.spacing));
      // Todo lo que se decide por calle sale de su primer punto, sea cual sea la celda.
      const first = net.start[e];
      const about = this.about(net.x[first], net.z[first]);
      const street = this.street(net, e);
      if (rand(street.seed, 1) >= about.plant) continue;
      const main = this.lampSide(net, e, street.fold) || (rand(street.seed, 2) < 0.5 ? 1 : -1);
      const both = rand(street.seed, 3) < about.facing;
      for (let k = 0; k <= n; k++) {
        const s = plant.corner + ((net.length[e] - 2 * plant.corner) * k) / n;
        for (const side of both ? [main, -main] : [main]) this.put(net, e, s, side * street.fold, side === main, i, j);
      }
      yield;
    }
  }

  /** Lo que comparten las cuadras de una misma calle: su azar y en qué sentido se mira (±1). */
  private street(net: TrafficNetwork, e: number): { seed: number; fold: number } {
    const [a, b] = [net.start[e], net.start[e + 1] - 1];
    let angle = Math.atan2(net.z[b] - net.z[a], net.x[b] - net.x[a]);
    const fold = angle < 0 || angle >= Math.PI - 0.05 ? -1 : 1;
    if (fold < 0) angle = angle < 0 ? angle + Math.PI : angle - Math.PI;
    const turn = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12);
    const across = Math.round((net.z[a] * Math.cos(turn) - net.x[a] * Math.sin(turn)) / 24);
    return { seed: Math.round(turn * 40) * 7919 + across, fold };
  }

  /** ¿Es un farol que lleva cables? El de dos brazos no: por el medio de un parterre no pasan. */
  private carries(k: number): boolean {
    return this.lamps.pole[k] !== POLE.none && this.lamps.pole[k] !== POLE.twin;
  }

  /** De qué lado va su línea: el de sus faroles o, si a un lado tiene un parterre con los de dos brazos, el otro (0 = no tiene). */
  private lampSide(net: TrafficNetwork, e: number, fold: number): number {
    let sum = 0;
    let median = 0;
    const p = pointOn(net, e, net.length[e] / 2);
    const [nx, nz] = [-p.dz * fold, p.dx * fold];
    const half = net.length[e] / 2;
    for (const [i, j] of this.neighbours(p.x, p.z)) {
      for (const k of this.index.get(`${i},${j}`) ?? []) {
        const [dx, dz] = [this.lamps.x[k] - p.x, this.lamps.z[k] - p.z];
        const out = dx * nx + dz * nz;
        if (Math.abs(out) > 14 || Math.abs(dx * p.dx + dz * p.dz) > half) continue;
        // Su brazo mira a esta calle, no a la que cruza.
        const facing = -(Math.cos(this.lamps.arm[k]) * nx + Math.sin(this.lamps.arm[k]) * nz) * Math.sign(out);
        if (this.lamps.pole[k] === POLE.twin) median += Math.abs(facing) > 0.8 ? Math.sign(out) : 0;
        else if (facing > 0.8) sum += Math.sign(out);
      }
    }
    return Math.sign(-median || sum);
  }

  private neighbours(x: number, z: number): [number, number][] {
    const { cell } = this.cfg;
    const at = (v: number): number[] => [...new Set([Math.floor((v - 60) / cell), Math.floor((v + 60) / cell)])];
    return at(x).flatMap((i) => at(z).map((j): [number, number] => [i, j]));
  }

  /** Un poste a `s` m de la cuadra, junto al bordillo de ese lado, si es de esta celda, falta y cabe. */
  private put(net: TrafficNetwork, e: number, s: number, side: number, power: boolean, i: number, j: number): void {
    const { cell, plant } = this.cfg;
    const p = pointOn(net, e, s);
    if (Math.floor(p.x / cell) !== i || Math.floor(p.z / cell) !== j) return;
    for (const shift of plant.shifts) {
      const q = shift ? pointOn(net, e, Math.min(net.length[e], Math.max(0, s + shift))) : p;
      const [nx, nz] = [-q.dz * side, q.dx * side];
      const d = edgeFrom(this.world.curb, q.x, q.z, nx, nz, plant.reach);
      const [x, z] = [q.x + nx * d, q.z + nz * d];
      if (this.occupied(x, z, -nx, -nz)) return;
      const spot = this.world.curb.stand(x, z, plant.needs);
      // Junto al bordillo de esta calle, no al de la que cruza.
      if (!spot || Math.cos(spot.arm) * -nx + Math.sin(spot.arm) * -nz < 0.8 || this.world.clear(spot.x, spot.z)) continue;
      if (this.median(spot.x, spot.z, Math.cos(spot.arm), Math.sin(spot.arm))) return;
      const y = this.world.ground(spot.x, spot.z);
      this.cells.get(`${i},${j}`)!.push({ ...spot, y, h: plant.height, power, lamp: false });
      return;
    }
  }

  /** ¿Es un parterre con postes de dos brazos? (ax, az): hacia la calle. */
  private median(x: number, z: number, ax: number, az: number): boolean {
    const { lamps } = this;
    const [along, across] = this.cfg.plant.median;
    return this.neighbours(x, z).some(([i, j]) =>
      this.medians.get(`${i},${j}`)?.some((k) => {
        const [dx, dz] = [lamps.x[k] - x, lamps.z[k] - z];
        const behind = -(dx * ax + dz * az);
        return behind > -1 && behind < across && Math.abs(dz * ax - dx * az) < along;
      }));
  }

  /** ¿Ya hay un poste de esa vereda cerca? Cuenta los faroles de las celdas vecinas, aunque no estén listas. */
  private occupied(x: number, z: number, ax: number, az: number): boolean {
    const { apart, near } = this.cfg.plant;
    const close = (qx: number, qz: number, arm: number): boolean => {
      const d = Math.hypot(qx - x, qz - z);
      return d < near || (d < apart && Math.cos(arm) * ax + Math.sin(arm) * az > 0.7);
    };
    for (const q of this.around(x, z, apart)) if (close(q.x, q.z, q.arm)) return true;
    const { lamps } = this;
    return this.neighbours(x, z).some(([i, j]) =>
      !this.cells.has(`${i},${j}`) && this.index.get(`${i},${j}`)?.some((k) => this.carries(k) && close(lamps.x[k], lamps.z[k], lamps.arm[k])));
  }
}
