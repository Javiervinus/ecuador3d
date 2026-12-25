import { defineConfig } from 'vite';
import region from './config/region.json';
import { gameVersion } from './server/gameVersion';
import { mapLinkResolver } from './server/mapLinkResolver';
import { packWorld } from './server/packWorld';
import { pageRetry } from './server/pageRetry';
import { placesIndex } from './server/placesIndex';
import { plainPairs } from './server/plainPairs';
import { shareMeta } from './server/shareMeta';
import { tileProxy } from './server/tileProxy';

export default defineConfig({
  plugins: [placesIndex(), mapLinkResolver(), tileProxy(), shareMeta(), gameVersion(), pageRetry(), packWorld(), plainPairs()],
  worker: { plugins: () => [plainPairs()] },
  // Los complementos de three.js importan 'three'; una sola copia de sus clases: la del renderer de WebGPU.
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  // .wrangler (lo que deja `npm run deploy`) no es parte del proyecto en desarrollo.
  server: { watch: { ignored: ['**/.wrangler/**', '**/pipeline/.cache/**', '**/.agents/**'] } },
  optimizeDeps: { entries: ['index.html'] },
  // Publicado (hosting estático, sin el proxy de este servidor), el navegador pide los tiles
  // directo a la fuente: la misma plantilla que usan el pipeline y el proxy.
  define: { __IMAGERY_SOURCE__: JSON.stringify(region.imagery.urlTemplate) },
});
