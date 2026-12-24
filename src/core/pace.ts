/** El comienzo del próximo cuadro. */
export const nextFrame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

/** Deja pasar lo que espera turno (los avisos de los workers, un cuadro) y sigue enseguida, sin esperar al próximo cuadro. */
export const giveWay = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/** Cuándo se da por fluida la imagen: `frames` cuadros seguidos de menos de `underMs`, o `maxWaitMs` esperando. */
export interface Calm {
  frames: number;
  underMs: number;
  maxWaitMs: number;
}

/** Espera a que la imagen vaya fluida: lo pesado que sigue no se junta con lo que todavía se acomoda. */
export async function calm({ frames, underMs, maxWaitMs }: Calm): Promise<void> {
  const start = await nextFrame();
  let last = start;
  for (let quiet = 0; quiet < frames && last - start < maxWaitMs; ) {
    const now = await nextFrame();
    quiet = now - last < underMs ? quiet + 1 : 0;
    last = now;
  }
}

/** Reparte entre cuadros un trabajo largo: `if (pace.spent) await pace.rest()` cada tantas vueltas. */
export class Pace {
  private since = performance.now();

  constructor(private readonly budgetMs: number) {}

  get spent(): boolean {
    return performance.now() - this.since > this.budgetMs;
  }

  async rest(): Promise<void> {
    await nextFrame();
    this.since = performance.now();
  }
}

/** Hace un trabajo largo sin pasarse de `budgetMs` por cuadro: en cada `yield` suelta el cuadro si ya se gastó. */
export async function paced<T>(work: Generator<void, T>, budgetMs: number): Promise<T> {
  const pace = new Pace(budgetMs);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    if (pace.spent) await pace.rest();
  }
}

/** El mismo trabajo, de una sola vez. */
export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
