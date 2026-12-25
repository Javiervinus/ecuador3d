/**
 * La huella del mapa publicado: la suma de cada archivo de public/world, que no está en git. Así nadie publica sin darse
 * cuenta el mapa de otra copia, o uno a medio rehacer.
 *
 *   npm run map:sums    después de cambiar el mapa a propósito: la escribe otra vez, y va en el mismo commit
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAP = fileURLToPath(new URL('../../public/world/', import.meta.url));
const SUMS = new URL('map.sums', import.meta.url);
/** Letras de cada suma: de sobra para notar un cambio, y el archivo pesa la cuarta parte. */
const LETTERS = 16;
/** Archivos que se leen a la vez. */
const AT_ONCE = 64;

type Sums = Map<string, string>;

async function sumsOf(folder: string): Promise<Sums> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = found.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length));
  files.sort();
  const sums: Sums = new Map(files.map((file) => [file.replaceAll(sep, '/'), '']));
  const left = files.values();
  const work = async (): Promise<void> => {
    for (const file of left) sums.set(file.replaceAll(sep, '/'), createHash('sha256').update(await readFile(join(folder, file))).digest('hex').slice(0, LETTERS));
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return sums;
}

const write = (sums: Sums): string => [...sums].map(([file, sum]) => `${sum} ${file}\n`).join('');
const read = (text: string): Sums => new Map(text.split('\n').filter(Boolean).map((line) => [line.slice(LETTERS + 1), line.slice(0, LETTERS)]));

/** En qué se aparta el mapa de esta carpeta del que dice la huella; vacío si es el mismo. */
export async function mapChanges(folder = MAP, sums: URL | string = SUMS): Promise<string> {
  const [now, said] = await Promise.all([sumsOf(folder), readFile(sums, 'utf8').then(read)]);
  const lists: [string, string[]][] = [
    ['distintos', [...now].filter(([file, sum]) => said.has(file) && said.get(file) !== sum).map(([file]) => file)],
    ['de más', [...now.keys()].filter((file) => !said.has(file))],
    ['que faltan', [...said.keys()].filter((file) => !now.has(file))],
  ];
  return lists
    .filter(([, files]) => files.length)
    .map(([what, files]) => `${files.length} ${what} (${files.slice(0, 3).join(', ')}${files.length > 3 ? '…' : ''})`)
    .join(' · ');
}

if (import.meta.main) {
  const sums = await sumsOf(MAP);
  await writeFile(SUMS, write(sums));
  console.log(`${sums.size} archivos en tools/release/map.sums`);
}
