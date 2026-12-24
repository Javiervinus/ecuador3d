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

/** Metros de un punto a un rectángulo. */
function gap(x0: number, z0: number, x1: number, z1: number, x: number, z: number): number {
  const dx = Math.max(x0 - x, 0, x - x1);
  const dz = Math.max(z0 - z, 0, z - z1);
  return Math.sqrt(dx * dx + dz * dz);
}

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
    const here = gap(x0, z0, x1, z1, x, z);
    // Lo que está muy lejos lo está vaya donde vaya.
    if (stretch < 1 || here === 0 || here - stretch * (1 - weight) > reach * 2) return here;
    const dx = (x0 + x1) / 2 - x;
    const dz = (z0 + z1) / 2 - z;
    const back = Math.max(0, -(dx * this.vx + dz * this.vz) / (Math.sqrt(dx * dx + dz * dz) * this.speed));
    return this.along(x0, z0, x1, z1, x, z, stretch, weight) + back * stretch * behind;
  }

  /**
   * Lo menos que suman, en un punto del camino a no más de `stretch` m, lo que falta de ahí al rectángulo y `weight`
   * por metro recorrido. Esa cuenta baja y después sube, así que alcanza con mirar dónde puede dar la vuelta: al final,
   * al entrar en el rectángulo o donde el camino ya se acerca a una esquina menos de lo que cuesta.
   */
  private along(x0: number, z0: number, x1: number, z1: number, x: number, z: number, stretch: number, weight: number): number {
    let least = gap(x0, z0, x1, z1, x, z);
    if (stretch < 1 || least === 0) return least;
    const ux = this.vx / this.speed;
    const uz = this.vz / this.speed;
    const early = weight / Math.sqrt(1 - weight * weight);
    const look = (s: number): void => {
      if (s > 0 && s <= stretch) least = Math.min(least, gap(x0, z0, x1, z1, x + ux * s, z + uz * s) + weight * s);
    };
    const corner = (cx: number, cz: number): void => look((cx - x) * ux + (cz - z) * uz - Math.abs((cx - x) * uz - (cz - z) * ux) * early);
    look(stretch);
    corner(x0, z0);
    corner(x1, z0);
    corner(x0, z1);
    corner(x1, z1);
    look(Math.max(ux ? ((ux > 0 ? x0 : x1) - x) / ux : 0, uz ? ((uz > 0 ? z0 : z1) - z) / uz : 0));
    return least;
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
