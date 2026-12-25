/**
 * Los archivos de la versión publicada se quedan una semana más.
 *
 * Cada versión sirve solo lo suyo: quien dejó el juego abierto desde antes pide nombres con hash que la nueva ya no trae, y
 * Cloudflare responde 404. Entre armar y publicar (`npm run deploy`), esto trae de la versión en vivo los que faltan y los
 * deja en dist/assets, con una lista (`assets/files.json`) que dice desde cuándo sobra cada uno (null: es de esta versión).
 *
 *   node server/cloudflare/keepAssets.ts [dirección en vivo] [carpeta de la versión nueva]
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { parseArgs } from 'node:util';

const LIST = 'files.json';
const DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const AT_ONCE = 8;

/** Nombre de cada archivo de /assets y desde cuándo ya no es de la versión publicada. */
type FileList = Record<string, string | null>;

async function listOf(site: string): Promise<FileList> {
  // La dirección va distinta cada vez: /assets se queda un año en caché.
  const answer = await fetch(new URL(`assets/${LIST}?${Date.now()}`, site));
  if (answer.status === 404) return {};
  if (!answer.ok) throw new Error(`${answer.url} respondió ${answer.status}`);
  return (await answer.json()) as FileList;
}

/** Trae lo que la versión nueva ya no tiene, y escribe su lista. Devuelve los nombres que se quedan. */
export async function keepAssets(site: string, dist: string, now = new Date()): Promise<string[]> {
  const folder = join(dist, 'assets');
  const before = await listOf(site);
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const own = found.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).replaceAll(sep, '/'));
  const list: FileList = Object.fromEntries(own.filter((name) => name !== LIST).map((name) => [name, null]));
  const old = Object.entries(before)
    .filter(([name]) => !(name in list))
    .map(([name, since]) => ({ name, since: since ?? now.toISOString() }))
    .filter(({ since }) => now.getTime() - Date.parse(since) < DAYS * DAY);
  const left = old.values();
  const work = async (): Promise<void> => {
    for (const { name, since } of left) {
      const answer = await fetch(new URL(`assets/${name}`, site));
      if (!answer.ok) throw new Error(`${answer.url} respondió ${answer.status}`);
      await mkdir(dirname(join(folder, name)), { recursive: true });
      await writeFile(join(folder, name), Buffer.from(await answer.arrayBuffer()));
      list[name] = since;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  await writeFile(join(folder, LIST), JSON.stringify(list, null, 1));
  return old.map(({ name }) => name);
}

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const live = async (): Promise<string> => JSON.parse(await readFile('config/game.json', 'utf8')).app.share.url;
  const [site = await live(), dist = 'dist'] = positionals;
  const kept = await keepAssets(site, dist);
  console.log(`${kept.length} archivos de versiones anteriores se quedan hasta ${DAYS} días`);
}
