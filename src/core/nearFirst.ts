import cfg from '../../config/retry.json';
import type { Course } from './course';
import type { FrameBudget, Line, Steps } from './frameBudget';
import { giveWay } from './pace';

export type { Steps };

/** Cuánto sigue `around` sin dejar pasar a los demás (ms). */
const SLICE = 12;

/** Una parte del mundo que se arma de a pasos: lo que se ve de un lugar, un cuadro del suelo de una zona. */
export interface Task {
  /** Centro y hasta dónde llega (m). */
  x: number;
  z: number;
  radius: number;
  /** A cuántos metros de su borde empieza a hacer falta. */
  reach: number;
  /** Baja lo que necesita antes de empezar, si algo le falta. Si no llega, no detiene a los demás: vuelve a la espera y descansa (config/retry.json → restSeconds). */
  load?: () => Promise<unknown> | null;
  /** El trabajo: entre un `yield` y el siguiente hay unos pocos milisegundos. Con `yield` de una promesa sigue cuando se cumple. */
  steps(): Steps;
  /** Quita lo que se armó; si se vuelve, `steps` lo arma otra vez. Sin esto, se queda para siempre. */
  clear?(): void;
}

/**
 * Lo que no se arma al abrir el juego sino cuando hace falta, lo más cercano primero: al llegar a un sitio, lo
 * de alrededor de una vez (`around`), y el resto un poco por cuadro (`pump`). Así ni la entrada espera a lo
 * lejano ni la memoria carga con lo que nadie ve. Lo que queda atrás se quita (`Task.clear`).
 */
export class NearFirst {
  private readonly waiting: Set<Task>;
  /** A cuáles no les llegó algo, y desde cuándo se pueden pedir otra vez (ms). */
  private readonly missed = new Map<Task, number>();
  /** Lo que se arma por turnos; `held` es lo que espera, y `taken` cuando `around` se queda con el resto. */
  private current: { task: Task; steps: Steps; held: Promise<unknown> | null; taken: boolean } | null = null;
  /** Lo armado que se puede quitar. */
  private readonly shown: Task[] = [];
  private readonly line: Line;

  /**
   * `keep`: cuántos metros más allá de donde se arma se queda lo armado, para no quitar y poner al ir y volver. `most`:
   * cuántas partes se quedan aunque queden lejos, las que antes harían falta otra vez: ocupan poco, y armar otra vez un lugar toma hasta dos segundos.
   */
  constructor(
    tasks: Iterable<Task>,
    budget: FrameBudget,
    private readonly keep: number,
    private readonly most: number,
  ) {
    this.waiting = new Set(tasks);
    this.line = budget.line('places', 1, 2);
  }

  /** Metros del punto al borde de esa parte. */
  private static away({ x, z, radius }: Task, px: number, pz: number): number {
    return Math.max(0, Math.hypot(px - x, pz - z) - radius);
  }

  /** Pide lo que a esa parte le falta, y dice si llegó. */
  private static bring(task: Task): Promise<boolean> | null {
    const arrived = (): boolean => true;
    return task.load?.()?.then(arrived, () => false) ?? null;
  }

  /** Lo que hay que bajar se pide al llamarla, no cuando le toca el turno. */
  private *stepsOf(task: Task, files = NearFirst.bring(task)): Steps {
    let here = true;
    if (files) yield files.then((all) => void (here = all));
    if (!here) {
      this.missed.set(task, performance.now() + cfg.restSeconds * 1000);
      this.waiting.add(task);
      return;
    }
    try {
      yield* task.steps();
    } catch (error) {
      // Fallaría igual cada vez: queda sin armar, y ni el viaje ni las demás se detienen por ella.
      console.error('[places]', error);
      task.clear?.();
      return;
    }
    if (task.clear) this.shown.push(task);
  }

  private resting(task: Task): boolean {
    return performance.now() < (this.missed.get(task) ?? 0);
  }

  /** Si no caben todas, quita la que quedó más lejos respecto a su alcance, sin importar cuál se armó antes: una por cuadro. */
  private tidy(x: number, z: number, course: Course): void {
    if (this.shown.length <= this.most) return;
    let farthest = -1;
    let most = 0;
    this.shown.forEach((task, k) => {
      const away = NearFirst.away(task, x, z);
      if (Math.min(away, course.toCircle(task.x, task.z, task.radius, x, z, task.reach)) < task.reach + this.keep) return;
      if (away / task.reach > most) [farthest, most] = [k, away / task.reach];
    });
    if (farthest < 0) return;
    const [task] = this.shown.splice(farthest, 1);
    task.clear!();
    this.waiting.add(task);
  }

  /**
   * Arma todo lo que queda a menos de `within` m (o, sin él, lo que ya haría falta), dejando pasar a los demás cada tanto.
   * Mientras una parte espera algo de afuera (sus archivos, subir a la tarjeta) sigue otra, pero nunca se arman dos a la vez.
   */
  async around(x: number, z: number, within?: number): Promise<void> {
    const near = [...this.waiting].filter((task) => !this.resting(task) && NearFirst.away(task, x, z) < (within ?? task.reach));
    for (const task of near) this.waiting.delete(task);
    const ready = near.map((task) => this.stepsOf(task));
    if (this.current && NearFirst.away(this.current.task, x, z) < (within ?? this.current.task.reach)) {
      const { current } = this;
      ready.unshift(current.steps);
      current.taken = true;
      this.current = null;
      await current.held?.catch(() => {});
    }
    const outside = new Set<Promise<void>>();
    let until = performance.now() + SLICE;
    while (ready.length || outside.size) {
      const steps = ready.shift();
      if (!steps) {
        await Promise.race(outside);
        continue;
      }
      for (let step = steps.next(); !step.done; step = steps.next()) {
        if (step.value) {
          // Si algo no llegó, esa parte sigue sin ello, igual que por turnos.
          const again = (): void => {
            outside.delete(back);
            ready.push(steps);
          };
          const back: Promise<void> = step.value.then(again, (reason: unknown) => {
            console.error('[places]', reason);
            again();
          });
          outside.add(back);
          break;
        }
        if (performance.now() < until) continue;
        await giveWay();
        until = performance.now() + SLICE;
      }
    }
  }

  /** Arma lo que antes haga falta desde (x, z), de a uno y por turnos, y quita lo que quedó atrás. */
  pump(x: number, z: number, course: Course): void {
    this.tidy(x, z, course);
    if (this.current) return;
    const next = this.nearest(x, z, course);
    if (!next) return;
    this.waiting.delete(next);
    const current = { task: next, steps: this.stepsOf(next), held: null, taken: false };
    this.current = current;
    this.line.due = course.seconds(course.toCircle(next.x, next.z, next.radius, x, z, next.reach));
    void this.line.steps(this.shared(current)).finally(() => {
      if (this.current === current) this.current = null;
    });
  }

  private *shared(current: NonNullable<NearFirst['current']>): Steps {
    while (!current.taken) {
      const { done, value } = current.steps.next();
      if (done) return;
      current.held = value ?? null;
      yield value;
    }
  }

  private nearest(x: number, z: number, course: Course): Task | null {
    let best: Task | null = null;
    let least = Infinity;
    for (const task of this.waiting) {
      const d = course.toCircle(task.x, task.z, task.radius, x, z, task.reach);
      if (d < task.reach && d < least && !this.resting(task)) [best, least] = [task, d];
    }
    return best;
  }
}
