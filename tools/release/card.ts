/** Ir y volver no puede dejar cosas en la tarjeta gráfica: cuatro viajes más tarde tiene que haber lo mismo. */
import type { Tab } from './browser.ts';

/** Dos barrios que no comparten nada: el centro y el Suburbio. */
const PLACES = ['-1000, 1902', '-5056, 2329'];
/** Cuánto puede crecer: el orden en que llegan los archivos cambia un poco lo que queda guardado. */
const SLACK = 0.02;

interface Card {
  buffers: number;
  textures: number;
  bytes: number;
}

export async function countTrips(tab: Tab): Promise<{ problem: string | null; detail: string }> {
  const counts: Card[] = [];
  // La gente y los carros van y vienen: con ellos a la vista la escena nunca termina de llegar.
  await tab.ask('__test.holdStill()');
  // Una ida y vuelta para estrenar lo que se queda a propósito, y después los cuatro viajes.
  for (const trips of [1, 2]) {
    for (const place of Array.from({ length: trips }, () => PLACES).flat()) await tab.ask(`(async () => { await __gye.teleport(${place}); await __test.pause(3); await __test.settled(3, 40); })()`);
    counts.push(await tab.ask<Card>('({ ...__test.card })'));
  }
  const [before, after] = counts;
  const grown = (Object.keys(before) as (keyof Card)[]).filter((what) => after[what] > before[what] * (1 + SLACK));
  const line = ({ buffers, textures, bytes }: Card): string => `${buffers} listas, ${textures} imágenes, ${(bytes / 1e6).toFixed(0)} MB`;
  const detail = `${line(before)} → ${line(after)}`;
  return { problem: grown.length ? 'queda más después de cada viaje' : null, detail };
}
