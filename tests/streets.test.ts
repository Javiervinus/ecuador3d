/**
 * La huella de las calles: el suelo de una cuadra inventada (town.ts) como sale del worker, con las veredas que suben, lo
 * que se pisa en cada punto y la malla de los bordillos. No mira el ajuste de las calzadas a la foto (streets/fit.ts):
 * depende de cada calle del mapa.
 */
import { beforeAll, expect, test } from 'vitest';
import districts from '../config/districts.json';
import game from '../config/game.json';
import { districtSetup } from '../src/world/relief/districts';
import { Roads } from '../src/world/roads';
import { exact, partsOf } from './fingerprint';
import { reliefOver } from './relief';
import { GRID, TILE, streetsAt } from './town';
import { type Ask, serve, startWorker } from './worker';

type Args = ConstructorParameters<typeof Roads>;

/** Lado de una baldosa de vereda, en celdas de la textura. */
const CELLS = 40;

let ask: Ask;
let roads: Roads;

beforeAll(async () => {
  ask = await startWorker(() => import('../src/world/roadWorker'));
  serve({ 'http://localhost/roads/0_0.json': streetsAt(0, 0) });
  // Un worker que atiende de a uno, en orden.
  const crew = { onmessage: (() => {}) as (event: { data: object }) => void, line: Promise.resolve() };
  const post = (make: () => [{ id?: number }]): void => {
    const [message] = make();
    crew.line = crew.line.then(async () => crew.onmessage({ data: { id: message.id, ok: true, ...(await ask(message)) } }));
  };
  const manifest = {
    chunks: { ...GRID, nx: 1, nz: 1 },
    roads: { url: 'roads/{i}_{j}.json', materials: ['asphalt', 'concrete', 'paving', 'unpaved'], chunks: [[0, 0, 1]] },
  };
  const uploads = { textures: () => Promise.resolve(), line: () => null };
  const flight = { enter: () => Promise.resolve(() => {}) };
  roads = new Roads(...(['http://localhost/', manifest, game.roads, game.streaming, uploads, [Object.assign(crew, { post })], flight] as unknown as Args));
  const setup = districtSetup(districts as unknown as Parameters<typeof districtSetup>[0], []);
  // Un lugar modelado al lado de la calle: ahí la vereda no sube.
  roads.setDistricts(setup, { circles: [{ x: 300, z: 210, radius: 12 }], polygons: [], flush: [], spans: [] });
  await roads.ensure(TILE / 2, TILE / 2, TILE);
});

test('el suelo de un tramo', async () => {
  const { textures, floor, raise, spots, side } = roads.current(0, 0)!;
  const drawn = textures.map((texture) => texture.image.data);
  const lines = partsOf({ side, textura: { ...drawn }, floor, raise, spots });
  await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('golden/streets.txt');
});

test('qué se pisa y cuánto sube la vereda', async () => {
  const kinds: Record<string, number> = {};
  const edges: unknown[] = [];
  for (let x = 1; x < TILE; x += 3) {
    for (let z = 1; z < TILE; z += 3) {
      const kind = roads.surfaceAt(x, z) ?? 'nada';
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      edges.push([kind, roads.edgeAt(x, z), roads.riseAt(x, z)]);
    }
  }
  await expect(`${partsOf({ ...kinds, edges }).join('\n')}\n`).toMatchFileSnapshot('golden/streets-underfoot.txt');
});

test('los bordillos', async () => {
  const layer = roads.current(0, 0)!;
  const step = TILE / (layer.side - 2);
  const relief = reliefOver({ x0: 0, z0: 0, x1: TILE, z1: TILE });
  const lines: string[] = [];
  for (let row = 0; row + CELLS < layer.side; row += CELLS) {
    for (let col = 0; col + CELLS < layer.side; col += CELLS) {
      const [x, z] = [col * step, row * step];
      const ground = Float32Array.from({ length: (CELLS + 1) ** 2 }, (_, k) => relief.sample(x + (k % (CELLS + 1)) * step, z + Math.floor(k / (CELLS + 1)) * step));
      const mesh = await roads.curbMesh({ cells: CELLS, ground, x, z, step, x0: 0, z0: 0, size: TILE }, layer, col, row);
      if (mesh) lines.push(`${x}, ${z}: ${mesh.index.length / 3} triángulos ${exact(partsOf(mesh))}`);
    }
  }
  await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('golden/streets-curbs.txt');
});
