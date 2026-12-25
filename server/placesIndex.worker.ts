import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import proj4 from 'proj4';
import { runnerImport } from 'vite';
import monuments from '../config/monuments.json' with { type: 'json' };
import region from '../config/region.json' with { type: 'json' };
import './noScreen.ts';
import type { PlacesIndex } from './placesIndex.ts';

/** El marco de la ciudad, con la misma cuenta que el mapa (pipeline/build_world.py → build_frame): el índice se arma sin él. */
function cityFrame() {
  const { projection, bbox, chunkSize: size } = region;
  const code = Number(projection.split(':')[1]);
  const proj4Text = `+proj=utm +zone=${code % 100} ${code >= 32700 ? '+south ' : ''}+datum=WGS84 +units=m +no_defs +type=crs`;
  const { forward } = proj4('EPSG:4326', proj4Text);
  const corners = [bbox.west, bbox.east].flatMap((lon) => [bbox.south, bbox.north].map((lat) => forward([lon, lat])));
  const [e, n] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
  const count = (list: number[]): number => Math.ceil((Math.max(...list) - Math.min(...list)) / size);
  const middle = (list: number[]): number => Math.round((Math.min(...list) + Math.max(...list)) / 2);
  const [nx, nz] = [count(e), count(n)];
  return { proj4: proj4Text, origin: { easting: middle(e), northing: middle(n) }, chunks: { size, nx, nz, xmin: (-nx * size) / 2, zmin: (-nz * size) / 2 } };
}

const root = workerData as string;
const ENTRY = 'src/world/places/summarize.ts';

const { module, dependencies } = await runnerImport<{ indexOf(monuments: unknown, city: unknown): Promise<string> }>(`/${ENTRY}`, {
  root,
  logLevel: 'error',
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
});
parentPort!.postMessage({ json: await module.indexOf(monuments, cityFrame()), files: [...[ENTRY, 'config/monuments.json', 'config/region.json'].map((file) => join(root, file)), ...dependencies] } satisfies PlacesIndex);
