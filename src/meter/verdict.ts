import cfg from '../../config/meter.json';
import type { LegResult, RouteResult } from './route';

const { goal, verdict: limits } = cfg.route;

/** El promedio de unos tramos, pesado por lo que duró cada uno. */
function average(legs: LegResult[], value: (leg: LegResult) => number): number {
  const seconds = legs.reduce((sum, leg) => sum + leg.seconds, 0);
  return legs.reduce((sum, leg) => sum + value(leg) * leg.seconds, 0) / seconds;
}

/**
 * Va lento todo el tiempo: lo frena el que llena el cuadro. La pantalla solo cambia de imagen en refrescos enteros
 * (`interval`), así que un trabajo de 20 ms en una de 60 ya deja el juego en 30.
 *
 * Si la tarjeta avisa con más de un cuadro de atraso, como en Safari, su tiempo es lo que separa un aviso del otro: el
 * cuadro mismo. Un tiempo bajo dice que no es ella; uno alto, solo que puede ser.
 */
function steady(slow: LegResult[], interval: number): string {
  const frame = 1000 / average(slow, ({ fps }) => fps);
  const fills = (ms: number): boolean => ms >= interval * limits.busyShare && Math.ceil(ms / interval) * interval >= frame * limits.busyShare;
  const cpu = average(slow, (leg) => leg.cpu);
  const card = slow.every((leg) => leg.card !== null) ? average(slow, (leg) => leg.card!) : null;
  if (fills(cpu)) return card !== null && fills(card) ? 'Lo frena el procesador, y quizá también la tarjeta.' : 'Lo frena el procesador.';
  if (card !== null && !fills(card)) return 'No es claro: va lento, pero ni el procesador ni la tarjeta van llenos.';
  if (cpu <= frame * limits.restShare) return card === null ? 'Casi seguro la tarjeta: el procesador va descansado.' : 'Lo frena la tarjeta.';
  return 'No es claro: el procesador va a medias y la tarjeta puede ir llena.';
}

/** Va bien casi siempre y a ratos se traba: qué pasa mucho más en esos cuadros que en todos. `longest`: el peor (ms). */
function hitches({ late, coincidences }: RouteResult['moving'], longest: number): string {
  if (!late) return 'Va casi fluido: ningún tirón, solo algunos cuadros un poco más lentos.';
  if (late < limits.leastLate) return `Va casi fluido: ${late} ${late === 1 ? 'tirón' : 'tirones'} en toda la prueba; el peor, de ${Math.round(longest)} ms.`;
  const stands = coincidences.filter(({ unit, late: inLate, all }) => unit === '%' && inLate >= limits.lateShare && inLate >= all * limits.timesMore);
  if (stands.some(({ loads }) => loads)) return 'Se traba al cargar cosas nuevas.';
  if (stands.length) return `Se traba a ratos, casi siempre con: ${stands[0].name.toLowerCase()}.`;
  if ((coincidences.find(({ name }) => name === 'Procesador')?.late ?? 0) >= limits.lateCpuMs) return 'Se traba a ratos: lo frena el procesador.';
  return 'No es claro: se traba a ratos, y nada de lo que se mide lo explica.';
}

/** La pantalla está limitada (ahorro de batería o calor) y el juego sigue su ritmo: es ella la que no deja más. */
const held = (legs: LegResult[], interval: number): boolean => interval >= cfg.cappedAboveMs && legs.every(({ fps }) => fps >= (1000 / interval) * limits.busyShare);

/**
 * La conclusión de la prueba que camina sola, en una línea. Sale de los números; si no alcanzan, lo dice.
 * `interval`: cada cuánto deja dibujar la pantalla (ms), medido con el juego detenido.
 */
export function verdict({ legs, stuck, moving }: RouteResult, interval: number): string {
  if (stuck.length) return 'No es claro: algo detuvo al personaje.';
  const failed = legs.filter(({ passes }) => passes === false);
  if (!failed.length) return 'Va fluido: nada lo frena.';
  if (held(legs, interval)) return `Todo va a ${Math.round(1000 / interval)} por segundo, lo que deja la pantalla: ahorro de batería o calor.`;
  const slow = failed.filter(({ fps }) => fps < goal.fps);
  return slow.length ? steady(slow, interval) : hitches(moving, Math.max(...failed.map(({ longest }) => longest)));
}
