import cfg from '../../config/meter.json';
import type { LegResult, RouteResult } from './route';

const { goal, lateMs, verdict: limits } = cfg.route;

/** El promedio de unos tramos, pesado por lo que duró cada uno. */
function average(legs: LegResult[], value: (leg: LegResult) => number): number {
  const seconds = legs.reduce((sum, leg) => sum + leg.seconds, 0);
  return legs.reduce((sum, leg) => sum + value(leg) * leg.seconds, 0) / seconds;
}

/** Va lento todo el tiempo: el que ocupa casi todo el cuadro es el que lo frena. */
function steady(slow: LegResult[]): string {
  const frame = 1000 / average(slow, ({ fps }) => fps);
  const cpu = average(slow, (leg) => leg.cpu) / frame;
  const known = slow.every(({ card }) => card !== null);
  const card = known ? average(slow, (leg) => leg.card!) / frame : 0;
  const busy = [cpu, card].filter((share) => share >= limits.busyShare).length;
  if (busy === 1) return cpu > card ? 'Lo frena el procesador.' : 'Lo frena la tarjeta.';
  if (busy) return 'No es claro: el procesador y la tarjeta van llenos.';
  if (known) return 'No es claro: va lento, pero ni el procesador ni la tarjeta van llenos.';
  return cpu <= limits.restShare ? 'Casi seguro la tarjeta: el procesador va descansado.' : 'No es claro: este navegador no dice cuánto trabaja la tarjeta.';
}

/** Va bien casi siempre y a ratos se traba: qué pasa mucho más en esos cuadros que en todos. */
function hitches({ frames, late, coincidences }: RouteResult['moving']): string {
  if (late < frames * limits.fewShare) return 'Va casi fluido: solo algún cuadro suelto llega tarde.';
  const stands = coincidences.filter(({ unit, late: inLate, all }) => unit === '%' && inLate >= limits.lateShare && inLate >= all * limits.timesMore);
  if (late >= limits.leastLate) {
    if (stands.some(({ loads }) => loads)) return 'Se traba al cargar cosas nuevas.';
    if (stands.length) return `Se traba a ratos, casi siempre con: ${stands[0].name.toLowerCase()}.`;
    if ((coincidences.find(({ name }) => name === 'Procesador')?.late ?? 0) >= lateMs * limits.busyShare) return 'Se traba a ratos: lo frena el procesador.';
  }
  return 'No es claro: se traba a ratos, y nada de lo que se mide lo explica.';
}

/** Todos los tramos al mismo ritmo, quieto o corriendo: es la pantalla la que no deja más. */
const capped = (legs: LegResult[]): boolean => legs.every(({ fps }) => fps >= limits.capped[0] && fps <= limits.capped[1]);

/** La conclusión de la prueba que camina sola, en una línea. Sale de los números; si no alcanzan, lo dice. */
export function verdict({ legs, stuck, moving }: RouteResult): string {
  if (stuck.length) return 'No es claro: algo detuvo al personaje.';
  const failed = legs.filter(({ passes }) => passes === false);
  if (!failed.length) return 'Va fluido: nada lo frena.';
  if (capped(legs)) return 'Todo va a 30 por segundo: puede ser el ahorro de batería o el calor.';
  const slow = failed.filter(({ fps }) => fps < goal.fps);
  return slow.length ? steady(slow) : hitches(moving);
}
