import { defineConfig } from 'vitest/config';
import region from './config/region.json' with { type: 'json' };
import { placesIndex } from './server/placesIndex.ts';

/** Las pruebas leen el código igual que el juego: el mismo `three` y las mismas constantes que vite.config.ts. */
export default defineConfig({
  plugins: [placesIndex()],
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  define: { __IMAGERY_SOURCE__: JSON.stringify(region.imagery.urlTemplate) },
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['server/noScreen.ts'], environment: 'node' },
});
