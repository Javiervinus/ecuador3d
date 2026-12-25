import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { keepAssets } from '../server/cloudflare/keepAssets.ts';

/** Un sitio que sirve solo los archivos de la última versión publicada, como Cloudflare. */
const site = 'https://juego.test/';
let folder: string;
let live: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ecuador3d-'));
  live = join(folder, 'live');
  await mkdir(live);
  vi.stubGlobal('fetch', (url: URL | string) =>
    readFile(join(live, new URL(url).pathname)).then(
      (body) => new Response(body),
      () => new Response(null, { status: 404 }),
    ),
  );
});
afterAll(() => rm(folder, { recursive: true }));

async function publish(files: string[], day: number): Promise<string[]> {
  const dist = join(folder, `dist-${day}`);
  await mkdir(join(dist, 'assets'), { recursive: true });
  await Promise.all(files.map((name) => writeFile(join(dist, 'assets', name), `contenido de ${name}`)));
  await keepAssets(site, dist, new Date(Date.UTC(2030, 0, day)));
  await rm(live, { recursive: true });
  await cp(dist, live, { recursive: true });
  return (await readdir(join(live, 'assets'))).filter((name) => name !== 'files.json').sort();
}

test('lo de la versión anterior se sirve una semana y después se va', async () => {
  expect(await publish(['index-a.js', 'igual.js'], 1)).toEqual(['igual.js', 'index-a.js']);
  expect(await publish(['index-b.js', 'igual.js'], 2)).toEqual(['igual.js', 'index-a.js', 'index-b.js']);
  expect(await (await fetch(`${site}assets/index-a.js`)).text()).toBe('contenido de index-a.js');
  // Sigue contando desde que dejó de usarse, no desde la última publicación.
  expect(await publish(['index-c.js', 'igual.js'], 8)).toEqual(['igual.js', 'index-a.js', 'index-b.js', 'index-c.js']);
  expect(await publish(['index-d.js', 'igual.js'], 9)).toEqual(['igual.js', 'index-b.js', 'index-c.js', 'index-d.js']);
});

test('un archivo que volvió ya no sobra', async () => {
  expect(await publish(['index-b.js'], 10)).toContain('index-b.js');
  expect(JSON.parse(await readFile(join(live, 'assets/files.json'), 'utf8'))['index-b.js']).toBeNull();
});
