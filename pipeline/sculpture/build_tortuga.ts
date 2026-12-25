/**
 * La tortuga de la pileta del Parque Seminario: config/sites/figures/tortuga.json (la reparte world/scatter.ts).
 *
 *   node pipeline/sculpture/build_tortuga.ts
 *
 * Se esculpe acá mirando la foto 365 de Arabsalam (Commons, CC BY-SA 4.0, 2015). El caparazón mide 0,3 m; mira a +x.
 */
import { writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { type Sdf, type Vec, ellipsoid, polygonize, reduce, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));

const legs = [-1, 1].flatMap((s) => [
  limb(0.012, [[0.08, 0.03, 0.07 * s], [0.13, 0.022, 0.12 * s], [0.155, 0.012, 0.15 * s]], [0.024, 0.02, 0.012]),
  limb(0.012, [[-0.09, 0.03, 0.07 * s], [-0.14, 0.02, 0.105 * s], [-0.175, 0.012, 0.125 * s]], [0.024, 0.02, 0.012]),
]);
const dome = ellipsoid([0, 0.035, 0], [0.145, 0.07, 0.112]);
/** Las placas: una fila al medio y otra a cada lado, con su surco. */
const shell: Sdf = (x, y, z) => {
  const row = Math.abs(z) < 0.036 ? 0 : 0.5;
  const groove = Math.min(Math.abs(Math.abs(z) - 0.036), Math.abs(((x / 0.062 + row + 40.5) % 1) - 0.5) * 0.062);
  return dome(x, y, z) + (y > 0.045 ? Math.max(0, 0.005 - groove) * 0.9 : 0);
};
const brim = ellipsoid([0, 0.034, 0], [0.158, 0.014, 0.124]);
const head = blend(0.012, limb(0.012, [[0.12, 0.045, 0], [0.18, 0.075, 0]], [0.026, 0.021]), ellipsoid([0.202, 0.082, 0], [0.032, 0.02, 0.021]));
const tail = tube([-0.14, 0.03, 0], [-0.185, 0.018, 0.01], 0.012, 0.004);

const { position: P, normal: N, index: I } = reduce(polygonize(blend(0.005, blend(0.008, shell, brim), head, tail, ...legs), [-0.21, -0.05, -0.18], [0.25, 0.13, 0.18], 0.004), 800, 0.2);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/tortuga.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
