import { wait } from '../../core/retry';
import { SteadyWorker } from '../../core/steadyWorker';
import type { ProgramDone, ProgramJob, ProgramOrder } from './programOrder';
// oxlint-disable-next-line import/default -- la dirección la pone Vite
import programWorker from './programWorker?worker&url';

/** config/render.json → firstDraws.helpers */
export interface HelpersConfig {
  /** Cuántos arman programas a la vez; con 0 no hay ninguno. */
  count: number;
  /** Cuántos programas arma uno antes de que otro tome su lugar: lo que usó cada programa solo se suelta cuando se va. */
  each: number;
  /** Cuánto se queda uno sin nada que hacer antes de irse (s). */
  restSeconds: number;
  /** Cuánto se espera un programa, a lo más (s). */
  waitSeconds: number;
}

interface Task {
  order: ProgramOrder | null;
  done(ok: boolean): void;
}

/** Un ayudante y el programa que tiene entre manos. */
class Helper {
  private readonly worker: SteadyWorker;
  private answer: ((ok: boolean) => void) | null = null;
  /** Cuántos lleva hechos. */
  made = 0;

  constructor(private readonly features: string[], lost: () => void) {
    this.worker = new SteadyWorker(programWorker, () => {
      lost();
      this.answer?.(false);
    });
    this.worker.onmessage = ({ data: { error, noCard } }: MessageEvent<ProgramDone>) => {
      if (error) console.warn('[programas]', error);
      if (noCard) lost();
      this.answer?.(!error);
    };
    this.worker.onerror = () => this.answer?.(false);
  }

  make(order: ProgramOrder | null): Promise<boolean> {
    if (order) this.made++;
    const job: ProgramJob = { features: this.features, order };
    return new Promise((done) => {
      this.answer = done;
      this.worker.post(() => [job]);
    });
  }

  leave(): void {
    this.worker.terminate();
    this.answer?.(false);
  }
}

/**
 * Safari hasta la 27.2 compila los programas de a uno, y en la misma fila que atiende los cuadros. Pero cada worker
 * tiene la suya: unos pocos arman a la vez lo que la página va a pedir (`programWorker.ts`), sin trabarla.
 */
export class ProgramHelpers {
  private readonly tasks: Task[] = [];
  private readonly free: Helper[] = [];
  private busy = 0;
  private lost = false;

  constructor(
    private readonly features: string[],
    private readonly cfg: HelpersConfig,
  ) {
    // La conexión con la tarjeta se abre antes de que haga falta.
    for (let k = 0; k < cfg.count; k++) void this.make(null);
  }

  /** ¿Quedó hecho? Si no, a la página le toca compilarlo entero. */
  make(order: ProgramOrder | null): Promise<boolean> {
    if (this.lost) return Promise.resolve(false);
    return new Promise((done) => {
      this.tasks.push({ order, done });
      this.next();
    });
  }

  private next(): void {
    if (this.lost) for (const { done } of this.tasks.splice(0)) done(false);
    while (this.tasks.length && this.busy < this.cfg.count) {
      const helper = this.free.pop() ?? new Helper(this.features, () => (this.lost = true));
      void this.work(helper, this.tasks.shift()!);
    }
  }

  private async work(helper: Helper, { order, done }: Task): Promise<void> {
    this.busy++;
    const ok = await Promise.race([helper.make(order), wait(this.cfg.waitSeconds).then(() => null)]);
    this.busy--;
    done(ok === true);
    // Uno que no contestó puede contestar después lo de antes: se cambia por otro.
    if (ok === null || this.lost || helper.made >= this.cfg.each) helper.leave();
    else this.rest(helper);
    this.next();
  }

  private rest(helper: Helper): void {
    const { made } = helper;
    this.free.push(helper);
    void wait(this.cfg.restSeconds).then(() => {
      const at = this.free.indexOf(helper);
      if (at < 0 || helper.made !== made) return;
      this.free.splice(at, 1);
      helper.leave();
    });
  }
}
