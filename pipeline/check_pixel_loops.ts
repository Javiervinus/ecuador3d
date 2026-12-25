/**
 * Revisa que ningún programa de píxel del mundo tenga un bucle ni un `switch` (el porqué, en src/render/unroll.ts):
 *
 *   npm run check:loops -- <dirección del juego> [puerto de depuración de Chrome, 9222]
 *
 * Abre el juego en un Chrome con WebGPU (`chrome --remote-debugging-port=9222`), en el perfil de teléfono y en el de
 * computadora, y lee el WGSL con el que se arma cada programa: el que escribe three.js al final, no el TSL, porque
 * también cuentan los bucles que traen sus propios nodos. Solo importan los que dibujan con más de una muestra por
 * píxel. Termina con error si encuentra alguno o si vio tan pocos programas que no prueba nada.
 */
const [address, port = '9222'] = process.argv.slice(2);
if (!address) throw new Error('Falta la dirección del juego: npm run check:loops -- http://localhost:4173');

const PROFILES = [
  { name: 'teléfono', query: 'mobile', width: 402, height: 874, scale: 2 },
  { name: 'computadora', query: 'desktop', width: 1280, height: 720, scale: 1 },
];
/** Barrios que se abren: el malecón (monumentos, río, puentes) y el Suburbio (casas con volumen, locales, veredas). */
const PLACES = [
  { lat: -2.19064, lon: -79.87876 },
  { lat: -2.19613, lon: -79.91799 },
];
/** Con menos programas del mundo que estos, la página no llegó a dibujar la ciudad. */
const FEWEST = 40;
/** Segundos para entrar, y cuántos sin que aparezca un programa nuevo para dar la vista por terminada. */
const ENTER = 90;
const QUIET = 6;

interface Program {
  label: string;
  samples: number;
  code: string;
}

/** Corre en la página, antes que el juego: guarda cada programa con sus muestras. */
const listen = (): void => {
  const device = (globalThis as unknown as { GPUDevice?: { prototype: Record<string, (d: unknown) => unknown> } }).GPUDevice?.prototype;
  if (!device) return;
  const programs = ((globalThis as Record<string, unknown>).__programs = [] as Program[]);
  const codes = new WeakMap<object, string>();
  const compile = device.createShaderModule;
  device.createShaderModule = function (d) {
    const shader = compile.call(this, d) as object;
    codes.set(shader, (d as { code: string }).code);
    return shader;
  };
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const create = device[name];
    device[name] = function (d) {
      const { label = '', fragment, multisample } = d as { label?: string; fragment?: { module: object }; multisample?: { count?: number } };
      if (fragment) programs.push({ label, samples: multisample?.count ?? 1, code: codes.get(fragment.module) ?? '' });
      return create.call(this, d);
    };
  }
};

const LOOP = /\b(?:for|while|loop|switch)\s*[({]/g;
const loopsOf = (code: string): number => code.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').match(LOOP)?.length ?? 0;
const wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** Una pestaña de ese Chrome, por su protocolo de depuración. */
async function openTab(): Promise<{ send: (method: string, params?: object) => Promise<Record<string, never>>; close: () => Promise<void> }> {
  const chrome = `http://localhost:${port}/json`;
  const tab = (await (await fetch(`${chrome}/new?about:blank`, { method: 'PUT' })).json()) as { id: string; webSocketDebuggerUrl: string };
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  const waiting = new Map<number, { ok: (value: Record<string, never>) => void; fail: (why: Error) => void }>();
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(String(data)) as { id?: number; result: Record<string, never>; error?: { message: string } };
    const asked = id === undefined ? undefined : waiting.get(id);
    if (!asked) return;
    waiting.delete(id!);
    if (error) asked.fail(new Error(error.message));
    else asked.ok(result);
  };
  let last = 0;
  return {
    send: (method, params = {}) =>
      new Promise((ok, fail) => {
        waiting.set(++last, { ok, fail });
        socket.send(JSON.stringify({ id: last, method, params }));
      }),
    close: async () => {
      await fetch(`${chrome}/close/${tab.id}`);
      socket.close();
    },
  };
}

const bad = new Map<string, number>();
let thin = false;
for (const { name, query, width, height, scale } of PROFILES) {
  let seen = 0;
  for (const place of PLACES) {
    const tab = await openTab();
    const ask = async <T>(expression: string): Promise<T> => {
      const { result } = (await tab.send('Runtime.evaluate', { expression, returnByValue: true })) as unknown as { result: { value: T } };
      return result.value;
    };
    try {
      await tab.send('Page.enable');
      await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: query === 'mobile' });
      await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${String(listen)})()` });
      const url = new URL(address);
      for (const [key, value] of Object.entries({ guard: 'off', profile: query, ...place })) url.searchParams.set(key, String(value));
      await tab.send('Page.navigate', { url: url.href });
      const start = Date.now();
      let count = 0;
      let since = Infinity;
      while (Date.now() - start < ENTER * 1000 && Date.now() - since < QUIET * 1000) {
        await wait(500);
        const now = await ask<number>(`document.querySelector('#loading.done') ? (globalThis.__programs?.length ?? 0) : 0`);
        if (now !== count) [count, since] = [now, Date.now()];
      }
      const programs = (await ask<Program[] | undefined>('globalThis.__programs')) ?? [];
      const world = programs.filter((p) => p.samples > 1);
      seen += world.length;
      for (const { label, code } of world) {
        const loops = loopsOf(code);
        if (loops) bad.set(`${name}: ${label.replace(/^renderPipeline_|_\d+$/g, '')}`, loops);
      }
    } finally {
      await tab.close();
    }
  }
  thin ||= seen < FEWEST;
  console.log(`Perfil de ${name}: ${seen} programas del mundo${seen < FEWEST ? `. Son muy pocos (menos de ${FEWEST}): ¿abrió con WebGPU?` : ''}`);
}
for (const [label, loops] of bad) console.error(`  ${label}: ${loops} ${loops === 1 ? 'bucle' : 'bucles'}`);
console.log(bad.size ? 'Hay bucles en programas de píxel: escribirlos con `repeat` (src/render/unroll.ts).' : 'Ningún bucle en los programas de píxel del mundo.');
process.exit(bad.size || thin ? 1 : 0);

export {};
