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
  /** Baja lo que necesita antes de empezar, si algo le falta. Que falle no detiene a los demás: lo resuelve ella. */
  load?: () => Promise<unknown> | null;
  /** El trabajo: entre un `yield` y el siguiente hay unos pocos milisegundos. Con `yield` de una promesa sigue cuando se cumple. */
  steps(): Steps;
}

function* stepsOf(task: Task): Steps {
  const files = task.load?.();
  if (files) yield files;
  yield* task.steps();
}

/**
 * Lo que no se arma al abrir el juego sino cuando hace falta, lo más cercano primero: al llegar a un sitio, lo
 * de alrededor de una vez (`around`), y el resto un poco por cuadro (`pump`). Así ni la entrada espera a lo
 * lejano ni la memoria carga con lo que nadie ve.
 */
export class NearFirst {
  private readonly waiting: Set<Task>;
  /** Lo que se arma por turnos; `held` es lo que espera, y `taken` cuando `around` se queda con el resto. */
  private current: { task: Task; steps: Steps; held: Promise<unknown> | null; taken: boolean } | null = null;
  private readonly line: Line;

  constructor(tasks: Iterable<Task>, budget: FrameBudget) {
    this.waiting = new Set(tasks);
    this.line = budget.line('places', 1, 2);
  }

  /** Metros del punto al borde de esa parte. */
  private static away({ x, z, radius }: Task, px: number, pz: number): number {
    return Math.max(0, Math.hypot(px - x, pz - z) - radius);
  }

  /** Arma todo lo que queda a menos de `within` m, dejando pasar a los demás cada tanto. */
  async around(x: number, z: number, within: number): Promise<void> {
    const near = [...this.waiting].filter((task) => NearFirst.away(task, x, z) < within);
    for (const task of near) this.waiting.delete(task);
    // Lo que hay que bajar se pide todo de una vez.
    for (const task of near) void task.load?.();
    const all = near.map(stepsOf);
    if (this.current && NearFirst.away(this.current.task, x, z) < within) {
      const { current } = this;
      all.unshift(current.steps);
      current.taken = true;
      this.current = null;
      await current.held?.catch(() => {});
    }
    let until = performance.now() + SLICE;
    for (const steps of all) {
      for (let step = steps.next(); !step.done; step = steps.next()) {
        if (step.value) await step.value;
        if (performance.now() < until) continue;
        await giveWay();
        until = performance.now() + SLICE;
      }
    }
  }

  /** Arma lo que antes haga falta desde (x, z), de a uno y por turnos. */
  pump(x: number, z: number, course: Course): void {
    if (this.current) return;
    const next = this.nearest(x, z, course);
    if (!next) return;
    this.waiting.delete(next);
    const current = { task: next, steps: stepsOf(next), held: null, taken: false };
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
      if (d < task.reach && d < least) [best, least] = [task, d];
    }
    return best;
  }
}
