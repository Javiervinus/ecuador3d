import { Worker } from 'node:worker_threads';
import { normalizePath, type Plugin } from 'vite';

/** Lo que contesta el worker: el índice y los archivos de los que salió. */
export interface PlacesIndex {
  json: string;
  files: string[];
}

const NAME = 'virtual:places';
const ID = `\0${NAME}`;
/** Los dos: el que se escribe en un import y el de adentro. */
const MINE = /virtual:places$/;

/** Aparte, en un worker: el código de los lugares cree que está en un navegador (server/noScreen.ts), y Vite no debe creerlo. */
const read = (root: string): Promise<PlacesIndex> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('placesIndex.worker.ts', import.meta.url), { workerData: root });
    worker.once('message', (index: PlacesIndex) => resolve(index));
    worker.once('error', reject);
  });

/**
 * `virtual:places`: lo que hace falta saber de cada lugar modelado sin bajar su archivo (src/world/places/summary.ts). Se
 * calcula al armar el juego; con el servidor de desarrollo, otra vez apenas cambia un lugar o el código que lo arma.
 */
export function placesIndex(): Plugin {
  let root = '';
  let index: Promise<PlacesIndex> | null = null;
  let sources = new Set<string>();
  return {
    name: 'places-index',
    configResolved(config) {
      root = config.root;
    },
    buildStart() {
      index = null;
    },
    resolveId: { filter: { id: MINE }, handler: () => ID },
    load: {
      filter: { id: MINE },
      async handler() {
        const { json, files } = await (index ??= read(root));
        sources = new Set(files.map(normalizePath));
        for (const file of files) this.addWatchFile(file);
        // El navegador lee antes un JSON que el mismo dato escrito como código.
        return `export default JSON.parse(${JSON.stringify(json)});`;
      },
    },
    hotUpdate({ file, modules }) {
      if (!sources.has(file)) return;
      index = null;
      const mine = this.environment.moduleGraph.getModuleById(ID);
      return mine ? [...new Set([...modules, mine])] : modules;
    },
  };
}
