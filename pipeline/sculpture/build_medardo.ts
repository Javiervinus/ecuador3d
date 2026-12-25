/**
 * El bronce de Medardo Ángel Silva sentado en su banca, en la vereda de Chile: config/sites/figures/medardo.json.
 *
 *   node pipeline/sculpture/build_medardo.ts
 *
 * Se esculpe acá mirando la foto de SantosJD (Commons, CC BY-SA 4.0, 2024): terno, lentes redondos, una pierna sobre
 * la otra y un libro abierto en las manos. En metros, mira a +x, con el asiento a 0,45 m.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { writeFileSync } from 'node:fs';
import { type Sdf, type Vec, box, ellipsoid, frame, noise, polygonize, reduce, smin, step, table, tube, within } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));
const flat = (s: Sdf, x0: number, by: number): Sdf => (x, y, z) => s(x0 + (x - x0) / by, y, z) * by;
/** Arrugas de tela que cruzan la pieza. */
const folds = (s: Sdf, deep: number, a: Vec): Sdf => (x, y, z) => s(x, y, z) + Math.sin(x * a[0] + y * a[1] + z * a[2] + noise(x * 9, y * 9, z * 9) * 4) * deep;

// La pierna derecha (+z) apoya en el suelo; la izquierda le cruza el tobillo por encima de la rodilla.
const planted = folds(limb(0.03, [[0.02, 0.55, 0.1], [0.42, 0.52, 0.11], [0.47, 0.3, 0.12], [0.5, 0.1, 0.13]], [0.092, 0.072, 0.062, 0.078]), 0.005, [40, 55, 10]);
const crossed = folds(limb(0.03, [[0.02, 0.56, -0.1], [0.44, 0.67, -0.2], [0.47, 0.645, 0.0], [0.47, 0.625, 0.15]], [0.095, 0.074, 0.062, 0.064]), 0.005, [45, 20, 50]);
const shoes = blend(0.012,
  ellipsoid([0.6, 0.035, 0.145], [0.135, 0.034, 0.048]), ellipsoid([0.5, 0.045, 0.132], [0.065, 0.045, 0.042]), tube([0.5, 0.09, 0.13], [0.57, 0.055, 0.138], 0.048, 0.036),
  within(frame([0.53, 0.56, 0.235], [0.9, -0.36, 0.2], [0.1, 0.45, -0.88]), blend(0.012, ellipsoid([0.04, 0, 0], [0.135, 0.034, 0.05]), ellipsoid([-0.075, 0.004, 0], [0.065, 0.042, 0.042]))), tube([0.47, 0.625, 0.15], [0.48, 0.6, 0.22], 0.045, 0.045));
const hips = ellipsoid([0.0, 0.55, 0], [0.17, 0.115, 0.2]);
const trunk = flat(limb(0.06, [[0.0, 0.6, 0], [0.01, 0.82, 0], [0.05, 0.98, 0]], [0.18, 0.172, 0.168]), 0.0, 0.74);
const shoulders = limb(0.03, [[0.05, 1.05, -0.165], [0.045, 1.07, 0], [0.05, 1.05, 0.165]], [0.072, 0.085, 0.072]);
// El saco va abierto sobre el chaleco, con las solapas en relieve, y cae a los lados de la cadera.
const coat = folds(flat(limb(0.06, [[-0.03, 0.42, 0], [-0.01, 0.62, 0], [0.01, 0.82, 0], [0.05, 0.98, 0]], [0.235, 0.205, 0.192, 0.186]), 0, 0.74), 0.0035, [14, 26, 30]);
const jacket: Sdf = (x, y, z) => {
  const open = table([[0.45, 0.15], [0.7, 0.085], [0.84, 0.07], [1.1, 0.03]], y)[0];
  const edge = Math.abs(z) - open;
  const lapel = step(0.79, 0.81, y) * step(0.055, 0.045, edge - (y - 0.8) * 0.06) * (x > 0 ? 0.011 : 0);
  return Math.max(coat(x, y, z) - lapel, x > 0 ? -edge * 0.8 : -1, 0.462 - y) * 0.85;
};
const tie = blend(0.004, tube([0.135, 1.05, 0], [0.175, 0.86, 0], 0.012, 0.017), ellipsoid([0.13, 1.065, 0], [0.018, 0.02, 0.018]));
const right = folds(limb(0.02, [[0.045, 1.04, 0.205], [0.06, 0.8, 0.265], [0.29, 0.79, 0.09]], [0.07, 0.058, 0.044]), 0.005, [30, 60, 20]);
const left = folds(limb(0.02, [[0.045, 1.04, -0.205], [0.1, 0.8, -0.265], [0.33, 0.755, -0.14]], [0.07, 0.058, 0.044]), 0.005, [30, 60, -20]);
const fingers = (a: Vec, d: Vec, across: Vec): Sdf => blend(0.006, ellipsoid(a, [0.045, 0.024, 0.036]), ...[-1.5, -0.5, 0.5, 1.5].map((k) => {
  const p: Vec = [a[0] + across[0] * k, a[1] + across[1] * k, a[2] + across[2] * k];
  return tube(p, [p[0] + d[0], p[1] + d[1], p[2] + d[2]], 0.011, 0.008);
}));
const hands = blend(0, fingers([0.335, 0.805, 0.06], [0.055, 0.006, -0.03], [0.008, 0, 0.017]), fingers([0.38, 0.765, -0.12], [0.06, 0.012, 0.035], [-0.008, 0, 0.018]));
// El libro abierto, inclinado hacia la cara.
const page = (side: number): Sdf => within(frame([0.43, 0.812, -0.06], [0.93, 0.36, 0], [-0.36, 0.93, 0]), (x, y, z) => box([0, 0.012, side * 0.075], [0.103, 0.009, 0.073], 0.003)(x, y - Math.sin(Math.min(1, Math.abs(z) / 0.15) * Math.PI) * 0.016, z));
const book = blend(0, page(1), page(-1));
const neck = limb(0.02, [[0.045, 1.08, 0], [0.085, 1.2, 0]], [0.066, 0.056]);
const collar = blend(0.01, tube([0.135, 1.075, 0.03], [0.04, 1.135, 0.058], 0.018), tube([0.135, 1.075, -0.03], [0.04, 1.135, -0.058], 0.018));
// La cabeza, agachada hacia el libro.
const look = frame([0.115, 1.262, 0], [0.88, -0.47, 0], [0.47, 0.88, 0]);
const face = blend(0.018,
  ellipsoid([0.0, 0.0, 0], [0.092, 0.115, 0.074]), ellipsoid([0.035, -0.07, 0], [0.052, 0.045, 0.045]),
  tube([0.086, 0.02, 0], [0.112, -0.022, 0], 0.009, 0.014), tube([0.08, 0.036, -0.034], [0.08, 0.036, 0.034], 0.012),
  ellipsoid([0.078, -0.052, 0], [0.014, 0.008, 0.024]), ellipsoid([-0.005, -0.005, 0.076], [0.018, 0.028, 0.01]), ellipsoid([-0.005, -0.005, -0.076], [0.018, 0.028, 0.01]));
const lens = (z0: number): Sdf => (x, y, z) => Math.hypot(Math.hypot(y - 0.012, z - z0) - 0.022, x - 0.099) - 0.0055;
const glasses = blend(0, lens(0.031), lens(-0.031), tube([0.1, 0.014, -0.01], [0.1, 0.014, 0.01], 0.005), tube([0.095, 0.016, 0.052], [0, 0.012, 0.079], 0.005), tube([0.095, 0.016, -0.052], [0, 0.012, -0.079], 0.005));
// Peinado hacia atrás, alto y en mechones.
const hair: Sdf = (x, y, z) => blend(0.03, ellipsoid([-0.03, 0.06, 0], [0.108, 0.088, 0.09]), ellipsoid([0.02, 0.1, 0], [0.055, 0.04, 0.07]), ellipsoid([-0.06, -0.01, 0], [0.06, 0.075, 0.078]))(x, y, z) + Math.sin(z * 150 + noise(x * 22, y * 22, z * 22) * 7) * 0.0045;
const head = within(look, blend(0, blend(0.006, face, hair), glasses));

const suit = blend(0.025, hips, folds(blend(0.03, trunk, shoulders), 0.003, [20, 34, 12]));
const man = blend(0, blend(0.012, suit, planted, right, left, neck), blend(0.006, crossed, shoes), blend(0.004, jacket, tie, collar), hands, book, head);

const [detail, triangles] = [0.009, 7000];
const { position: P, normal: N, index: I } = reduce(polygonize(man, [-0.24, -0.02, -0.38], [0.78, 1.46, 0.38], detail), triangles, 0.12);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/medardo.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos', 'alto', size[1]);
