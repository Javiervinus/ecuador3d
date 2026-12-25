/**
 * Angosta la calzada dibujada donde las fachadas no dejan vereda y guarda el resultado en public/streets
 * (ver src/world/streets/rule.ts). Hay que correrlo de nuevo si cambia public/world.
 *
 *   npm run streets [-- --dry]
 */
import { build } from 'vite';

const OUT = new URL('../../node_modules/.cache/fit-streets/', import.meta.url);
await build({
  logLevel: 'warn',
  configFile: false,
  publicDir: false,
  ssr: { noExternal: true },
  build: { ssr: new URL('./fit_streets_build.ts', import.meta.url).pathname, outDir: OUT.pathname, emptyOutDir: true, minify: false, rolldownOptions: { output: { codeSplitting: false } } },
});
await import(new URL('fit_streets_build.js', OUT).href);
