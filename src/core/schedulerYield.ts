/**
 * `scheduler.yield()` para el navegador que no la tiene (Safari): suelta el hilo y sigue apenas le toque. Al compilar
 * de antemano, three.js 0.186.1 la llama unas diez veces por cada shader nuevo, y sin ella espera en cada una un cuadro
 * entero: el juego entraba segundos después sin hacer nada. Quitar al pasar a three.js 0.188, que solo suelta el hilo
 * cuando lleva unos milisegundos trabajando (github.com/mrdoob/three.js/issues/35932).
 *
 * Solo pone `yield`: core/pace.ts mira si existe `postTask`.
 */
interface Scheduler {
  yield?(): Promise<void>;
}

const scope = globalThis as { scheduler?: Scheduler };

if (!scope.scheduler?.yield) {
  const waiting: (() => void)[] = [];
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => waiting.shift()?.();
  const own: Scheduler = scope.scheduler ?? {};
  own.yield = () =>
    new Promise((resolve) => {
      waiting.push(resolve);
      port2.postMessage(null);
    });
  scope.scheduler ??= own;
}

export {};
