/** Los archivos de los lugares viajan aparte: ninguno, por chico que sea, va en lo que se baja para abrir. */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

test('uno nuevo no suma al primer archivo más que su dirección', async () => {
  const { output } = (await build({
    root,
    configFile: false,
    logLevel: 'error',
    publicDir: false,
    build: { write: false, rolldownOptions: { input: 'src/world/places/files.ts', preserveEntrySignatures: 'strict' } },
  })) as Rolldown.RolldownOutput;
  const chunks = output.filter((it) => it.type === 'chunk');
  const apart = output.filter((it) => it.type === 'asset').map(({ source }) => source.toString());
  const folders = await Promise.all(['sites', 'streets', 'houses'].map(async (folder) => (await readdir(`${root}config/${folder}`)).filter((name) => name.endsWith('.json')).map((name) => `${root}config/${folder}/${name}`)));
  const files = await Promise.all(folders.flat().map((path) => readFile(path, 'utf8')));
  expect(apart.sort()).toEqual(files.sort());
  expect(chunks).toHaveLength(1);
  expect(chunks[0].code).not.toContain('data:application/json');
});
