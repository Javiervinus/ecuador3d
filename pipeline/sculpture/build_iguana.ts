/**
 * La iguana del Parque Seminario: config/sites/figures/iguana.json (la reparte world/scatter.ts).
 *
 *   node pipeline/sculpture/build_iguana.ts
 *
 * Se esculpe acá mirando las fotos de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16) y la 366 de
 * Arabsalam (Commons, CC BY-SA 4.0, 2015): echada, con la cabeza en alto y la cola larga en curva. Mide 1,5 m con la cola; mira a +x.
 */
import { writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { type Sdf, type Vec, ellipsoid, polygonize, reduce, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));

const body = blend(0.04, ellipsoid([-0.01, 0.062, 0], [0.24, 0.062, 0.092]), ellipsoid([0.18, 0.085, 0], [0.1, 0.066, 0.062]), limb(0.03, [[0.21, 0.105, 0], [0.31, 0.178, 0]], [0.056, 0.042]));
const head = blend(0.01,
  ellipsoid([0.345, 0.2, 0], [0.056, 0.036, 0.034]), ellipsoid([0.4, 0.19, 0], [0.04, 0.022, 0.022]),
  // Los cachetes con su escama redonda, los arcos de los ojos y la papada.
  ...[-1, 1].flatMap((s) => [ellipsoid([0.32, 0.178, 0.027 * s], [0.026, 0.026, 0.012]), ellipsoid([0.366, 0.222, 0.02 * s], [0.018, 0.01, 0.01])]),
  ellipsoid([0.3, 0.135, 0], [0.036, 0.062, 0.009]), ellipsoid([0.33, 0.125, 0], [0.026, 0.04, 0.007]));
const tail = limb(0.03, [[-0.2, 0.06, 0], [-0.42, 0.04, 0.03], [-0.66, 0.024, 0.13], [-0.88, 0.017, 0.16], [-1.08, 0.012, 0.09]], [0.055, 0.035, 0.023, 0.014, 0.006]);
const toes = (x: number, z: number, s: number): Sdf[] => [-0.45, 0.05, 0.6].map((a) => tube([x, 0.012, z * s], [x + 0.055 * Math.cos(a), 0.006, (z + 0.055 * Math.sin(a)) * s], 0.008, 0.004));
const legs = blend(0,
  ...[-1, 1].flatMap((s) => [
    limb(0.015, [[0.17, 0.08, 0.055 * s], [0.12, 0.075, 0.14 * s], [0.2, 0.018, 0.17 * s]], [0.034, 0.025, 0.014]), ...toes(0.2, 0.17, s),
    limb(0.018, [[-0.16, 0.065, 0.06 * s], [-0.05, 0.08, 0.155 * s], [-0.17, 0.018, 0.18 * s], [-0.12, 0.012, 0.2 * s]], [0.046, 0.032, 0.016, 0.012]), ...toes(-0.12, 0.2, s),
  ]));
// La cresta: púas largas en la nuca que se acortan hacia la cola.
const spikes = blend(0, ...Array.from({ length: 24 }, (_, k): Sdf => {
  const t = k / 23;
  const x = 0.325 - t * 0.66;
  const y = x > 0.2 ? 0.145 + (x - 0.2) * 0.62 : 0.122 + Math.max(0, x - 0.05) * 0.15 - Math.max(0, -x - 0.05) * 0.22;
  return tube([x, y, 0], [x - 0.026, y + 0.046 * (1 - t * 0.6), 0], 0.009, 0.002);
}));

const { position: P, normal: N, index: I } = reduce(polygonize(blend(0.006, blend(0.02, body, tail, legs), head, spikes), [-1.12, -0.02, -0.26], [0.47, 0.29, 0.26], 0.005), 1500, 0.2);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
// El tono de cada punto (rgb lineal, lo multiplica el color de cada una): lomo y cresta oscuros, vientre y papada ocres, patas
// café rojizo con las garras negras, la cabeza más clara y gris, y una variación propia.
const trunkOnly = blend(0.02, body, tail);
const rust: Vec = [0.86, 0.68, 0.48];
const tone = new Uint8Array(P.length);
for (let k = 0; k < P.length; k += 3) {
  const [x, y, z] = [P[k], P[k + 1], P[k + 2]];
  const mix = (a: Vec, b: Vec, t: number): Vec => a.map((v, c) => v + (b[c] - v) * Math.min(1, Math.max(0, t))) as Vec;
  let c = mix([0.66, 0.66, 0.6], [0.34, 0.34, 0.31], (N[k + 1] - 0.35) / 0.5);
  c = mix(c, [0.86, 0.74, 0.5], (-0.1 - N[k + 1]) / 0.5);
  if (x > 0.27) c = mix(c, y < 0.16 ? rust : [0.8, 0.8, 0.76], (x - 0.27) / 0.05);
  if (Math.abs(z) < 0.008 && spikes(x, y, z) < 0.004 && y > 0.1) c = [0.3, 0.29, 0.25];
  const out = trunkOnly(x, y, z);
  if (x < 0.27 && Math.abs(z) > 0.07) c = mix(c, rust, (out - 0.004) / 0.03);
  if (y < 0.012 && Math.abs(z) > 0.17 && out > 0.07) c = mix(c, [0.2, 0.16, 0.12], 0.6);
  const own = 1 + 0.3 * (Math.abs((Math.sin(x * 917 + y * 1531 + z * 733) * 43758.5) % 1) - 0.5);
  for (let i = 0; i < 3; i++) tone[k + i] = Math.round(255 * Math.min(1, c[i] * own));
}
const text = (a: Uint16Array | Int8Array | Uint8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/iguana.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
  tone: text(tone),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
