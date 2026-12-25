import { type Node, tsl } from './tsl';

const { If, int } = tsl;

/**
 * Repeticiones escritas una por una, sin bucle. Safari ejecuta una vez por **muestra** del suavizado de
 * bordes (4 por píxel), y no una por píxel, cualquier programa de píxel que tenga un `for`, `loop`, `while` o
 * `switch`, aunque no pase por él: les pone adentro un contador `volatile` (WebKit, MetalFunctionWriter.cpp →
 * DECLARE_FORWARD_PROGRESS). El suelo, las casas y el cielo costaban ocho a diez veces más que en Chrome.
 * `pipeline/checks/check_pixel_loops.ts` revisa que no vuelva a entrar ninguno.
 *
 * `body` se arma al compilar: `k` es un número de JavaScript, y lo que dependa solo de él ya sale resuelto.
 */
export function repeat(times: number, body: (k: number) => void): void {
  for (let k = 0; k < times; k++) body(k);
}

/** Como `repeat`, con un total que solo se sabe al dibujar: hasta `most` vueltas, y las que pasan de `count` no hacen nada. */
export function repeatUpTo(most: number, count: Node, body: (k: number) => void): void {
  repeat(most, (k) => {
    If(int(k).lessThan(int(count)), () => body(k));
  });
}
