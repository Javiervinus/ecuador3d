/**
 * Todo lo que se revisa antes de publicar, con un solo comando:
 *
 *   npm run check:release -- [opciones]
 *
 *   --chrome 9222          puerto de un Chrome con WebGPU (`chrome --remote-debugging-port=9222`)
 *   --base origin/main     contra qué versión se compara
 *   --now rama             qué versión se prueba; sin esto, lo que hay en la carpeta, guardado o no
 *   --only fotos,juego     solo esas partes: mapa, barrios, bucles, fotos, juego, tarjeta, velocidad;
 *                          o `armar`, que solo deja listas las dos versiones
 *   --profile desktop      solo ese perfil; sin esto, teléfono y computadora
 *   --expected palacio     fotos que cambian a propósito, por el principio de su nombre
 *   --views archivo.json   qué se fotografía, y con qué luz; sin esto, tools/release/views.json
 *   --out carpeta          dónde quedan las fotos
 *   --ports 4173,4174      en qué puertos se sirven las dos versiones
 *   --seen 4173,4174       con qué puertos las ve ese Chrome, si está en otra computadora
 *
 * Arma las dos versiones como se publican, con los datos de public/world, y las abre a la vez (para la velocidad, de a una).
 * Termina con error si algo no pasa. No va en GitHub: necesita el mapa y una tarjeta gráfica. Mientras corre, que no haya
 * otra cosa usando la tarjeta.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { go, openTab, type Profile, PROFILES, runBefore, type Tab, until } from './browser.ts';
import { buildOf, type Served, serve, treeOf } from './build.ts';
import { countTrips } from './card.ts';
import { mapChanges } from './map.ts';
import { comparePhotos } from './photos.ts';
import { comparePlay } from './play.ts';
import { compareSpeed } from './speed.ts';

const { values: options } = parseArgs({
  options: {
    chrome: { type: 'string', default: '9222' },
    base: { type: 'string', default: 'origin/main' },
    now: { type: 'string' },
    only: { type: 'string' },
    profile: { type: 'string' },
    expected: { type: 'string', default: '' },
    views: { type: 'string', default: fileURLToPath(new URL('views.json', import.meta.url)) },
    out: { type: 'string', default: 'node_modules/.cache/release-photos' },
    ports: { type: 'string', default: '4173,4174' },
    seen: { type: 'string' },
  },
});

const failures: string[] = [];
const expected = options.expected.split(',').filter(Boolean);
const report = (ok: boolean, what: string, detail = ''): void => {
  console.log(`  ${ok ? '✓' : '✗'} ${what}${detail && `: ${detail}`}`);
  if (!ok) failures.push(what);
};

const LOADED = ['traffic', 'pedestrians', 'parkedCars', 'aerialways'].map((name) => `__gye.${name}()`).join(' && ');

async function enter(url: string, profile: Profile): Promise<Tab> {
  const tab = await openTab(options.chrome, profile);
  await runBefore(tab, new URL('inPage.ts', import.meta.url));
  try {
    await go(tab, `${url}?guard=off&profile=${profile}`);
    await until(tab, `document.querySelector('#loading.done') && window.__gye && ${LOADED}`, 'Entrar al juego', 90);
  } catch (err) {
    await tab.close();
    throw err;
  }
  return tab;
}

/** Abre las dos versiones, hace algo con ellas y las cierra siempre. */
async function withBoth(served: Served[], profile: Profile, job: (tabs: Tab[]) => Promise<void>): Promise<void> {
  const opened = await Promise.allSettled(served.map(({ url }) => enter(url, profile)));
  const tabs = opened.flatMap((o) => (o.status === 'fulfilled' ? [o.value] : []));
  try {
    for (const o of opened) if (o.status === 'rejected') throw o.reason;
    await job(tabs);
    const [before, now] = tabs.map(({ errors }) => new Set(errors));
    for (const error of now) if (!before.has(error)) report(false, 'error nuevo en la consola', error);
  } finally {
    await Promise.all(tabs.map((tab) => tab.close()));
  }
}

type Part = (served: Served[], profile: Profile) => Promise<void>;
const PARTS: Record<string, Part> = {
  fotos: (served, profile) =>
    withBoth(served, profile, (tabs) =>
      comparePhotos(tabs, options.views, join(options.out, profile), ({ name, problem, detail }) => {
        const meant = problem === 'cambió' && expected.some((start) => name.startsWith(start));
        report(!problem || meant, `foto ${name}`, [problem, meant && 'a propósito', detail].filter(Boolean).join(', '));
      }),
    ),
  juego: (served, profile) => withBoth(served, profile, (tabs) => comparePlay(tabs, ({ step, problems, seconds }) => report(!problems.length, `${step} (${seconds} s)`, problems.join('\n    ')))),
  tarjeta: (served, profile) =>
    withBoth(served, profile, async (tabs) => {
      const [before, now] = await Promise.all(tabs.map(countTrips));
      report(!now.problem, 'la tarjeta después de cuatro viajes', `${now.problem ? `${now.problem}, ` : ''}${now.detail} (la publicada: ${before.detail})`);
    }),
  velocidad: ([base, now], profile) =>
    compareSpeed(
      () => enter(base.url, profile),
      () => enter(now.url, profile),
      (what, slower, detail) => report(!slower, what, detail),
    ),
};

/** Los revisores que ya existían, cada uno con su propio comando. Sin parar este proceso, que sirve las dos versiones. */
async function checker(name: string, ...args: string[]): Promise<void> {
  const [code] = (await once(spawn(process.execPath, [`pipeline/checks/${name}.ts`, ...args], { stdio: 'inherit' }), 'close')) as [number | null];
  report(code === 0, name);
}

const CHECKERS = ['mapa', 'barrios', 'bucles', 'armar'];
const wanted = options.only?.split(',') ?? ['mapa', 'barrios', 'bucles', ...Object.keys(PARTS)];
const unknown = wanted.filter((part) => !CHECKERS.includes(part) && !PARTS[part]);
if (unknown.length) throw new Error(`No existe la parte ${unknown.join(', ')}. Hay: ${[...CHECKERS, ...Object.keys(PARTS)].join(', ')}`);
if (options.profile && !(options.profile in PROFILES)) throw new Error(`El perfil es ${Object.keys(PROFILES).join(' o ')}`);
const profiles = (options.profile ? [options.profile] : Object.keys(PROFILES)) as Profile[];

if (wanted.includes('mapa')) {
  const changes = await mapChanges();
  report(!changes, 'el mapa es el publicado', changes && `${changes}. Si es a propósito: npm run map:sums`);
}
if (wanted.includes('barrios')) await checker('check_districts');
const parts = wanted.filter((part) => PARTS[part]);
if (parts.length || wanted.some((part) => part === 'bucles' || part === 'armar')) {
  const served: Served[] = [];
  const ports = options.ports.split(',').map(Number);
  const seen = (options.seen ?? options.ports).split(',');
  for (const [k, ref] of [options.base, options.now].entries()) {
    const { stop } = await serve(await buildOf(await treeOf(ref)), ports[k]);
    served.push({ url: `http://localhost:${seen[k]}/`, stop });
  }
  if (wanted.includes('bucles')) await checker('check_pixel_loops', served[1].url, options.chrome);
  for (const profile of profiles) {
    for (const part of parts) {
      console.log(`\n${part}, ${PROFILES[profile].title}`);
      await PARTS[part](served, profile).catch((err: unknown) => report(false, `${part} se cortó`, String(err)));
    }
  }
  await Promise.all(served.map(({ stop }) => stop()));
}
console.log(failures.length ? `\nNo se publica: falla ${failures.join(', ')}. Las fotos están en ${options.out}` : '\nTodo pasa.');
process.exit(failures.length ? 1 : 0);
