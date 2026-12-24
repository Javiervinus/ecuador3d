/**
 * Cómo suelta el hilo three.js 0.186.1 mientras escribe shaders de antemano: llama a `scheduler.yield()` unas diez
 * veces por cada uno. Aquí se decide cuándo sigue:
 * - Antes de entrar, enseguida. Safari no tiene esa función, y sin ella three.js espera un cuadro entero cada vez: el
 *   juego entraba segundos después sin hacer nada.
 * - Ya jugando (`writeByTurns`), cuando le toque en el tiempo del cuadro (core/frameBudget.ts). Lo que espera en
 *   `scheduler.yield()` sigue antes de que el navegador pinte: con varios shaders en fila salía una imagen cada 100 ms.
 *
 * Quitar al pasar a three.js 0.188, que ya lo hace (`CompileScheduler`, en su Renderer.js).
 * Solo toca `yield`: core/pace.ts mira si existe `postTask`.
 */
interface Scheduler {
  yield?(): Promise<void>;
}

const scope = globalThis as { scheduler?: Scheduler };
const native = scope.scheduler?.yield?.bind(scope.scheduler);

const waiting: (() => void)[] = [];
const { port1, port2 } = new MessageChannel();
port1.onmessage = () => waiting.shift()?.();
/** En otra vuelta del hilo, apenas le toque. */
const soon = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    port2.postMessage(null);
  });

let next = native ?? soon;
const own: Scheduler = scope.scheduler ?? {};
own.yield = () => next();
scope.scheduler ??= own;

/** Desde ahora cada parte de un shader espera a `turn`. */
export function writeByTurns(turn: () => Promise<void>): void {
  next = turn;
}
