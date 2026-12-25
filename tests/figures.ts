/**
 * Las figuras esculpidas (config/sites/figures): el juego baja las de cada lugar al acercarse, y aquí salen del repo.
 * Un lugar que use una que no pidió falla: en el juego saldría sin su estatua, y solo si otro no la bajó antes.
 */
import { readFile } from 'node:fs/promises';
import type { Monuments } from '../src/world/monuments';
import { isPlanning } from '../src/world/monumentParts';

type Figures = typeof import('../src/world/figures');

const asked = new Set<string>();

/** El módulo de las figuras, pero estricto. Va en `vi.mock` de cada prueba que arme lugares. */
export const strict = (original: Figures): Figures => ({
  ...original,
  async loadFigures(names) {
    for (const name of names) asked.add(name);
    const { fetch } = globalThis;
    globalThis.fetch = async (url) => new Response(await readFile(new URL(`..${String(url)}`, import.meta.url)));
    await original.loadFigures(names);
    globalThis.fetch = fetch;
  },
  figureGeometry(name) {
    // Al planear todavía no se bajó nada: solo cuenta la física.
    if (isPlanning()) return null;
    if (!asked.has(name)) throw new Error(`Usa la figura "${name}" y no la pidió en su \`load\``);
    const geometry = original.figureGeometry(name);
    if (!geometry) throw new Error(`No se pudo leer la figura "${name}"`);
    return geometry;
  },
});

/** Llega a un lugar: baja lo suyo y lo arma entero, como al acercarse jugando. */
export async function arriveAt(task: Monuments['unseen'][number]): Promise<void> {
  asked.clear();
  await task.load?.();
  for (const step of task.steps()) await step;
}
