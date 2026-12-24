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

/** Con algo tapando la imagen, cuánto se trabaja de corrido (ms); `null` si se ve. */
let hidden: number | null = null;

/**
 * Debajo de la pantalla de carga nadie ve los cuadros: lo que se reparte con este archivo va de corrido, y suelta el
 * hilo cada `sliceMs` para la barra y los avisos de los workers. Con `null` vuelve a ir de a poco por cuadro.
 */
export function workHidden(sliceMs: number | null): void {
  hidden = sliceMs;
}

/** El comienzo del próximo cuadro (si la imagen no se ve, enseguida). */
export const nextFrame = (): Promise<number> =>
  hidden === null ? new Promise((resolve) => requestAnimationFrame(resolve)) : giveWay().then(() => performance.now());

/** Cuándo se da por fluida la imagen: `frames` cuadros seguidos de menos de `underMs`, o `maxWaitMs` esperando. */
export interface Calm {
  frames: number;
  underMs: number;
  maxWaitMs: number;
}

/** Espera a que la imagen vaya fluida: lo pesado que sigue no se junta con lo que todavía se acomoda. */
export async function calm({ frames, underMs, maxWaitMs }: Calm): Promise<void> {
  if (hidden !== null) return;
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
    return performance.now() - this.since > (hidden ?? this.budgetMs);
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
