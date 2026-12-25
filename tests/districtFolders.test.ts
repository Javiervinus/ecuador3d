/**
 * Cada carpeta de config/districts/ trae solo archivos que alguien lee: uno con otro nombre no haría nada, y nada lo diría.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { FrontsFile } from '../src/formats/districts';

const ROOT = 'config/districts';
/** Qué puede traer un barrio (docs/barrios.md). */
const KNOWN = ['style.json', 'fronts.json', 'ground.json', 'structures.json', 'plants.json', 'verge.json', 'map.json'];

/** Qué está mal en una carpeta. `styled`: los barrios que traen su estilo. */
function problems(district: string, files: string[], styled: string[], front: () => FrontsFile): string[] {
  const found = files.filter((name) => !KNOWN.includes(name)).map((name) => `${district}/${name}: nadie lo lee; en un barrio valen ${KNOWN.join(', ')}`);
  if (files.includes('style.json')) return found;
  // Sin estilo propio solo sirve para casas que se reconocen, y ellas siguen el de otro barrio.
  if (!files.includes('fronts.json')) return [...found, `${district}: falta style.json`];
  const { style } = front();
  return styled.includes(style) ? found : [...found, `${district}/fronts.json: ningún barrio tiene el estilo "${style}"`];
}

test('en la carpeta de un barrio no sobra ni falta nada', () => {
  const folders = readdirSync(ROOT).map((district) => ({ district, files: readdirSync(`${ROOT}/${district}`) }));
  const styled = folders.filter(({ files }) => files.includes('style.json')).map(({ district }) => district);
  const front = (district: string) => (): FrontsFile => JSON.parse(readFileSync(`${ROOT}/${district}/fronts.json`, 'utf8')) as FrontsFile;
  expect(styled.length).toBeGreaterThan(0);
  expect(folders.flatMap(({ district, files }) => problems(district, files, styled, front(district)))).toEqual([]);
});

test('lo que no calza se dice', () => {
  const front = (style: string) => (): FrontsFile => ({ style, houses: [] });
  expect(problems('kennedy', ['style.json', 'font.json'], [], front(''))).toEqual([
    'kennedy/font.json: nadie lo lee; en un barrio valen style.json, fronts.json, ground.json, structures.json, plants.json, verge.json, map.json',
  ]);
  expect(problems('kennedy', ['map.json'], ['centro'], front(''))).toEqual(['kennedy: falta style.json']);
  expect(problems('kennedy', ['fronts.json'], ['centro'], front('centro'))).toEqual([]);
  expect(problems('kennedy', ['fronts.json'], ['centro'], front('cntro'))).toEqual(['kennedy/fronts.json: ningún barrio tiene el estilo "cntro"']);
});
