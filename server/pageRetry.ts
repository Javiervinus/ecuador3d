import { fileURLToPath } from 'node:url';
import { build, type Plugin, type Rolldown } from 'vite';

/**
 * Mete src/core/pageRetry.ts dentro del index.html publicado: vuelve a pedir el archivo principal si no llega. Va
 * antes que cualquier hoja de estilos (un guion que sigue a una espera a que baje) y después de `charset`, que
 * tiene que estar en los primeros 1024 bytes.
 */
export function pageRetry(): Plugin {
  return {
    name: 'page-retry',
    apply: 'build',
    async transformIndexHtml(html) {
      const made = (await build({
        configFile: false,
        publicDir: false,
        logLevel: 'warn',
        build: { write: false, lib: { entry: fileURLToPath(new URL('../src/core/pageRetry.ts', import.meta.url)), formats: ['iife'], name: 'pageRetry' } },
      })) as Rolldown.RolldownOutput[];
      const { code } = made[0].output[0];
      if (!html.includes('</title>')) throw new Error('page-retry: index.html no tiene <title>');
      return html.replace('</title>', () => `</title>\n    <script>${code.trim()}</script>`);
    },
  };
}
