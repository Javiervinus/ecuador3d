/**
 * Lo que los barrios le dan a la ciudad: sus estilos y zonas, el estado de sus calles, lo que hay en sus veredas y qué
 * va plantado. Una línea por barrio, para que se vea cuál cambió.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import character from '../config/character.json';
import districts from '../config/districts.json';
import game from '../config/game.json';
import overheadWires from '../config/overhead-wires.json';
import { Plants } from '../src/world/grounds/plants/plants';
import { loadGrounds } from '../src/world/grounds/scene';
import { type DistrictArea, districtSetup, type Zone } from '../src/world/relief/districts';
import type { WorkerSetup } from '../src/world/roadWorker';
import { Roads } from '../src/world/roads';
import { digest, exact } from './fingerprint';
import { cityRelief } from './relief';

const golden = (name: string, lines: string[]): Promise<void> => expect(`${lines.join('\n')}\n`).toMatchFileSnapshot(`golden/districts/${name}.txt`);
const each = (title: string, values: object): string[] => Object.entries(values).map(([id, value]) => `${title} ${id}: ${exact(value)}`).sort();

/** Un cuadrado por cada zona que nombra la config: el mapa de verdad no está en git. Todos de distinto tamaño, y el orden sale de ahí. */
function zones(): Zone[] {
  const named = (districts.areas as DistrictArea[]).flatMap((area) => area.zones ?? []).map((ref) => (typeof ref === 'string' ? { name: ref } : ref));
  return named.map(({ name, kind = 'barrio', at: [x, z] = [0, 0] }: { name: string; kind?: string; at?: [number, number] }) => {
    const half = 100 + (parseInt(digest(name, kind, `${x}`), 16) % 1e6) / 1e3;
    return { name, kind, bbox: [x - half, z - half, x + half, z + half], rings: [[x - half, z - half, x + half, z - half, x + half, z + half, x - half, z + half]] };
  });
}

const setup = districtSetup(districts as unknown as Parameters<typeof districtSetup>[0], zones());

test('las casas', () =>
  golden('houses', [
    ...each('estilo', setup.styles),
    ...setup.areas.map((area) => `zona ${area.name} (${area.style}): ${exact(area)}`),
    ...setup.fronts.map((front) => `casa que se reconoce ${exact(front)}`).sort(),
    ...each('de toda la ciudad', { fallback: setup.fallback, blend: setup.blend, reach: setup.reach, wall: setup.wall, paint: setup.paint }),
  ]));

test('las calles y las veredas', () => {
  const sent: WorkerSetup[] = [];
  const crew = [{ post: (make: () => [WorkerSetup]) => void sent.push(make()[0]) }];
  const manifest = { chunks: { size: 500, nx: 1, nz: 1, xmin: 0, zmin: 0 } };
  const roads = new Roads(...(['http://localhost/', manifest, game.roads, game.streaming, {}, crew, {}] as unknown as ConstructorParameters<typeof Roads>));
  roads.setDistricts(setup, { circles: [], polygons: [], flush: [], spans: [] });
  const [{ config, clutter, raise, verge }] = sent;
  const { districts: looks, ...streets } = config;
  const { districts: shares, ...sidewalks } = clutter;
  return golden('streets', [
    ...each('calles', looks),
    ...each('veredas', shares),
    ...each('cables', overheadWires.districts),
    ...each('vendedores', character.vendors.districts),
    ...each('afiches', character.posters.districts),
    ...each('parterre', { beds: verge.beds, paint: verge.paint }),
    ...each('de toda la ciudad', { streets, clutter: sidewalks, raise }),
  ]);
});

test('los suelos propios, en orden', () => golden('grounds', loadGrounds().zones.map((zone) => zone.name)));

// Su lugar en la lista es el azar de cada planta: con otro orden de archivos la ciudad se planta distinta.
test('las plantas, en orden', async () => {
  globalThis.fetch = (url) => Promise.resolve(new Response(readFileSync(`.${new URL(String(url), 'http://localhost/').pathname}`)));
  const job = await new Promise<{ plants: Record<string, Float32Array> }>((resolve) => {
    globalThis.Worker = class { postMessage = resolve; } as unknown as typeof Worker;
    new Plants(cityRelief(), {} as never);
  });
  return golden('plants', Object.entries(job.plants).map(([id, rows]) => `${id}: ${rows.length / 6} ${digest(rows)}`));
});
