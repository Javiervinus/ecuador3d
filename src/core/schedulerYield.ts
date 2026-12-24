import game from '../../config/game.json';

/**
 * `scheduler.yield()` a nuestra manera, en todos los navegadores: suelta el hilo de verdad, y solo cuando lleva
 * `prewarm.yieldMs` trabajando. Al compilar de antemano, three.js 0.186.1 la llama unas diez veces por cada shader nuevo.
 * La de Chrome vuelve a tomar el hilo antes que cualquier otra cosa que espera: mientras dura la entrada, la textura del
 * suelo, ya abajo, pasaba de 4 a 6 segundos sin que nadie la recibiera. Safari no la tiene, y sin ella three.js espera un
 * cuadro entero en cada una. Quitar al pasar a three.js 0.188, que ya lo hace así
 * (github.com/mrdoob/three.js/issues/35932).
 */
interface Scheduler {
  yield?(): Promise<void>;
}

const scope = globalThis as { scheduler?: Scheduler };
const waiting: (() => void)[] = [];
const { port1, port2 } = new MessageChannel();
let released = performance.now();

port1.onmessage = () => {
  released = performance.now();
  waiting.shift()?.();
};

(scope.scheduler ??= {}).yield = () =>
  performance.now() - released < game.prewarm.yieldMs
    ? Promise.resolve()
    : new Promise((resolve) => {
        waiting.push(resolve);
        port2.postMessage(null);
      });
