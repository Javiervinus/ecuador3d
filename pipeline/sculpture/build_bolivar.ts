/**
 * El bronce ecuestre de Bolívar del Parque Seminario: config/sites/figures/bolivar.json (lo pone world/pavilion.ts).
 *
 *   node pipeline/sculpture/build_bolivar.ts
 *
 * Se esculpe acá mirando las fotos de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16). Va en metros de un jinete
 * de tamaño natural, con el caballo hacia +x y su costado derecho hacia +z.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { writeFileSync } from 'node:fs';
import { type Sdf, type Vec, box, ellipsoid, noise, polygonize, reduce, smax, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => {
  let d = list[0](x, y, z);
  for (let i = 1; i < list.length; i++) d = k ? smin(d, list[i](x, y, z), k) : Math.min(d, list[i](x, y, z));
  return d;
};
const rough = (s: Sdf, depth: number, size: number): Sdf => (x, y, z) => s(x, y, z) + (noise(x / size, y / size, z / size) - 0.5) * depth;
/** Una pata: sus puntos de arriba abajo y el radio en cada uno. */
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));

function horse(): Sdf {
  const trunk = blend(0.14, ellipsoid([-0.02, 1.2, 0], [0.62, 0.33, 0.3]), ellipsoid([0.46, 1.27, 0], [0.3, 0.35, 0.25]), ellipsoid([-0.54, 1.27, 0], [0.35, 0.33, 0.29]));
  const neck = blend(0.08, tube([0.56, 1.38, 0], [0.98, 1.98, 0], 0.24, 0.13), tube([0.4, 1.52, 0], [0.9, 2.06, 0], 0.13, 0.09));
  const mane = rough(tube([0.42, 1.64, 0.02], [0.96, 2.13, 0.02], 0.07, 0.05), 0.05, 0.04);
  const head = blend(0.05, tube([1.03, 2.02, 0], [1.27, 1.66, 0], 0.115, 0.07), ellipsoid([1.06, 1.88, 0], [0.12, 0.13, 0.075]), ellipsoid([1.285, 1.62, 0], [0.07, 0.085, 0.062]), tube([0.98, 2.1, 0.055], [1.0, 2.25, 0.07], 0.032, 0.006), tube([0.98, 2.1, -0.055], [1.0, 2.25, -0.07], 0.032, 0.006));
  const legs = blend(0,
    limb(0.03, [[0.48, 1.12, -0.15], [0.5, 0.64, -0.16], [0.49, 0.18, -0.16], [0.53, 0.04, -0.16]], [0.13, 0.066, 0.043, 0.066]),
    limb(0.03, [[0.52, 1.14, 0.15], [0.95, 0.98, 0.17], [0.99, 0.55, 0.17], [0.91, 0.42, 0.17]], [0.13, 0.068, 0.043, 0.064]),
    limb(0.04, [[-0.56, 1.16, 0.15], [-0.52, 0.86, 0.18], [-0.84, 0.56, 0.17], [-0.86, 0.18, 0.17], [-0.8, 0.04, 0.17]], [0.19, 0.12, 0.062, 0.045, 0.066]),
    limb(0.04, [[-0.56, 1.16, -0.15], [-0.36, 0.86, -0.18], [-0.52, 0.52, -0.17], [-0.24, 0.17, -0.17], [-0.13, 0.05, -0.17]], [0.19, 0.12, 0.062, 0.045, 0.066]));
  const tail = rough(limb(0.05, [[-0.84, 1.42, 0], [-1.0, 1.2, 0], [-1.02, 0.7, 0.02], [-0.9, 0.2, 0.03]], [0.06, 0.1, 0.1, 0.03]), 0.05, 0.045);
  return blend(0.05, blend(0.09, trunk, neck), mane, head, legs, tail);
}

function tack(): Sdf {
  const shell = ellipsoid([-0.1, 1.2, 0], [0.62, 0.37, 0.345]);
  const cut = box([-0.2, 1.24, 0], [0.36, 0.26, 0.5], 0.03);
  const cloth: Sdf = (x, y, z) => smax(shell(x, y, z), cut(x, y, z), 0.01);
  const holsters = blend(0.02, ellipsoid([0.36, 1.5, 0.22], [0.13, 0.1, 0.07]), ellipsoid([0.36, 1.5, -0.22], [0.13, 0.1, 0.07]));
  const straps = blend(0, tube([0.35, 1.72, 0.05], [1.2, 1.68, 0.075], 0.011), tube([0.35, 1.72, -0.05], [1.2, 1.68, -0.075], 0.011), tube([1.0, 2.04, 0.1], [1.26, 1.72, 0.075], 0.012), tube([1.0, 2.04, -0.1], [1.26, 1.72, -0.075], 0.012));
  return blend(0.008, cloth, holsters, straps);
}

function rider(): Sdf {
  const torso = blend(0.05, ellipsoid([-0.06, 1.62, 0], [0.18, 0.15, 0.2]), tube([-0.05, 1.68, 0], [0.0, 2.06, 0], 0.145, 0.17), tube([-0.01, 2.13, -0.17], [-0.01, 2.13, 0.17], 0.085));
  const leg = (s: number): Sdf => blend(0.02, limb(0.03, [[-0.04, 1.6, 0.13 * s], [0.32, 1.45, 0.33 * s], [0.22, 0.98, 0.37 * s]], [0.115, 0.09, 0.055]), tube([0.2, 0.95, 0.37 * s], [0.4, 0.92, 0.39 * s], 0.055, 0.035), tube([0.31, 1.42, 0.335 * s], [0.28, 1.3, 0.345 * s], 0.1, 0.075));
  const right = limb(0.02, [[-0.02, 2.12, 0.22], [-0.14, 1.84, 0.33], [-0.2, 1.62, 0.4]], [0.078, 0.06, 0.042]);
  const left = limb(0.02, [[-0.02, 2.12, -0.22], [0.08, 1.84, -0.31], [0.33, 1.74, -0.07]], [0.078, 0.06, 0.04]);
  const gold = blend(0.01, ellipsoid([-0.02, 2.17, 0.245], [0.085, 0.04, 0.075]), ellipsoid([-0.02, 2.17, -0.245], [0.085, 0.04, 0.075]), tube([0.1, 2.12, -0.15], [0.1, 1.68, 0.15], 0.03));
  // La capa cae del hombro izquierdo y por la espalda hasta la grupa.
  const cape: Sdf = (x, y, z) => {
    const v = limb(0.05, [[-0.12, 2.1, -0.06], [-0.27, 1.8, -0.06], [-0.42, 1.52, -0.08]], [0.13, 0.15, 0.17])(x, y, z);
    return (v + 0.014 * Math.sin(z * 48 + y * 6)) * 0.75;
  };
  const skirt = rough(blend(0.03, tube([-0.12, 1.64, 0.18], [-0.24, 1.36, 0.36], 0.09, 0.05), tube([-0.12, 1.64, -0.18], [-0.24, 1.36, -0.36], 0.09, 0.05)), 0.03, 0.05);
  const hat = rough(blend(0.02, ellipsoid([-0.36, 1.55, 0.45], [0.2, 0.075, 0.05]), ellipsoid([-0.46, 1.62, 0.45], [0.11, 0.06, 0.06])), 0.04, 0.04);
  const face = blend(0.02, ellipsoid([0.02, 2.42, 0.01], [0.093, 0.115, 0.078]), ellipsoid([0.07, 2.345, 0.015], [0.05, 0.05, 0.045]), tube([0.105, 2.44, 0.015], [0.128, 2.4, 0.018], 0.009, 0.015), tube([0.095, 2.465, -0.03], [0.095, 2.465, 0.06], 0.012), tube([0, 2.16, 0], [0.01, 2.32, 0.005], 0.065, 0.058));
  const hair = rough(blend(0.02, ellipsoid([-0.02, 2.47, 0.005], [0.105, 0.095, 0.09]), tube([0.05, 2.42, 0.09], [0.04, 2.36, 0.085], 0.014, 0.01), tube([0.05, 2.42, -0.075], [0.04, 2.36, -0.07], 0.014, 0.01)), 0.03, 0.03);
  return blend(0.015, torso, leg(1), leg(-1), right, left, gold, cape, skirt, hat, face, hair);
}

const statue = blend(0.012, horse(), tack(), rider());
const { position: P, normal: N, index: I } = reduce(polygonize(statue, [-1.25, -0.06, -0.62], [1.5, 2.7, 0.62], 0.016), 7400, 0.12);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/bolivar.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
