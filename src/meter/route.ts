import cfg from '../../config/meter.json';
import type { Action, Controls } from '../core/controls';
import type { Stretch } from '../core/meterReport';
import { Tally } from './counts';
import type { Glance } from './glance';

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
  /** La cámara va de lado a lado. */
  turn: boolean;
  /** Hasta volver al comienzo. */
  back?: boolean;
  /** Este tramo se compara con la meta (`goal`). */
  goal?: boolean;
}

/** Con qué se dibuja: la nitidez, y qué paso cede la calidad. */
export interface Sharpness {
  pixelRatio: number;
  yielding: number;
}

export interface LegResult extends Stretch {
  name: string;
  /** Por cuadro (ms): lo que tomó el procesador, y lo que tardó la tarjeta en terminar después (`null`: no se sabe). */
  cpu: number;
  card: number | null;
  /** Con qué nitidez se dibujaba al final del tramo, y el paso más hondo que cedió la calidad. */
  pixelRatio: number;
  yielded: number;
  /** Con qué empezó y con qué terminó, y cuántas veces cambió en el camino. */
  quality: { from: Sharpness; to: Sharpness; changes: number };
  /** `null`: no se compara con la meta. */
  passes: boolean | null;
}

/** Lo que coincidió con los cuadros que llegaron tarde a la pantalla, y con todos: si pasa igual en los dos, no es la causa. */
export interface Coincidence {
  name: string;
  late: number;
  all: number;
  unit: '%' | 'ms' | 'KB' | '';
  /** Es de cargar algo que no estaba. */
  loads?: boolean;
}

export interface RouteResult {
  legs: LegResult[];
  /** Tramos en los que avanzó menos de lo que debía: algo lo detuvo. */
  stuck: string[];
  /** En los tramos en movimiento. */
  moving: { frames: number; late: number; coincidences: Coincidence[] };
}

const { route } = cfg;
const LEGS: Leg[] = route.legs as Leg[];
const MOVES: Action[] = ['forward', 'back', 'left', 'right', 'run'];
/** Lo que se busca en cada cuadro. */
const CAUSES: [name: string, happened: (g: Glance) => boolean, loads: boolean][] = [
  ['Sombra lejana rehecha', (g) => g.farShadow, false],
  ['Piezas nuevas', (g) => g.pieces > 0, true],
  ['Programas nuevos', (g) => g.programs > 0, true],
  [`Subidas de más de ${route.bigUploadKB} KB`, (g) => g.uploadedKB > route.bigUploadKB, true],
];
const SUMS: [name: string, unit: Coincidence['unit'], value: (g: Glance) => number][] = [
  ['Procesador', 'ms', (g) => g.cpu],
  ['Datos subidos', 'KB', (g) => g.uploadedKB],
  ['Dibujos', '', (g) => g.draws],
];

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
    // Antes del comienzo y después del final sigue derecho: siempre hay hacia dónde mirar.
    const t = (metres - along[i - 1]) / (along[i] - along[i - 1]);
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

/** Una suma aparte para los cuadros que llegaron tarde. */
class Sum {
  frames = 0;
  readonly causes = CAUSES.map(() => 0);
  readonly sums = SUMS.map(() => 0);

  add(before: Glance, last: Glance): void {
    this.frames++;
    // La tarjeta va uno o dos cuadros detrás del procesador: cuenta lo que pasó en los dos últimos.
    CAUSES.forEach(([, happened], i) => (this.causes[i] += happened(before) || happened(last) ? 1 : 0));
    SUMS.forEach(([, , value], i) => (this.sums[i] += value(last)));
  }
}

/**
 * La prueba que camina sola (`?medir=ruta`): por la misma calle, los mismos tramos y los mismos giros cada vez, para
 * saber qué frena al teléfono y comparar dos versiones. Aprieta las teclas del juego, como el joystick, y gira la cámara.
 *
 * Los tramos salen de config/meter.json → route. Quieto en el punto más lejano dice si lo lento es ese lugar o moverse;
 * la vuelta pasa por lo que ya se cargó, y los últimos repiten los primeros con el teléfono caliente.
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
  private card: number[] = [];
  private yielded = 0;
  private quality: LegResult['quality'] | null = null;
  /** Los dos cuadros anteriores: lo que duró uno es lo que tardó en venir el siguiente. */
  private last: Glance | null = null;
  private beforeLast: Glance | null = null;
  private readonly all = new Sum();
  private readonly late = new Sum();
  private readonly result: RouteResult = { legs: [], stuck: [], moving: { frames: 0, late: 0, coincidences: [] } };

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

  /** Segundos que faltan, más o menos: volver depende de cuánto se alejó. */
  get left(): number {
    const { walker } = this;
    const out = LEGS.reduce((sum, { pace, back }) => sum + (pace && !back ? walker.speed(pace) * route.legSeconds : 0), 0);
    const lasts = ({ pace, back }: Leg): number => (pace && back ? out / walker.speed(pace) : route.legSeconds);
    const rest = LEGS.slice(Math.max(0, this.leg)).reduce((sum, leg) => sum + lasts(leg), 0);
    return Math.max(0, rest + (this.leg < 0 ? route.settleSeconds : 0) - this.inLeg);
  }

  /** Lo que tardó la tarjeta en terminar un cuadro (ms). */
  finished(ms: number): void {
    if (this.leg >= 0 && this.inLeg > route.skipSeconds) this.card.push(ms);
  }

  /** Cada cuadro. Devuelve los números cuando terminó. */
  frame(ms: number, glance: Glance): RouteResult | null {
    const leg: Leg | undefined = LEGS[this.leg];
    this.time += ms / 1000;
    this.inLeg += ms / 1000;
    const { last, beforeLast } = this;
    if (leg) this.follow(glance);
    if (leg && last && beforeLast && this.inLeg > route.skipSeconds) {
      this.tally.add(ms, this.inLeg);
      this.cpu += last.cpu;
      this.yielded = Math.max(this.yielded, glance.yielding);
      if (leg.pace) {
        this.all.add(beforeLast, last);
        if (ms > route.lateMs) this.late.add(beforeLast, last);
      }
    }
    [this.beforeLast, this.last] = [last, glance];
    if (this.over(leg)) {
      if (leg) this.finish(leg, glance);
      this.leg++;
      if (this.leg === LEGS.length) {
        this.release();
        this.compare();
        return this.result;
      }
      this.inLeg = this.expected = this.cpu = this.yielded = 0;
      this.card = [];
      this.quality = null;
      this.tally = new Tally();
      this.from = this.where;
    }
    this.steer(ms / 1000);
    return null;
  }

  /** Con qué calidad se dibuja este cuadro del tramo. */
  private follow({ pixelRatio, yielding }: Glance): void {
    const now = { pixelRatio, yielding };
    const quality = (this.quality ??= { from: now, to: now, changes: 0 });
    if (quality.to.pixelRatio !== pixelRatio || quality.to.yielding !== yielding) quality.changes++;
    quality.to = now;
  }

  /** Suelta las teclas: se terminó o alguien la paró. */
  release(): void {
    for (const action of MOVES) this.press(action, 0);
  }

  private over(leg: Leg | undefined): boolean {
    if (!leg) return this.inLeg >= route.settleSeconds;
    // De vuelta, hasta el comienzo; o hasta que ya tendría que haber llegado hace rato.
    if (leg.back) return this.where <= route.ahead.step || this.expected * route.stuckShare > this.from;
    return this.inLeg >= route.legSeconds;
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
    const { walker, path, where } = this;
    const { ahead, swing } = route;
    const leg: Leg | undefined = LEGS[this.leg];
    const way = leg?.back ? -1 : 1;
    const { position } = walker;
    const towards = (metres: number): number => {
      const [x, z] = path.at(where + way * metres);
      return Math.atan2(-(x - position.x), -(z - position.z));
    };
    const yaw = towards(ahead.look) + (leg?.turn ? ((swing.degrees * Math.PI) / 180) * Math.sin((this.time / swing.seconds) * 2 * Math.PI) : 0);
    walker.look(yaw);
    if (!leg?.pace) return this.release();
    // El rumbo no cambia al girar la cámara: lo que empuja hacia adelante y de lado sale de la diferencia entre los dos.
    const turn = yaw - towards(ahead.step);
    const [forward, right] = [Math.cos(turn), Math.sin(turn)];
    this.press('forward', Math.max(0, forward));
    this.press('back', Math.max(0, -forward));
    this.press('right', Math.max(0, right));
    this.press('left', Math.max(0, -right));
    this.press('run', leg.pace === 'run' ? 1 : 0);
    this.expected += walker.speed(leg.pace) * dt;
  }

  private finish({ name, pace, goal }: Leg, { pixelRatio, yielding }: Glance): void {
    const { tally, card, result, expected } = this;
    const stretch = tally.stretch(cfg.slowShare);
    const { fps, low, longest } = route.goal;
    result.legs.push({
      ...stretch,
      name,
      cpu: tally.frames ? this.cpu / tally.frames : 0,
      card: card.length ? card.sort((a, b) => a - b)[card.length >> 1] : null,
      pixelRatio,
      yielded: this.yielded,
      quality: this.quality ?? { from: { pixelRatio, yielding }, to: { pixelRatio, yielding }, changes: 0 },
      passes: goal ? stretch.fps >= fps && stretch.low >= low && stretch.longest <= longest : null,
    });
    if (pace && Math.abs(this.where - this.from) < expected * route.stuckShare) result.stuck.push(name);
  }

  private compare(): void {
    const { all, late } = this;
    const share = (part: number, whole: Sum): number => (whole.frames ? part / whole.frames : 0);
    this.result.moving = {
      frames: all.frames,
      late: late.frames,
      coincidences: [
        ...CAUSES.map(([name, , loads], i) => ({ name, loads, unit: '%' as const, late: share(late.causes[i], late) * 100, all: share(all.causes[i], all) * 100 })),
        ...SUMS.map(([name, unit], i) => ({ name, unit, late: share(late.sums[i], late), all: share(all.sums[i], all) })),
      ],
    };
  }
}
