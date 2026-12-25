import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

/** El commit del que sale la página; sin git ni `GAME_VERSION`, nada. */
function current(): string {
  if (process.env.GAME_VERSION) return process.env.GAME_VERSION;
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/**
 * Anota en la página de qué versión es (`<meta name="version">`), para que el aviso de una caída lo diga
 * (src/core/bootGuard.ts). Va en el HTML y no en el código: así un cambio que no toca el juego no le cambia el nombre a
 * sus archivos, y quien ya los tiene no los baja otra vez.
 */
export function gameVersion(): Plugin {
  return {
    name: 'game-version',
    transformIndexHtml: () => {
      const content = current();
      return content ? [{ tag: 'meta', attrs: { name: 'version', content }, injectTo: 'head' as const }] : [];
    },
  };
}
