/**
 * Las figuras esculpidas (config/sites/figures): el juego las baja aparte al acercarse, y aquí salen del repo. Sin ellas
 * sus lugares se arman igual, pero incompletos.
 */
import { readFile } from 'node:fs/promises';
import { figureGeometry, loadFigures } from '../src/world/figures';

const FILES = Object.keys(import.meta.glob('../config/sites/figures/*.json')).map((path) => path.slice(path.lastIndexOf('/') + 1, -'.json'.length));

export async function figuresFromRepo(): Promise<void> {
  const { fetch } = globalThis;
  globalThis.fetch = async (url) => new Response(await readFile(new URL(`..${String(url)}`, import.meta.url)));
  await loadFigures(FILES);
  globalThis.fetch = fetch;
  const missing = FILES.filter((name) => !figureGeometry(name));
  if (missing.length) throw new Error(`No se pudieron leer estas figuras: ${missing.join(', ')}`);
}
