/**
 * La huella de las casas de cada barrio (config/districts/): la misma cuadra inventada (town.ts), construida al estilo
 * de cada uno. Mira lo que dibuja el worker de lejos, de cerca y con detalle, y contra qué se choca.
 */
import { beforeAll, expect, test } from 'vitest';
import buildingsConfig from '../config/buildings.json';
import game from '../config/game.json';
import { type BuildResult, type BuildingStyle, type SetupRequest } from '../src/world/buildingWorker';
import { Buildings } from '../src/world/buildings';
import type { DistrictsConfig } from '../src/formats/districts';
import { districts, fronts } from '../src/world/districtFiles';
import { type DistrictSetup, districtSetup } from '../src/world/relief/districts';
import { partsOf } from './fingerprint';
import { reliefOver } from './relief';
import { GRID, TILE, housesAt, streetsAt } from './town';
import { type Ask, serve, startWorker } from './worker';

type Args = ConstructorParameters<typeof Buildings>;

const SHOPS = ['farmacia', 'supermercado', 'banco', 'comida', 'cafeteria', 'viveres', 'ferreteria', 'bar', 'moda', 'tecnologia', 'belleza', 'taller', 'salud', 'tienda'];
/** Su lugar en la fila decide su azar: el de un barrio nuevo es al final. */
const row = ['centro', 'urdesa', 'alborada', 'alborada-v', 'abel-gilbert', 'suburbio', 'colinas', 'guasmo', 'penas', 'sauces', 'gated'];
const styles = [...row, ...Object.keys(districts.styles).filter((id) => !row.includes(id))];
const left = (k: number): number => k * TILE;
const at = (kind: string, k: number): string => `http://localhost/${kind}/${k}.json`;

/** Los estilos del juego, cada uno dueño de un tramo entero. */
function districtsByTile(): DistrictSetup {
  const areas = styles.map((style, k) => ({ name: style, style, polygons: [{ ring: [left(k), 0, left(k + 1), 0, left(k + 1), TILE, left(k), TILE] }] }));
  const setup = districtSetup({ ...districts, areas } as unknown as DistrictsConfig, [], []);
  return { ...setup, fronts: [] };
}

/** El estilo que `Buildings` les manda a los workers al empezar. */
function setupFrom(placement: Partial<BuildingStyle>): SetupRequest {
  let sent: unknown;
  const worker = { post: (make: () => unknown[]) => ([sent] = make()) };
  const silent = { onChange() {} };
  const manifest = { chunks: { ...GRID, nx: styles.length, nz: 1 }, buildings: { url: '', chunks: [] }, shops: { kinds: SHOPS } };
  const none = { zones: [], exclude: [], excludeAreas: [], seats: [], quiet: [], blocks: null, measured: [], districts: null };
  const relief = { cfg: buildingsConfig.relief, tanks: buildingsConfig.waterTanks, photos: [] };
  const { portales } = buildingsConfig.facade;
  const args = [
    'http://localhost/', manifest, silent, silent, null, buildingsConfig, game.streaming, game.collision.gridCell, terrain, null, null, [worker],
    { ...none, relief, portales: { ...portales, polygon: [] }, ...placement },
  ];
  new Buildings(...(args as unknown as Args));
  return sent as SetupRequest;
}

const terrain = reliefOver({ x0: -TILE, z0: -TILE, x1: left(styles.length + 1), z1: TILE * 2 });
let ask: Ask;

beforeAll(async () => {
  ask = await startWorker(() => import('../src/world/buildingWorker'));
  serve(Object.fromEntries(styles.flatMap((_, k) => [[at('houses', k), seated(k)], [at('streets', k), streetsAt(left(k), 0)]])));
  await ask(setupFrom({ districts: districtsByTile() }));
});

/** Cada casa apoyada en el relieve, como salen del mapa. */
function seated(k: number): ReturnType<typeof housesAt> {
  const tile = housesAt(left(k), 0);
  for (const house of tile.b) {
    const [x, z] = house[3];
    const floor = terrain.sample(x, z) - 0.4;
    house[0] += floor;
    house[1] += floor;
  }
  return tile;
}

const request = (k: number): { url: string } & Record<string, unknown> => ({
  url: at('houses', k),
  beside: [],
  streets: { roads: [at('streets', k)], walks: null, bridges: null, lamps: null, areas: [], circles: [] },
  terrain: terrain.patch(left(k), 0, TILE, 20),
});

/** Un tramo entero: lo liso, y cada celda de lejos y de cerca. */
async function everything(message: { url: string }): Promise<string> {
  const result = (await ask(message)) as BuildResult;
  const lines = partsOf(result);
  const { far, near } = result.relief!;
  for (const [level, cells] of Object.entries({ volume: far, near })) {
    for (const cell of cells) lines.push(...partsOf(await ask({ url: message.url, cell, level }), `${level} ${cell}`));
  }
  return `${lines.join('\n')}\n`;
}

test.each(styles.map((style, k) => ({ style, k })))('casas: $style', async ({ style, k }) => {
  await expect(await everything(request(k))).toMatchFileSnapshot(`golden/houses/${style}.txt`);
});

test('casas del horizonte', async () => {
  const url = at('skyline', 0);
  const tile = seated(0);
  serve({ [url]: { ...tile, c: tile.b.map(() => 0) } });
  const { parts } = (await ask({ url })) as { parts: object[] };
  await expect(`${parts.flatMap((part, k) => partsOf(part, `parte ${k}`)).join('\n')}\n`).toMatchFileSnapshot('golden/houses-far.txt');
});

test('casas que se reconocen (fronts.json)', async () => {
  // Por el estilo que siguen: aquí el lugar de cada casa en la lista es su azar.
  const real = districtSetup(districts, [...fronts].sort((a, b) => (a.style < b.style ? -1 : 1)), []);
  const url = at('fronts', 0);
  serve({ [url]: { b: real.fronts.map(({ ring }, k) => [0, 6.4, 13 + k * 7919, ring]) } });
  await ask(setupFrom({ districts: real }));
  await expect(await everything({ url })).toMatchFileSnapshot('golden/houses-known.txt');
});
