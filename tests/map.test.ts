import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { mapChanges } from '../tools/release/map.ts';

let folder: string;
let map: string;
let sums: string;
const sum = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ecuador3d-'));
  map = join(folder, 'world/');
  sums = join(folder, 'map.sums');
  await mkdir(join(map, 'roads'), { recursive: true });
  await writeFile(join(map, 'map.json'), 'mapa');
  await writeFile(join(map, 'roads/0_0.json'), 'calles');
});
afterAll(() => rm(folder, { recursive: true }));

test('el mapa de siempre no tiene cambios', async () => {
  await writeFile(sums, `${sum('mapa')} map.json\n${sum('calles')} roads/0_0.json\n`);
  expect(await mapChanges(map, sums)).toBe('');
});

test('dice qué cambió, qué sobra y qué falta', async () => {
  await writeFile(sums, `${sum('otro')} map.json\n${sum('techos')} buildings/0_0.json\n`);
  expect(await mapChanges(map, sums)).toBe('1 distintos (map.json) · 1 de más (roads/0_0.json) · 1 que faltan (buildings/0_0.json)');
});
