import { giveWay } from './pace';
import type { GameConfig } from './types';

/** Un trabajo por pasos: entre un `yield` y el siguiente, pocos milisegundos. Con `yield` de una promesa sigue cuando se cumple. */
export type Steps<T = void> = Generator<Promise<unknown> | void, T>;

/** Lo que toma un turno: siempre, y por cada MB que pasa a la tarjeta gráfica (ms). */
interface Cost {
  each: number;
  perMegabyte: number;
}

const MEGABYTE = 2 ** 20;
/** Desde cuántos MB el tiempo de un turno es el de subirlos. */
const BIG = 0.1;
/** Lo aprendido sube rápido y baja lento: pasarse alarga un cuadro, quedarse corto solo deja un hueco. */
const learnt = (known: number, seen: number): number => known + (seen - known) * (seen > known ? 0.5 : 0.1);

interface Job {
  asked: number;
  /** Lo que pasa a la tarjeta gráfica en cada turno. */
  bytes: number;
  /** Da un paso: `done` si era el último, `more` si le faltan, `away` si sigue afuera, o lo que hay que esperar. */
  go(): 'done' | 'more' | 'away' | Promise<unknown>;
}

/**
 * El único tiempo que hay en un cuadro para lo que no es dibujarlo: armar mallas, subirlas, escribir shaders, las
 * baldosas del mapa. Todo pide turno aquí, así que nunca se juntan dos en el mismo cuadro sin que alguien los sume.
 *
 * Cada cosa que se carga abre su fila y dice en cuántos segundos hace falta. Va primero la que antes haga falta, sea
 * de quien sea, y lo que espera se va poniendo urgente solo:
 *
 *     const line = budget.line('buildings', secondsToReach, 3); // hará falta en…; un paso toma unos 3 ms
 *     await line.run(() => this.install(chunk));       // de una vez
 *     await line.steps(this.build(chunk));             // por pasos (un generador)
 *     await line.next(); this.half(); await line.next(); // en una función async, antes de cada parte
 *     line.due = 0;                                    // ya se ve: cambia lo que falta de su fila
 *
 * Un turno no se corta: que ninguno pase de unos 4 ms. El costo es solo para empezar: después cuenta lo que tomó de
 * verdad en ese aparato, sumado por nombre. Si ya no hace falta, el propio trabajo lo mira al tocarle y no hace nada.
 *
 * Con la pantalla de carga encima (`covered`) no hay más tope que el de seguir moviendo la barra, y antes del primer
 * cuadro todo se hace en el momento. En un viaje (`during`) el jugador espera quieto: cada cuadro da lo de `trip`.
 */
export class FrameBudget {
  /** Tapado por la pantalla de carga. */
  covered = true;
  /** Cuántos viajes esperan por su destino: hay más tiempo por cuadro, que nadie se mueve hasta llegar. */
  private trips = 0;
  /** Lo que ha gastado cada uno desde que se abrió el juego (ms). */
  readonly spent = new Map<string, number>();
  /** Lo que toma un turno de cada uno en este aparato. */
  private readonly costs = new Map<string, Cost>();
  private readonly waiting = new Set<Line>();
  private started = false;
  private going = false;
  /** Lo que hay en este cuadro, y lo que ya se usó. */
  private room = 0;
  private used = 0;
  private sent = 0;
  private turns = 0;
  /** Cuadros repartidos, y lo que trabajaron en lo suyo: un turno que sigue afuera puede tener uno en medio. */
  private frames = 0;
  private worked = 0;
  /** Lo que dura un cuadro ahora, sin contar los que se alargan. */
  private usual: number;
  private rested = 0;

  constructor(
    private readonly cfg: GameConfig['frameBudget'],
    private readonly frameMs: number,
  ) {
    this.usual = frameMs;
  }

  /** Una fila para algo que hará falta en `due` segundos (0: ya se ve; Infinity: cuando no quede nada más). Un turno suyo toma unos `ms`. */
  line(who: string, due: number, ms = 1): Line {
    if (!this.costs.has(who)) this.costs.set(who, { each: ms, perMegabyte: this.cfg.msPerMegabyte });
    return new Line(this, who, due);
  }

  /** Si ya hay cuadros entre los que repartir. */
  get playing(): boolean {
    return this.started;
  }

  /** Una vez por cuadro, con todo lo suyo ya hecho: cuánto pasó desde el anterior y cuánto trabajó este (ms). */
  pump(intervalMs: number, workedMs: number): void {
    this.started = true;
    this.frames++;
    this.worked += workedMs;
    this.room = this.roomIn(intervalMs, workedMs);
    this.used = this.sent = this.turns = 0;
    if (!this.going) void this.go();
  }

  /** Mientras dura `trip` se espera por un destino. */
  async during<T>(trip: Promise<T>): Promise<T> {
    this.trips++;
    try {
      return await trip;
    } finally {
      this.trips--;
    }
  }

  add(line: Line): void {
    this.waiting.add(line);
    this.resume();
  }

  /**
   * Debajo de la pantalla de carga, lo que llega con el cuadro ya repartido usa lo que le queda, sin esperar al siguiente:
   * lo que pide de a una cosa (subir pieza por pieza) avanzaba una por cuadro, con el hilo quieto.
   */
  resume(): void {
    if (!this.covered || !this.started || this.going) return;
    this.going = true;
    // En otro paso: quien pide termina primero de pedir.
    queueMicrotask(() => void this.go());
  }

  private roomIn(intervalMs: number, workedMs: number): number {
    const { cfg, frameMs, usual } = this;
    if (this.covered) return cfg.coveredMs;
    if (this.trips) return cfg.trip.mostMs;
    const top = usual * cfg.longTimes;
    const took = Math.max(intervalMs, workedMs);
    this.usual += (Math.min(took, top) - usual) * 0.1;
    // Tras un cuadro largo no se agrega nada; tampoco para siempre, o lo que falta no llegaría nunca.
    if (took > top && this.rested < cfg.restFrames) {
      this.rested++;
      return 0;
    }
    this.rested = 0;
    return Math.min(cfg.mostMs, Math.max(cfg.leastMs, frameMs - workedMs - cfg.marginMs));
  }

  private async go(): Promise<void> {
    this.going = true;
    try {
      for (let line = this.first(); line; line = this.first()) {
        const { who, megabytes } = line;
        const { frames, worked } = this;
        const start = performance.now();
        this.turns++;
        this.sent += megabytes;
        // Lo que sigue en una función async corre antes que esto.
        if (line.go()) await giveWay();
        // Si en medio pasó un cuadro, lo suyo no es de este turno, y lo gastado fue antes de empezar a contar el nuevo.
        const ms = Math.max(0, performance.now() - start - (this.worked - worked));
        if (this.frames === frames) this.used += ms;
        this.spent.set(who, (this.spent.get(who) ?? 0) + ms);
        this.learn(who, ms, megabytes);
        if (!line.length) this.waiting.delete(line);
      }
    } finally {
      this.going = false;
    }
  }

  private learn(who: string, ms: number, megabytes: number): void {
    const cost = this.costs.get(who)!;
    if (megabytes < BIG) cost.each = learnt(cost.each, ms);
    else cost.perMegabyte = learnt(cost.perMegabyte, Math.max(0, ms - cost.each) / megabytes);
  }

  /**
   * La que antes hace falta de las que caben en lo que queda del cuadro: una grande que ya no entra no detiene a las
   * chicas de atrás. La grande va al abrir el siguiente, que ahí caben todas.
   */
  private first(): Line | null {
    if (!this.room) return null;
    let best: Line | null = null;
    for (const line of this.waiting) if (!line.held && (!best || line.by < best.by) && this.fits(line)) best = line;
    return best;
  }

  private fits(line: Line): boolean {
    if (!this.turns) return true;
    const { each, perMegabyte } = this.costs.get(line.who)!;
    if (this.used + each + perMegabyte * line.megabytes > this.room) return false;
    // Lo que se mide no lo dice todo: la tarjeta trabaja después, y hay relojes que solo avanzan de 1 en 1 ms (Safari).
    const { megabytes, turns } = this.trips ? this.cfg.trip : this.cfg;
    return this.covered || (this.turns < turns && this.sent + line.megabytes <= megabytes);
  }
}

/** Los trabajos de una misma cosa, uno detrás de otro. */
export class Line {
  /** El de adelante espera algo de afuera: pasan los demás. */
  held = false;
  private readonly jobs: Job[] = [];
  private since = 0;

  constructor(
    private readonly budget: FrameBudget,
    readonly who: string,
    private seconds: number,
  ) {}

  /** En cuántos segundos hace falta, desde ahora. */
  get due(): number {
    return this.seconds;
  }

  set due(seconds: number) {
    this.seconds = seconds;
    this.since = performance.now();
  }

  get length(): number {
    return this.jobs.length;
  }

  /** Para cuándo hace falta lo de adelante. */
  get by(): number {
    return Math.max(this.since, this.jobs[0].asked) + this.seconds * 1000;
  }

  /** Lo que el de adelante pasa a la tarjeta gráfica. */
  get megabytes(): number {
    return this.jobs[0].bytes / MEGABYTE;
  }

  /** Hace `job` de una vez cuando le toque, que pasa `bytes` a la tarjeta gráfica. */
  run<T>(job: () => T, bytes = 0): Promise<T> {
    if (this.atOnce) return new Promise((resolve) => resolve(job()));
    return new Promise((resolve, reject) => {
      this.push(bytes, () => {
        try {
          resolve(job());
        } catch (err) {
          reject(err);
        }
        return 'done';
      });
    });
  }

  /** Avanza `job` un paso por turno; lo que se pidió después espera a que termine. */
  async steps<T>(job: Steps<T>, bytes = 0): Promise<T> {
    while (this.atOnce) {
      const { done, value } = job.next();
      if (done) return value;
      if (value) await value;
    }
    return new Promise((resolve, reject) => {
      this.push(bytes, () => {
        try {
          const { done, value } = job.next();
          if (!done) return value ?? 'more';
          resolve(value);
        } catch (err) {
          reject(err);
        }
        return 'done';
      });
    });
  }

  /** Espera el turno: lo que siga hasta el próximo `await` es suyo. */
  next(bytes = 0): Promise<void> {
    if (this.atOnce || document.hidden) return giveWay();
    return new Promise((resolve) => {
      this.push(bytes, () => {
        resolve();
        return 'away';
      });
    });
  }

  /** Da el turno al de adelante. Dice si sigue afuera. */
  go(): boolean {
    const job = this.jobs[0];
    const out = job.go();
    if (out === 'done' || out === 'away') this.jobs.shift();
    else if (out !== 'more') {
      this.held = true;
      const free = (): void => {
        this.held = false;
        this.budget.resume();
      };
      out.then(free, (reason: unknown) => {
        console.error(`[${this.who}]`, reason);
        free();
      });
    }
    return out === 'away';
  }

  /** Antes del primer cuadro no hay entre qué repartir; lo que no tiene apuro espera igual. */
  private get atOnce(): boolean {
    return !this.budget.playing && this.seconds < Infinity;
  }

  private push(bytes: number, go: Job['go']): void {
    this.jobs.push({ asked: performance.now(), bytes, go });
    this.budget.add(this);
  }
}
