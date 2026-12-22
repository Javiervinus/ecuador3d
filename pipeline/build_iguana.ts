/**
 * La iguana del Parque Seminario: config/sites/figures/iguana.json (la reparte world/animals.ts).
 *
 *   node pipeline/build_iguana.ts
 *
 * Se esculpe acá mirando las fotos de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16): echada, con la cabeza
 * en alto y la cola larga en curva. Mide 1,5 m con la cola; mira a +x.
 */
import { writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { type Sdf, type Vec, ellipsoid, polygonize, reduce, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));

const body = blend(0.04, ellipsoid([0, 0.075, 0], [0.24, 0.07, 0.085]), ellipsoid([0.19, 0.1, 0], [0.1, 0.06, 0.055]), limb(0.03, [[0.22, 0.12, 0], [0.32, 0.19, 0]], [0.05, 0.036]));
const head = blend(0.012, ellipsoid([0.355, 0.205, 0], [0.058, 0.034, 0.031]), ellipsoid([0.405, 0.193, 0], [0.035, 0.021, 0.021]), ellipsoid([0.325, 0.165, 0], [0.034, 0.045, 0.011]));
const tail = limb(0.03, [[-0.2, 0.07, 0], [-0.42, 0.045, 0.03], [-0.66, 0.026, 0.13], [-0.88, 0.018, 0.16], [-1.08, 0.012, 0.09]], [0.055, 0.034, 0.022, 0.014, 0.006]);
const legs = blend(0,
  ...[-1, 1].flatMap((s) => [
    limb(0.015, [[0.17, 0.085, 0.055 * s], [0.13, 0.085, 0.135 * s], [0.2, 0.02, 0.165 * s], [0.265, 0.012, 0.175 * s]], [0.028, 0.02, 0.014, 0.012]),
    limb(0.018, [[-0.16, 0.075, 0.06 * s], [-0.06, 0.09, 0.15 * s], [-0.17, 0.02, 0.175 * s], [-0.08, 0.012, 0.215 * s]], [0.04, 0.026, 0.015, 0.012]),
  ]));
// La cresta: púas del cuello a la cola.
const spikes = blend(0, ...Array.from({ length: 17 }, (_, k): Sdf => {
  const t = k / 16;
  const x = 0.29 - t * 0.57;
  const y = x > 0.2 ? 0.14 + (x - 0.2) * 0.75 : 0.135 - Math.max(0, -x - 0.05) * 0.2;
  return tube([x, y, 0], [x - 0.022, y + 0.036 * (1 - t * 0.5), 0], 0.008, 0.002);
}));

const { position: P, normal: N, index: I } = reduce(polygonize(blend(0.006, blend(0.02, body, tail, legs), head, spikes), [-1.12, -0.02, -0.26], [0.47, 0.29, 0.26], 0.006), 900, 0.2);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/iguana.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
