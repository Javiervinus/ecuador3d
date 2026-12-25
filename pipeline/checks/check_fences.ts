/**
 * Revisa los cerramientos (src/world/relief/fences.ts) de toda la ciudad, o de una parte, contra lo que se
 * dibuja y se camina: ninguno puede pisar calzada, vereda, sendero, el paso de un peatón ni un edificio vecino.
 *
 *   node pipeline/checks/check_fences.ts [parte de los tramos, 0 a 1; 0,35 si no se dice] [--real] [--only=i_j,…] [--threads=n]
 *
 * Sin `--real` todas las casas quieren cerca (la prueba más dura); con `--real`, las que dice cada barrio.
 * Las calles se comparan con las texturas que arma src/world/roadWorker.ts, que son las que se ven.
 */
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { build } from 'vite';

const OUT = new URL('../../node_modules/.cache/check-fences/', import.meta.url);

interface Report {
  counts: Record<string, number>;
  areas: Record<string, Record<string, number>>;
  /** Ejes de las cercas, para buscar cruces entre tramos: tramo, ax, az, bx, bz. */
  lines: number[];
  milliseconds: number[];
  examples: string[];
}

if (isMainThread) {
  const started = performance.now();
  await build({
    logLevel: 'warn',
    configFile: false,
    ssr: { noExternal: true },
    build: { ssr: new URL('./check_fences_chunk.ts', import.meta.url).pathname, outDir: OUT.pathname, emptyOutDir: true, minify: false, rolldownOptions: { output: { codeSplitting: false } } },
  });
  const manifest = JSON.parse(await readFile(new URL('../../public/world/manifest.json', import.meta.url), 'utf8')) as { buildings: { chunks: number[][] } };
  const share = Number(process.argv.find((a) => /^[\d.]+$/.test(a)) ?? 0.35);
  const real = process.argv.includes('--real');
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
  // Una muestra pareja: por azar estable, y los tramos con más edificios primero (así los hilos terminan juntos).
  const picked = manifest.buildings.chunks
    .filter(([i, j]) => (only ? only.includes(`${i}_${j}`) : ((i * 7919 + j * 104729) % 1000) / 1000 < share))
    .sort((a, b) => b[2] - a[2]);
  const threads = Number(process.argv.find((a) => a.startsWith('--threads='))?.slice(10) ?? Math.max(1, Math.min(8, availableParallelism() - 2)));
  let next = 0;
  const total: Report = { counts: {}, areas: {}, lines: [], milliseconds: [], examples: [] };
  await Promise.all(
    Array.from({ length: threads }, () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { real } });
      return new Promise<void>((resolve, reject) => {
        const send = (): void => worker.postMessage(next < picked.length ? picked[next++] : null);
        worker.on('error', reject);
        worker.on('exit', () => resolve());
        worker.on('message', (r: Report | 'ready') => {
          if (r !== 'ready') merge(total, r);
          send();
        });
      });
    }),
  );
  print(total, picked.length, manifest.buildings.chunks.length, (performance.now() - started) / 1000);
} else {
  const { checkChunk } = (await import(new URL('check_fences_chunk.js', OUT).href)) as typeof import('./check_fences_chunk');
  parentPort!.postMessage('ready');
  parentPort!.on('message', async (chunk: number[] | null) => {
    if (!chunk) process.exit(0);
    parentPort!.postMessage(await checkChunk(chunk[0], chunk[1], (workerData as { real: boolean }).real));
  });
}

function merge(a: Report, b: Report): void {
  const sum = (x: Record<string, number>, y: Record<string, number>): void => {
    for (const [k, v] of Object.entries(y)) x[k] = (x[k] ?? 0) + v;
  };
  sum(a.counts, b.counts);
  for (const [name, counts] of Object.entries(b.areas)) sum((a.areas[name] ??= {}), counts);
  for (const v of b.lines) a.lines.push(v);
  a.milliseconds.push(...b.milliseconds);
  if (a.examples.length < 20) a.examples.push(...b.examples);
}

/** Cruces entre cercas de tramos distintos (en un mismo tramo no se permiten). */
function crossings(lines: number[]): number {
  const cells = new Map<string, number[]>();
  let found = 0;
  const side = (o: number, x: number, z: number): number => (lines[o + 3] - lines[o + 1]) * (z - lines[o + 2]) - (lines[o + 4] - lines[o + 2]) * (x - lines[o + 1]);
  for (let o = 0; o < lines.length; o += 5) {
    const near = new Set<number>();
    for (let i = Math.floor(Math.min(lines[o + 1], lines[o + 3]) / 12); i <= Math.floor(Math.max(lines[o + 1], lines[o + 3]) / 12); i++) {
      for (let j = Math.floor(Math.min(lines[o + 2], lines[o + 4]) / 12); j <= Math.floor(Math.max(lines[o + 2], lines[o + 4]) / 12); j++) {
        const list = cells.get(`${i},${j}`) ?? [];
        for (const p of list) near.add(p);
        list.push(o);
        cells.set(`${i},${j}`, list);
      }
    }
    for (const p of near) {
      if (side(o, lines[p + 1], lines[p + 2]) * side(o, lines[p + 3], lines[p + 4]) < 0 && side(p, lines[o + 1], lines[o + 2]) * side(p, lines[o + 3], lines[o + 4]) < 0) found++;
    }
  }
  return found;
}

function print(r: Report, chunks: number, all: number, seconds: number): void {
  const c = r.counts;
  const percent = (part: number, whole: number): string => `${((100 * part) / Math.max(1, whole)).toFixed(1)} %`;
  console.log(`Tramos: ${chunks} de ${all} · casas: ${c.houses} · con cerca: ${c.fences} (${percent(c.fences, c.houses)}) · ${seconds.toFixed(0)} s`);
  const bad = Object.entries(c).filter(([k]) => k.startsWith('bad:'));
  console.log(`\nPuntos revisados: ${c.points} (las dos caras, cada 0,2 m)`);
  for (const [k, v] of bad) console.log(`  ${k.slice(4)}: ${v}`);
  console.log(`  cruces entre cercas: ${crossings(r.lines)}`);
  console.log('\nPor qué no:', Object.entries(c).filter(([k]) => k.startsWith('no:')).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.slice(3)} ${percent(v, c.houses)}`).join(' · '));
  for (const [name, a] of Object.entries(r.areas)) {
    const reasons = Object.entries(a).filter(([k]) => k.startsWith('no:')).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k.slice(3)} ${percent(v, a.houses)}`);
    console.log(`  ${name.padEnd(12)} ${String(a.houses).padStart(6)} casas · cerca ${percent(a.fences ?? 0, a.houses)} · con portón ${percent(a.cars ?? 0, a.fences ?? 0)} · de esquina ${percent(a.corners ?? 0, a.fences ?? 0)} · retiro ${((a.depth ?? 0) / (a.fences || 1)).toFixed(1)} m · ${reasons.join(' · ')}`);
  }
  const ms = r.milliseconds.sort((x, y) => x - y);
  console.log(`\nPor tramo: ${ms[ms.length >> 1].toFixed(1)} ms (mediana), ${ms[Math.floor(ms.length * 0.95)].toFixed(1)} ms (95 %), ${ms[ms.length - 1].toFixed(1)} ms (peor) · triángulos por cerca: ${(c.triangles / c.fences).toFixed(0)}`);
  for (const e of r.examples) console.log('  ', e);
  if (bad.some(([, v]) => v > 0)) process.exitCode = 1;
}
