/**
 * El bronce de Vicente Rocafuerte de su plaza: config/sites/figures/rocafuerte.json (lo pone world/pavilion.ts).
 *
 *   node pipeline/sculpture/build_rocafuerte.ts
 *
 * Se esculpe acá mirando la foto de Freddy eduardo (Commons, CC BY-SA 3.0, 2013): de pie, envuelto en su capa, un
 * brazo cruzado y la otra mano en la barbilla. Va en metros de un hombre de tamaño natural y mira a +x.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { writeFileSync } from 'node:fs';
import { type Sdf, type Vec, ellipsoid, noise, polygonize, reduce, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));
const limb = (k: number, points: Vec[], radii: number[]): Sdf => blend(k, ...points.slice(1).map((p, i) => tube(points[i], p, radii[i], radii[i + 1])));
/** Aplasta una forma de adelante atrás alrededor de `x0`. */
const flat = (s: Sdf, x0: number, by: number): Sdf => (x, y, z) => s(x0 + (x - x0) / by, y, z) * by;

const feet = blend(0.01, tube([-0.02, 0.05, 0.1], [0.17, 0.035, 0.12], 0.05, 0.036), tube([0.05, 0.05, -0.1], [0.25, 0.035, -0.08], 0.05, 0.036), tube([-0.02, 0.05, 0.1], [0, 0.45, 0.09], 0.05, 0.075), tube([0.05, 0.05, -0.1], [0.05, 0.45, -0.09], 0.05, 0.075));
// La capa: cae de los hombros, se recoge a la cintura y deja ver los pies por delante.
const cloak: Sdf = (x, y, z) => {
  const body = flat(limb(0.08, [[0.0, 0.2, 0], [0.02, 0.62, 0], [0.0, 1.0, 0], [0.0, 1.3, 0]], [0.25, 0.235, 0.215, 0.2]), 0, 0.72)(x, y, z);
  const back = limb(0.05, [[-0.13, 1.42, 0.02], [-0.19, 0.9, 0.05], [-0.18, 0.1, 0.06]], [0.12, 0.13, 0.12])(x, y, z);
  // Pliegues: cruzan en diagonal del hombro a la cadera y caen rectos abajo.
  const slant = Math.sin((z * 0.75 + y * 1.15) * 27) * 0.013 * Math.min(1, Math.max(0, (y - 0.55) * 3));
  const drop = Math.sin(Math.atan2(z, x) * 9 + y * 2.5) * 0.02 * Math.min(1, Math.max(0, (1.05 - y) * 1.6));
  return (smin(body, back, 0.06) + slant + drop) * 0.72;
};
const hem = blend(0.02, tube([0.17, 0.62, -0.12], [0.1, 0.24, 0.17], 0.03, 0.045), tube([0.17, 1.0, 0.14], [0.17, 0.66, -0.16], 0.032, 0.04));
const chest = blend(0.05, flat(ellipsoid([0.02, 1.36, 0], [0.2, 0.17, 0.2]), 0.02, 0.8), tube([-0.01, 1.47, -0.17], [-0.01, 1.47, 0.17], 0.075));
const left = limb(0.02, [[-0.01, 1.46, -0.2], [0.05, 1.18, -0.27], [0.23, 1.2, -0.03], [0.22, 1.24, 0.1]], [0.078, 0.066, 0.05, 0.036]);
const right = limb(0.02, [[-0.01, 1.46, 0.2], [0.13, 1.22, 0.24], [0.17, 1.5, 0.09]], [0.078, 0.064, 0.042]);
const hand = blend(0.01, ellipsoid([0.165, 1.55, 0.075], [0.034, 0.045, 0.032]), tube([0.17, 1.57, 0.06], [0.135, 1.63, 0.03], 0.013, 0.011), tube([0.175, 1.56, 0.05], [0.15, 1.615, 0.01], 0.013, 0.011));
const collar = blend(0.02, tube([0, 1.5, 0], [0.02, 1.6, 0], 0.075, 0.062), tube([0.11, 1.4, -0.1], [0.03, 1.56, -0.08], 0.03, 0.025), tube([0.11, 1.4, 0.1], [0.03, 1.56, 0.08], 0.03, 0.025));
const face = blend(0.02, ellipsoid([0.035, 1.735, 0.005], [0.09, 0.115, 0.075]), ellipsoid([0.075, 1.665, 0.01], [0.05, 0.05, 0.045]), tube([0.115, 1.75, 0.01], [0.142, 1.71, 0.013], 0.009, 0.015), tube([0.108, 1.775, -0.035], [0.108, 1.775, 0.05], 0.012));
const hair: Sdf = (x, y, z) => ellipsoid([0.0, 1.775, 0], [0.105, 0.105, 0.092])(x, y, z) + (noise(x * 32, y * 32, z * 32) - 0.5) * 0.03;
const man = blend(0.012, feet, blend(0.03, cloak, chest, hem), left, right, hand, collar, blend(0.008, face, hair));

const { position: P, normal: N, index: I } = reduce(polygonize(man, [-0.42, -0.02, -0.42], [0.42, 1.94, 0.42], 0.0125), 5200, 0.12);
const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
const file = process.argv[2] ?? 'config/sites/figures/rocafuerte.json';
writeFileSync(file, `${JSON.stringify({
  min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
  position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
  normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
  index: text(Uint16Array.from(I)),
})}\n`);
console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos', 'alto', size[1]);
