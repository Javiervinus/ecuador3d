import cfg from '../../config/meter.json';
import type { Action, Controls } from '../core/controls';
import { Tally, type Stretch } from './counts';

/** Lo que la prueba mueve: al jugador a pie y su cámara. */
export interface Walker {
  readonly position: { readonly x: number; readonly z: number };
  controls: Controls;
  /** Hacia dónde mira la cámara (rad). */
  look: (yaw: number) => void;
  /** Lo que avanza por segundo (m). */
  speed: (pace: 'walk' | 'run') => number;
  /** Lo deja de pie en (x, z), a su velocidad normal y con el lugar ya cargado. Dice si llegó. */
  arrive: (x: number, z: number) => Promise<boolean>;
}

interface Leg {
  name: string;
  pace: 'walk' | 'run' | null;
  turn: boolean;
  back?: boolean;
  /** Este tramo se compara con la meta (`goal`). */
  goal?: boolean;
}

export interface LegResult extends Stretch {
  name: string;
  /** Lo que tomó el procesador por cuadro (ms): en promedio, y en los que llegaron tarde a la pantalla (`null`: ninguno). */
  cpu: number;
  lateCpu: number | null;
  /** `null`: no se compara con la meta. */
  passes: boolean | null;
}

export interface RouteResult {
  legs: LegResult[];
  /** Tramos en los que avanzó menos de lo que debía: algo lo detuvo. */
  stuck: string[];
}

const { route } = cfg;
const LEGS: Leg[] = route.legs as Leg[];
const MOVES: Action[] = ['forward', 'back', 'left', 'right', 'run'];

/** El recorrido por metros andados desde su comienzo. */
class Path {
  private readonly along = [0];

  constructor(private readonly points: number[][]) {
    for (let i = 1; i < points.length; i++) this.along.push(this.along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }

  at(metres: number): [x: number, z: number] {
    const { points, along } = this;
    let i = 1;
    while (i < points.length - 1 && along[i] < metres) i++;
    const t = Math.min(1, Math.max(0, (metres - along[i - 1]) / (along[i] - along[i - 1])));
    return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
  }

  /** Por dónde va quien está en (x, z). */
  nearest(x: number, z: number): number {
    const { points, along } = this;
    let best = 0;
    let least = Infinity;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [dx, dz] = [points[i][0] - ax, points[i][1] - az];
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const away = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (away < least) [least, best] = [away, along[i - 1] + (along[i] - along[i - 1]) * t];
    }
    return best;
  }
}

/**
 * La prueba que camina sola (`?medir=ruta`): por la misma calle, los mismos tramos y los mismos giros cada vez, para
 * saber qué frena al teléfono y comparar dos versiones. Aprieta las teclas del juego, como el joystick, y gira la cámara.
 * Los tramos salen de config/meter.json → route: quieto, girando, caminando, corriendo; la vuelta pasa por lo que ya
 * se cargó, y el último repite el segundo con el teléfono caliente.
 */
export class RouteTest {
  private readonly path = new Path(route.points);
  /** -1: recién llegó, y todavía no cuenta. */
  private leg = -1;
  private inLeg = 0;
  private time = 0;
  /** Dónde empezó el tramo y cuánto tenía que avanzar (m). */
  private from = 0;
  private expected = 0;
  private tally = new Tally();
  private cpu = 0;
  private late = { cpu: 0, frames: 0 };
  /** Lo que duró un cuadro es lo que tardó en venir el siguiente: su trabajo es el del anterior. */
  private worked = 0;
  private readonly result: RouteResult = { legs: [], stuck: [] };

  constructor(private readonly walker: Walker) {
    this.steer(0);
  }

  static start(walker: Walker): Promise<boolean> {
    const [x, z] = route.points[0];
    return walker.arrive(x, z);
  }

  get doing(): string {
    return LEGS[this.leg]?.name ?? 'Preparando';
  }

  /** Segundos que faltan. */
  get left(): number {
    const { settleSeconds, legSeconds } = route;
    return this.leg < 0 ? settleSeconds - this.inLeg + LEGS.length * legSeconds : (LEGS.length - this.leg) * legSeconds - this.inLeg;
  }

  /** Cada cuadro. Devuelve los números cuando terminó. */
  frame(ms: number, cpu: number): RouteResult | null {
    const { settleSeconds, legSeconds, skipSeconds, lateMs } = route;
    this.time += ms / 1000;
    this.inLeg += ms / 1000;
    if (this.leg >= 0 && this.inLeg > skipSeconds) {
      this.tally.add(ms, this.inLeg);
      this.cpu += this.worked;
      if (ms > lateMs) {
        this.late.cpu += this.worked;
        this.late.frames++;
      }
    }
    this.worked = cpu;
    if (this.inLeg >= (this.leg < 0 ? settleSeconds : legSeconds)) {
      if (this.leg >= 0) this.finish();
      this.leg++;
      this.inLeg = this.cpu = 0;
      this.late = { cpu: 0, frames: 0 };
      this.tally = new Tally();
      this.from = this.where;
      if (this.leg === LEGS.length) {
        this.release();
        return this.result;
      }
    }
    this.steer(ms / 1000);
    return null;
  }

  /** Suelta las teclas: se terminó o alguien la paró. */
  release(): void {
    for (const action of MOVES) this.press(action, 0);
  }

  private get where(): number {
    return this.path.nearest(this.walker.position.x, this.walker.position.z);
  }

  private press(action: Action, amount: number): void {
    const { controls } = this.walker;
    const code = controls.code(action);
    if (code) controls.input.setVirtual(code, amount);
  }

  private steer(dt: number): void {
    const { walker, path } = this;
    const { ahead, swing } = route;
    const leg: Leg | undefined = LEGS[this.leg];
    const where = this.where;
    const way = leg?.back ? -1 : 1;
    const [x, z] = path.at(where + way * ahead.look);
    const { position } = walker;
    const heading = Math.atan2(-(x - position.x), -(z - position.z));
    const yaw = heading + (leg?.turn ? ((swing.degrees * Math.PI) / 180) * Math.sin((this.time / swing.seconds) * 2 * Math.PI) : 0);
    walker.look(yaw);
    if (!leg?.pace) return this.release();
    // El rumbo no cambia al girar la cámara: lo que empuja hacia adelante y de lado sale de la diferencia entre los dos.
    const [toX, toZ] = path.at(where + way * ahead.step);
    const turn = yaw - Math.atan2(-(toX - position.x), -(toZ - position.z));
    const [forward, right] = [Math.cos(turn), Math.sin(turn)];
    this.press('forward', Math.max(0, forward));
    this.press('back', Math.max(0, -forward));
    this.press('right', Math.max(0, right));
    this.press('left', Math.max(0, -right));
    this.press('run', leg.pace === 'run' ? 1 : 0);
    this.expected += walker.speed(leg.pace) * dt;
  }

  private finish(): void {
    const { name, pace, goal } = LEGS[this.leg];
    const stretch = this.tally.stretch(cfg.slowShare);
    const { fps, low, longest } = route.goal;
    this.result.legs.push({
      ...stretch,
      name,
      cpu: this.tally.frames ? this.cpu / this.tally.frames : 0,
      lateCpu: this.late.frames ? this.late.cpu / this.late.frames : null,
      passes: goal ? stretch.fps >= fps && stretch.low >= low && stretch.longest <= longest : null,
    });
    if (pace && Math.abs(this.where - this.from) < this.expected * route.stuckShare) this.result.stuck.push(name);
    this.expected = 0;
  }
}
