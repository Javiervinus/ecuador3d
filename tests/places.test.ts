/**
 * La huella de cada lugar modelado y de su física. Falla si algo se movió, aunque sea un milímetro, y dice qué lugar.
 * Si el cambio es a propósito: `npm test -- -u`, y lo que cambió en tests/golden/ va en el mismo commit.
 *
 * No mira colores ni texturas de los materiales, ni los modelos que se bajan aparte (public/monuments/).
 */
import { readdir } from 'node:fs/promises';
import { expect, test } from 'vitest';
import game from '../config/game.json';
import { GeoFrame } from '../src/core/geo';
import type { Heightmap } from '../src/world/heightmap';
import { Monuments } from '../src/world/monuments';
import city from './city.json';
import { digest, fingerprint } from './fingerprint';

type Fog = ConstructorParameters<typeof Monuments>[4];
type Record = Monuments['records'][number];

const GOLDEN = new URL('golden/places/', import.meta.url);

/** Un suelo ondulado cualquiera: así lo que sale no depende del mapa, que no está en git. */
const ground = {
  sample: (x: number, z: number) => 3 + Math.sin(x * 0.01) + Math.cos(z * 0.01),
  raw: () => 3,
  grounds: undefined,
} as unknown as Heightmap;

const geo = new GeoFrame(city as ConstructorParameters<typeof GeoFrame>[0]);
const places = new Monuments(game.monuments, geo, ground, city.waterLevel, game.render.fog as Fog);
const roots = places.group.children;
/** Los que ya se ven al empezar; los demás solo traen su física y se arman al acercarse. */
const ready = roots.filter((root) => root.children.length);

// Privada a propósito: nadie más la necesita. Se miran las piezas con que se choca y se pisa, no solo su contorno.
const sites = places['sites'];
type Site = (typeof sites)[number];

/** El lugar de cada pedazo. Un lugar agrega los suyos y al final el que está en su propio punto. */
function owners(): string[] {
  const names: string[] = [];
  for (const { name, position } of roots) {
    const last = sites.findIndex((s, i) => i >= names.length && s.x === position.x && s.z === position.z);
    if (last < 0) throw new Error(`${name} no dejó su física`);
    while (names.length <= last) names.push(name);
  }
  if (names.length !== sites.length) throw new Error(`${sites.length - names.length} pedazos sin lugar`);
  return names;
}

/** El pedazo de un contorno: el más cercano de los que lo tienen entero adentro, o el más cercano si ninguno. */
function siteOf({ minX, maxX, minZ, maxZ }: Record): Site {
  const [x, z] = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  const half = Math.hypot(maxX - minX, maxZ - minZ) / 2;
  const away = (s: Site): number => Math.hypot(s.x - x, s.z - z);
  const around = sites.filter((s) => away(s) + half <= s.r);
  return (around.length ? around : sites).reduce((best, s) => (away(s) < away(best) ? s : best));
}

/** Todos los decimales, y también el infinito, que en JSON sería nulo. */
const exact = (value: unknown): string => digest(JSON.stringify(value, (_, v: unknown) => (v === Infinity || v === -Infinity ? String(v) : v)));

test('física', async () => {
  const names = owners();
  const outlines = new Map<Site, Record[]>(sites.map((s) => [s, []]));
  for (const record of places.records) outlines.get(siteOf(record))!.push(record);
  const lines = sites.map((s, i) => {
    const mine = outlines.get(s)!;
    const at = `${s.x.toFixed(1)}, ${s.z.toFixed(1)}`;
    return `${names[i]} (${at}): ${s.shapes.length} piezas ${exact([s.x, s.z, s.r, s.shapes])}, ${mine.length} contornos ${exact(mine)}`;
  });
  await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('golden/places-physics.txt');
});

test.each(ready.map((root) => [root.name, root] as const))('desde el inicio: %s', async (name, root) => {
  await expect(fingerprint(root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

// Van en el mismo orden que los lugares, y por su posición sola no se distinguen: hay lugares que comparten el punto.
let next = 0;
const arriving = places.unseen.map((task) => {
  next = roots.findIndex((r, i) => i >= next && !r.children.length && r.position.x === task.x && r.position.z === task.z) + 1;
  if (!next) throw new Error(`Nadie en ${task.x}, ${task.z}`);
  const root = roots[next - 1];
  return [root.name, root, task] as const;
});

test.each(arriving)('al acercarse: %s', async (name, root, task) => {
  expect(root.children, 'otro lugar puso sus cosas en este').toHaveLength(0);
  for (const _ of task.steps());
  expect(root.children, 'no puso nada en la escena').not.toHaveLength(0);
  await expect(fingerprint(root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

test('ninguna huella quedó sin su lugar', async () => {
  const known = new Set(roots.map((root) => `${root.name}.txt`));
  expect((await readdir(GOLDEN)).filter((file) => !known.has(file))).toEqual([]);
});
