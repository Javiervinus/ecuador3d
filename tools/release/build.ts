/**
 * Arma una versión del juego como se publica, con la consola de pruebas (`__gye`) puesta, y la sirve. Se prueba lo
 * publicado y no `npm run dev`: allá los workers, las imágenes y los archivos del mapa llegan de otra manera.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin, preview } from 'vite';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KEPT = join(ROOT, 'node_modules/.cache/release');
/** Cuántas versiones armadas se guardan: cada una trae el mapa entero. */
const KEEP = 4;

const git = (args: string[], env: NodeJS.ProcessEnv = {}): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } }).trim();

/** Los archivos de una referencia de git o, sin ella, los que hay ahora en la carpeta, guardados o no. */
export async function treeOf(ref?: string): Promise<string> {
  if (ref) return git(['rev-parse', '--verify', `${ref}^{tree}`]);
  // Con una lista aparte: no toca lo que esté puesto para el próximo commit.
  const folder = await mkdtemp(join(tmpdir(), 'ecuador3d-'));
  const env = { GIT_INDEX_FILE: join(folder, 'index') };
  git(['read-tree', 'HEAD'], env);
  git(['add', '--all'], env);
  const tree = git(['write-tree'], env);
  await rm(folder, { recursive: true });
  return tree;
}

/** La consola de pruebas existe solo en desarrollo: aquí se enciende esa parte y nada más. */
function testConsole(): Plugin {
  let found = false;
  return {
    name: 'test-console',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/src/main.ts')) return null;
      found = code.includes('import.meta.env.DEV');
      return code.replaceAll('import.meta.env.DEV', 'true');
    },
    buildEnd(error) {
      if (!found && !error) throw new Error('src/main.ts ya no abre la consola de pruebas con import.meta.env.DEV: hay que ajustar tools/release/build.ts');
    },
  };
}

/** Los datos del mapa no están en git: se toman los de esta carpeta para todas las versiones. */
async function linkData(folder: string): Promise<void> {
  const generated = git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', 'public']).split('\n').filter(Boolean);
  if (!generated.includes('public/world/')) throw new Error('Faltan los datos del mapa en public/world: npm run data');
  for (const path of generated) await linkMissing(join(ROOT, path), join(folder, path.replace(/\/$/, '')));
}

/** Enlaza lo que falte: una versión puede traer en git parte de una carpeta que aquí es toda generada. */
async function linkMissing(from: string, to: string): Promise<void> {
  const there = await stat(to).catch(() => null);
  if (there?.isDirectory()) for (const name of await readdir(from)) await linkMissing(join(from, name), join(to, name));
  if (there) return;
  await mkdir(dirname(to), { recursive: true });
  await symlink(from, to);
}

/** Arma esos archivos, o devuelve la carpeta si ya estaban armados con este mismo mapa. */
export async function buildOf(tree: string): Promise<string> {
  const map = await readFile(join(ROOT, 'public/world/manifest.json')).catch(() => '');
  const key = createHash('sha1').update(tree).update(map).digest('hex').slice(0, 12);
  const out = join(KEPT, key);
  if (await stat(out).catch(() => null)) {
    // Recién usada: es de las últimas que se borran.
    await utimes(out, new Date(), new Date());
    return out;
  }
  const folder = await mkdtemp(join(tmpdir(), 'ecuador3d-'));
  try {
    const files = execFileSync('git', ['archive', tree], { cwd: ROOT, maxBuffer: 2 ** 30 });
    execFileSync('tar', ['-x', '-C', folder], { input: files });
    await symlink(join(ROOT, 'node_modules'), join(folder, 'node_modules'));
    await linkData(folder);
    process.env.GAME_VERSION = 'prueba';
    await build({ root: folder, configFile: join(folder, 'vite.config.ts'), logLevel: 'error', plugins: [testConsole()], build: { outDir: join(folder, 'dist') } });
    await mkdir(KEPT, { recursive: true });
    await cp(join(folder, 'dist'), `${out}.new`, { recursive: true });
    await rename(`${out}.new`, out);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  await forget();
  return out;
}

/** Borra las versiones armadas más viejas. */
async function forget(): Promise<void> {
  const kept = await Promise.all((await readdir(KEPT)).map(async (name) => ({ path: join(KEPT, name), at: (await stat(join(KEPT, name))).mtimeMs })));
  for (const { path } of kept.sort((a, b) => b.at - a.at).slice(KEEP)) await rm(path, { recursive: true, force: true });
}

export interface Served {
  url: string;
  stop: () => Promise<void>;
}

export async function serve(folder: string, port: number): Promise<Served> {
  const server = await preview({ configFile: false, root: folder, logLevel: 'error', build: { outDir: '.' }, preview: { host: 'localhost', port, strictPort: true } });
  return { url: `http://localhost:${port}/`, stop: () => server.close() };
}
