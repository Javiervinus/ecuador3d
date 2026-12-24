import type { GameConfig } from './types';

type StreamConfig = Pick<GameConfig['streaming'], 'ahead' | 'approach'>;

/** Cuadrícula de tramos del mundo (manifest → chunks). */
export interface Tiles {
  size: number;
  nx: number;
  nz: number;
  xmin: number;
  zmin: number;
}

/** Pasos para buscar el punto del camino que más acerca algo: con 12 el error es de un par de metros. */
const STEPS = 12;

/**
 * Hacia dónde va el jugador y a qué velocidad, para pedir primero lo que va a hacer falta y no lo que ya pasó.
 *
 * Todo lo que se carga por partes se pide, se ordena y se suelta con `metres`: quieto, es la distancia de siempre; en
 * movimiento, un tramo del camino cuenta como más cerca de lo que está, porque se llega a él, el de al lado sigue
 * donde estaba y el de atrás, más lejos. Así el mismo radio alcanza más por delante y menos por detrás, sin ocupar
 * más, y la fila se ordena sola.
 */
export class Course {
  /** m/s. */
  speed = 0;
  private vx = 0;
  private vz = 0;

  private readonly cfg: StreamConfig['ahead'];

  constructor(private readonly stream: StreamConfig) {
    this.cfg = stream.ahead;
  }

  /** Cada cuadro, con la velocidad de ahora. Un giro se sigue enseguida; una frenada, de a poco: suele ser un momento. */
  advance(dt: number, vx: number, vz: number): void {
    const { turnSeconds, stopSeconds } = this.cfg;
    const braking = vx * this.vx + vz * this.vz >= 0 && Math.hypot(vx, vz) < this.speed;
    const k = 1 - Math.exp(-dt / (braking ? stopSeconds : turnSeconds));
    this.vx += (vx - this.vx) * k;
    this.vz += (vz - this.vz) * k;
    this.speed = Math.hypot(this.vx, this.vz);
  }

  /** Tras un viaje no hay camino: se empieza de nuevo. */
  stop(): void {
    this.vx = this.vz = this.speed = 0;
  }

  /** Lo que se alcanza a recorrer en el tiempo que se mira por delante, sin pasar de `reach` m. */
  private stretch(reach: number): number {
    return Math.min(this.speed * this.cfg.seconds, reach * this.cfg.reach);
  }

  /** Hasta dónde puede hacer falta mirar para algo que se carga a `reach` m. */
  span(reach: number): number {
    return reach + this.stretch(reach) * (1 - this.cfg.weight);
  }

  /**
   * Metros que cuentan de (x, z) a un rectángulo, para algo que se carga a `reach` m. Por delante, un metro del camino
   * vale `weight`; lo que quedó atrás cuenta como más lejos, para que deje su lugar a lo que viene.
   */
  metres(x0: number, z0: number, x1: number, z1: number, x: number, z: number, reach: number): number {
    const { weight, behind } = this.cfg;
    const stretch = this.stretch(reach);
    const least = this.along(x0, z0, x1, z1, x, z, stretch, weight);
    if (stretch < 1 || least === 0) return least;
    const [dx, dz] = [(x0 + x1) / 2 - x, (z0 + z1) / 2 - z];
    return least + Math.max(0, -(dx * this.vx + dz * this.vz) / (Math.hypot(dx, dz) * this.speed)) * stretch * behind;
  }

  /** Lo menos que suman, en un punto del camino a no más de `stretch` m, lo que falta de ahí al rectángulo y `weight` por metro recorrido. */
  private along(x0: number, z0: number, x1: number, z1: number, x: number, z: number, stretch: number, weight: number): number {
    const away = (px: number, pz: number): number => Math.hypot(Math.max(x0 - px, 0, px - x1), Math.max(z0 - pz, 0, pz - z1));
    const here = away(x, z);
    if (stretch < 1 || here === 0) return here;
    const [ux, uz] = [this.vx / this.speed, this.vz / this.speed];
    const at = (s: number): number => away(x + ux * s, z + uz * s) + weight * s;
    // La cuenta baja y después sube: se va cerrando sobre el punto más bajo.
    let [from, to] = [0, stretch];
    for (let n = 0; n < STEPS; n++) {
      const third = (to - from) / 3;
      if (at(from + third) <= at(to - third)) to -= third;
      else from += third;
    }
    return Math.min(here, at((from + to) / 2));
  }

  /** Lo mismo para el tramo (i, j) de la cuadrícula. */
  toTile({ size, xmin, zmin }: Tiles, i: number, j: number, x: number, z: number, reach: number): number {
    return this.metres(xmin + i * size, zmin + j * size, xmin + (i + 1) * size, zmin + (j + 1) * size, x, z, reach);
  }

  /** A cuántos metros del tramo (i, j) se va a pasar, si se sigue así unos `seconds` (sin salir de `reach` m). */
  closest({ size, xmin, zmin }: Tiles, i: number, j: number, x: number, z: number, reach: number, seconds: number): number {
    return this.along(xmin + i * size, zmin + j * size, xmin + (i + 1) * size, zmin + (j + 1) * size, x, z, Math.min(this.speed * seconds, reach), 0);
  }

  /** `toTile` para algo redondo. */
  toCircle(cx: number, cz: number, radius: number, x: number, z: number, reach: number): number {
    return Math.max(0, this.metres(cx, cz, cx, cz, x, z, reach + radius) - radius);
  }

  /** En cuántos segundos hace falta lo que queda a tantos `metres` (los que da esta clase). Despacio se cuenta como si se fuera a `approach`. */
  seconds(metres: number): number {
    return metres / Math.max(this.stream.approach, this.speed * this.cfg.weight);
  }
}
