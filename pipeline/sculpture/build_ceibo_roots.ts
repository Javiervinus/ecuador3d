/**
 * Las raíces tabulares de un ceibo: config/sites/figures/raices-ceibo.json (las pone world/scatter.ts).
 *
 *   node pipeline/sculpture/build_ceibo_roots.ts
 *
 * Se esculpen acá mirando la foto del Parque Seminario de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16):
 * tablas de madera que bajan del tronco en curva y se abren al llegar al césped. El centro del tronco va en el origen.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { readFileSync, writeFileSync } from 'node:fs';
import { type Sdf, noise, polygonize, reduce, smin } from './sculpt.ts';

await MeshoptSimplifier.ready;

interface Fin { turn: number; reach: number; height: number; sway: number }
const FINS = (JSON.parse(readFileSync('pipeline/plans/planting/ceibo.json', 'utf8')).fins as number[][]).map(([turn, reach, height, sway]): Fin => ({ turn, reach, height, sway }));
/** Alto del filo de una tabla a `s` m del centro del tronco, y cuánto se corre a un lado ahí. */
const ridge = (fin: Fin, s: number): number => 0.1 + fin.height * Math.max(0, 1 - s / fin.reach) ** 1.9;
const bend = (fin: Fin, s: number): number => fin.sway * Math.sin((s / fin.reach) * 3.4) * (s / fin.reach);

const roots: Sdf = (x, y, z) => {
  const r = Math.hypot(x, z);
  const around = Math.atan2(z, x);
  // El fuste, que se funde con el tronco del árbol a media altura.
  let d = r - (0.66 + 0.24 * Math.max(0, 1 - y / 2.6) ** 2);
  for (const fin of FINS) {
    const s = x * Math.cos(fin.turn) + z * Math.sin(fin.turn);
    if (s < 0) continue;
    const t = -x * Math.sin(fin.turn) + z * Math.cos(fin.turn) - bend(fin, s);
    const top = ridge(fin, s);
    const wide = 0.1 + 0.13 * Math.max(0, 1 - y / Math.max(top, 0.2)) + 0.05 * (s / fin.reach);
    d = smin(d, Math.max(Math.abs(t) - wide, (y - top) * 0.62, s - fin.reach) * 0.8, 0.16);
  }
  // Corteza: surcos a lo alto.
  return d + (noise(around * 9, y * 0.9, r * 2) - 0.5) * 0.07 + (noise(x * 5, y * 1.6, z * 5) - 0.5) * 0.05;
};

const { position: P, normal: N, index: I } = reduce(polygonize((x, y, z) => Math.max(roots(x, y, z), y - 3.3), [-4, -0.25, -4], [4, 3.36, 4], 0.075), 3600, 0.1);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/raices-ceibo.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
