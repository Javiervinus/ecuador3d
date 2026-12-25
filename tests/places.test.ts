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

/**
 * Cada lugar se arma solo, sin los demás: así su huella es suya, y sumar, quitar o cambiar de orden otro no la mueve.
 * Juntos comparten la hoja donde van pintados los letreros, y el sitio de cada uno depende de cuántos haya.
 */
const cities = game.monuments.list.map((place) => {
  const monuments = new Monuments({ ...game.monuments, list: [place] } as typeof game.monuments, geo, ground, city.waterLevel, game.render.fog as Fog);
  return { id: place.id, monuments, roots: monuments.group.children };
});

/** Todos los decimales, y también el infinito, que en JSON sería nulo. */
const exact = (value: unknown): string => digest(JSON.stringify(value, (_, v: unknown) => (v === Infinity || v === -Infinity ? String(v) : v)));

/** Una línea por pedazo de la física: dónde está, con qué se choca o se pisa y los contornos que le tocan. */
function physicsOf({ id, monuments }: (typeof cities)[number]): string[] {
  // Privada a propósito: nadie más la necesita. Se miran las piezas, no solo su contorno.
  const sites = monuments['sites'];
  const outlines = sites.map((): Record[] => []);
  for (const record of monuments.records) outlines[nearest(sites, record)].push(record);
  return sites.map((s, i) => {
    const at = `${s.x.toFixed(1)}, ${s.z.toFixed(1)}`;
    const mine = outlines[i];
    return `${id} (${at}): ${s.shapes.length} piezas ${exact([s.x, s.z, s.r, s.shapes])}, ${mine.length} contornos ${exact(mine)}`;
  });
}

/** A qué pedazo del lugar le toca un contorno: al del centro más cercano. */
function nearest(sites: readonly { x: number; z: number }[], { minX, maxX, minZ, maxZ }: Record): number {
  const away = sites.map((s) => Math.hypot(s.x - (minX + maxX) / 2, s.z - (minZ + maxZ) / 2));
  return away.indexOf(Math.min(...away));
}

test('física', async () => {
  await expect(`${cities.flatMap(physicsOf).join('\n')}\n`).toMatchFileSnapshot('golden/places-physics.txt');
});

const ready = cities.flatMap(({ roots }) => roots.filter((root) => root.children.length));
test.each(ready.map((root) => [root.name, root] as const))('desde el inicio: %s', async (name, root) => {
  await expect(fingerprint(root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

// Los que solo traen su física y se arman al acercarse. Los paraderos son una sola entrada con muchos lugares.
const arriving = cities.flatMap(({ monuments, roots }) =>
  monuments.unseen.map((task) => {
    const root = roots.find((r) => r.position.x === task.x && r.position.z === task.z)!;
    return [root.name, root, task] as const;
  }),
);
test.each(arriving)('al acercarse: %s', async (name, root, task) => {
  expect(root.children, 'otro lugar puso sus cosas en este').toHaveLength(0);
  for (const _ of task.steps());
  expect(root.children, 'no puso nada en la escena').not.toHaveLength(0);
  await expect(fingerprint(root)).toMatchFileSnapshot(`golden/places/${name}.txt`);
});

test('ninguna huella quedó sin su lugar', async () => {
  const known = new Set(cities.flatMap(({ roots }) => roots.map((root) => `${root.name}.txt`)));
  expect((await readdir(GOLDEN)).filter((file) => !known.has(file))).toEqual([]);
});
