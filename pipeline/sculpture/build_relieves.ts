/**
 * Los relieves del pedestal de Bolívar en el Parque Seminario: config/sites/figures/relieve-bolivar.json (la escena
 * larga), relieve-bolivar-oeste.json (los dos hombres que se dan la mano) y laurel.json (la corona de las esquinas).
 *
 *   node pipeline/sculpture/build_relieves.ts
 *
 * Se esculpen acá mirando las fotos 04 y 06 de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16). En metros, con el
 * fondo en z = 0 y las figuras hacia +z; los del bronce van centrados en x y con el pie en y = 0.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { writeFileSync } from 'node:fs';
import { type Sdf, type Vec, box, ellipsoid, frame, polygonize, reduce, smin, tube, within } from './sculpt.ts';

await MeshoptSimplifier.ready;

const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => list.slice(1).reduce((d, s) => (k ? smin(d, s(x, y, z), k) : Math.min(d, s(x, y, z))), list[0](x, y, z));

interface Man {
  /** Centro de los pies y alto (m); `back`: en segunda fila, casi pegado al fondo. */
  x: number;
  foot?: number;
  height: number;
  back?: boolean;
  /** Hacia dónde mira: 0 = al que mira el relieve, 90 = a la derecha, −90 = a la izquierda. */
  turn?: number;
  /** Codo y mano de cada brazo, en alturas suyas: [adelante, arriba, a su costado]; sin ellos, el brazo cae. */
  left?: [Vec, Vec];
  right?: [Vec, Vec];
  /** Casaca con faldón, túnica hasta el suelo o vestido. */
  wear?: 'coat' | 'long' | 'dress';
  hat?: 'shako' | 'brim';
  stride?: number;
}

/** Cuánto se aplastan las figuras contra el fondo. */
const FLAT = 0.5;

function man({ x, foot = 0.05, height: h, back, turn = 0, left, right, wear = 'coat', hat, stride = 0.05 }: Man): { near: number; far: number; sdf: Sdf } {
  const a = (turn * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const deep = back ? 0.018 : 0.052;
  const p = (f: number, y: number, side: number): Vec => [x + (f * s + side * c) * h, foot + y * h, (f * c - side * s) * h];
  const part = (k: number, r: number[], ...points: Vec[]): Sdf => blend(k * h, ...points.slice(1).map((q, i) => tube(p(...points[i]), p(...q), r[i] * h, r[i + 1] * h)));
  const legs = [-1, 1].map((m) => blend(0.01 * h, part(0.01, [0.05, 0.036, 0.026], [0, 0.5, 0.05 * m], [stride * m + 0.02, 0.27, 0.06 * m], [stride * m * 1.6, 0.03, 0.065 * m]), part(0, [0.027, 0.02], [stride * m * 1.6, 0.02, 0.065 * m], [stride * m * 1.6 + 0.09, 0.012, 0.075 * m])));
  const trunk = blend(0.03 * h, part(0.03, [0.085, 0.082, 0.098], [0, 0.5, 0], [0, 0.62, 0], [0.005, 0.74, 0]), part(0, [0.05, 0.05], [0, 0.79, -0.085], [0, 0.79, 0.085]));
  const skirt = wear === 'coat' ? part(0.03, [0.09, 0.085], [-0.01, 0.52, 0], [-0.045, 0.31, 0]) : part(0.03, [0.09, 0.1, wear === 'dress' ? 0.135 : 0.11], [0, 0.52, 0], [-0.01, 0.3, 0], [-0.02, wear === 'dress' ? 0.05 : 0.24, 0]);
  const arm = (m: number, bent?: [Vec, Vec]): Sdf => part(0.01, [0.038, 0.032, 0.022], [0, 0.785, 0.105 * m], bent ? [bent[0][0], bent[0][1], bent[0][2] * m] : [0.0, 0.62, 0.135 * m], bent ? [bent[1][0], bent[1][1], bent[1][2] * m] : [0.035, 0.465, 0.13 * m]);
  const hand = (m: number, bent?: [Vec, Vec]): Sdf => ellipsoid(p(...(bent ? ([bent[1][0], bent[1][1], bent[1][2] * m] as Vec) : ([0.04, 0.44, 0.13 * m] as Vec))), [0.026 * h, 0.026 * h, 0.026 * h]);
  const head = blend(0.012 * h, ellipsoid(p(0.008, 0.93, 0), [0.052 * h, 0.066 * h, 0.052 * h]), part(0, [0.034, 0.034], [0, 0.82, 0], [0.004, 0.89, 0]), part(0, [0.016, 0.012], [0.05, 0.925, 0], [0.066, 0.912, 0]), ellipsoid(p(-0.015, 0.955, 0), [0.056 * h, 0.05 * h, 0.056 * h]));
  const pieces = [blend(0.014 * h, trunk, skirt, ...(wear === 'dress' ? [] : legs)), arm(1, left), arm(-1, right), hand(1, left), hand(-1, right), head];
  if (hat === 'shako') pieces.push(part(0, [0.056, 0.064], [0, 0.99, 0], [0, 1.09, 0]));
  if (hat === 'brim') pieces.push(ellipsoid(p(0, 0.985, 0), [0.115 * h, 0.018 * h, 0.115 * h]), ellipsoid(p(0, 1.01, 0), [0.055 * h, 0.04 * h, 0.055 * h]));
  const all = blend(0.006 * h, ...pieces);
  return { near: x - h * 0.5, far: x + h * 0.5, sdf: (u, v, w) => all(u, v, (w - deep) / FLAT) * FLAT };
}

/** Los hombres sobre su fondo. Lejos de cada uno alcanza con saber a cuánto queda su caja. */
function scene(width: number, height: number, men: Man[], props: Sdf[]): Sdf {
  const list = men.map(man);
  const plate = box([0, height / 2, -0.02], [width / 2, height / 2, 0.03], 0.002);
  const floor = box([0, 0.025, 0.03], [width / 2, 0.025, 0.06], 0.006);
  return (x, y, z) => {
    let d = Math.min(plate(x, y, z), floor(x, y, z));
    for (const m of list) {
      const away = Math.max(m.near - x, x - m.far);
      if (away < d) d = Math.min(d, away > 0.02 ? away : m.sdf(x, y, z));
    }
    for (const s of props) d = Math.min(d, s(x, y, z));
    return d;
  };
}

const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
function save(name: string, sdf: Sdf, lo: Vec, hi: Vec, cell: number, triangles: number): void {
  const { position: P, normal: N, index: I } = reduce(polygonize(sdf, lo, hi, cell), triangles, 0.2);
  const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
  const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
  const file = `${process.argv[2] ?? 'config/sites/figures'}/${name}.json`;
  writeFileSync(file, `${JSON.stringify({
    min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
    position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
    normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
    index: text(Uint16Array.from(I)),
  })}\n`);
  console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
}

// La escena larga: a la izquierda los que reciben; a la derecha llega el otro grupo, y se encuentran ante la mesa.
const W = 2.7;
const at = (t: number): number => (t - 0.5) * W;
const hip: [Vec, Vec] = [[-0.05, 0.63, 0.19], [0.05, 0.54, 0.11]];
const chest: [Vec, Vec] = [[0.02, 0.61, 0.16], [0.1, 0.71, 0.0]];
const men: Man[] = [
  { x: at(0.05), height: 0.8, turn: 25, left: [[0.02, 0.61, 0.14], [0.13, 0.6, 0.09]] },
  { x: at(0.092), height: 0.82, turn: 30, back: true },
  { x: at(0.14), height: 0.82, turn: 35, right: [[0.04, 0.61, 0.14], [0.17, 0.56, 0.16]], stride: 0.07 },
  { x: at(0.18), height: 0.8, turn: 20, back: true },
  { x: at(0.24), height: 0.86, turn: 10, back: true },
  { x: at(0.315), height: 0.87, turn: 40, right: chest, stride: 0.06 },
  { x: at(0.36), height: 0.85, turn: -10, back: true, left: chest, right: chest },
  { x: at(0.445), height: 0.86, turn: -30, back: true },
  { x: at(0.51), height: 0.89, turn: -75, right: [[0.13, 0.66, 0.1], [0.3, 0.63, 0.06]], left: [[-0.05, 0.62, 0.13], [-0.02, 0.48, 0.15]], stride: 0.09 },
  { x: at(0.6), height: 0.9, turn: -60, left: hip, stride: 0.06 },
  { x: at(0.65), height: 0.85, turn: -15, back: true, hat: 'shako' },
  { x: at(0.73), height: 0.9, turn: 40, right: chest, stride: 0.08 },
  { x: at(0.78), height: 0.86, turn: -35, wear: 'dress', hat: 'brim', right: [[0.05, 0.62, 0.12], [0.12, 0.6, 0.02]] },
  { x: at(0.83), height: 0.9, turn: 15, back: true },
  { x: at(0.865), height: 0.9, turn: 170, wear: 'long' },
  { x: at(0.905), height: 0.93, turn: -10, back: true },
  { x: at(0.95), height: 0.93, turn: -50, right: [[0.03, 0.6, 0.12], [0.13, 0.56, 0.02]], left: [[0.03, 0.6, 0.12], [0.13, 0.55, 0.02]] },
];
const table = blend(0, box([at(0.405), 0.22, 0.03], [0.13, 0.17, 0.035], 0.01), box([at(0.405), 0.4, 0.035], [0.145, 0.012, 0.045], 0.006));
const chair = blend(0, box([at(0.215), 0.22, 0.03], [0.075, 0.018, 0.04], 0.006), box([at(0.215), 0.33, 0.012], [0.07, 0.07, 0.012], 0.006), ...[-1, 1].map((m) => tube([at(0.215) + 0.06 * m, 0.05, 0.055], [at(0.215) + 0.06 * m, 0.21, 0.055], 0.01)));
save('relieve-bolivar', scene(W, 1.14, men, [table, chair]), [-W / 2 - 0.02, -0.02, -0.06], [W / 2 + 0.02, 1.16, 0.15], 0.011, 4400);

// El lado oeste: el de la capa levanta el brazo derecho y el otro, con el sombrero en la mano, le da la derecha.
const hatInHand = within(frame([0.33, 0.345, 0.075], [1, 0, 0], [0, 0.2, 1]), (x, y, z) => blend(0.004, ellipsoid([0, 0, 0], [0.055, 0.01, 0.055]), ellipsoid([0, 0.015, 0], [0.03, 0.022, 0.03]))(x, y, z));
const cape = blend(0.02, tube([-0.17, 0.72, 0.075], [-0.02, 0.5, 0.085], 0.05, 0.035), tube([-0.17, 0.72, 0.03], [-0.19, 0.26, 0.04], 0.055, 0.07));
const rock = blend(0.05, ellipsoid([-0.1, 0.03, 0.03], [0.26, 0.05, 0.06]), ellipsoid([0.18, 0.02, 0.03], [0.24, 0.035, 0.06]));
const pair: Man[] = [
  { x: -0.11, foot: 0.07, height: 0.82, turn: 15, right: [[0.03, 0.84, 0.24], [0.05, 0.99, 0.32]], left: [[0.02, 0.62, 0.17], [0.05, 0.47, 0.2]], wear: 'long', stride: 0.07 },
  { x: 0.18, foot: 0.05, height: 0.78, turn: -30, right: [[0.06, 0.6, 0.16], [0.1, 0.5, 0.21]], left: [[-0.04, 0.62, 0.17], [-0.02, 0.44, 0.2]], stride: 0.09 },
];
save('relieve-bolivar-oeste', scene(0.8, 0.95, pair, [cape, rock, hatInHand]), [-0.42, -0.02, -0.06], [0.42, 0.97, 0.15], 0.0085, 2200);

// La corona de laurel: dos ramas que suben de un lazo; el centro queda en el origen.
const leaves: Sdf[] = [];
for (const side of [-1, 1]) for (let k = 0; k < 9; k++) for (const lane of [-1, 1]) {
  const a = -Math.PI / 2 + side * (0.42 + (k / 9) * 2.62);
  const [x, y] = [Math.cos(a) * 0.155, Math.sin(a) * 0.225 + 0.05];
  // Cada hoja sigue la rama hacia arriba y se abre a su lado.
  const go = Math.atan2(Math.cos(a) * 0.225 * side, -Math.sin(a) * 0.155 * side) - lane * side * 0.62;
  leaves.push(within(frame([x + Math.cos(go) * 0.035, y + Math.sin(go) * 0.035, 0.022], [Math.cos(go), Math.sin(go), 0.25], [0, 0, 1]), ellipsoid([0, 0, 0], [0.052, 0.011, 0.021])));
}
const bow = blend(0.008, ellipsoid([0, -0.2, 0.03], [0.035, 0.035, 0.026]), ...[-1, 1].flatMap((m) => [ellipsoid([0.055 * m, -0.185, 0.024], [0.05, 0.026, 0.018]), tube([0.02 * m, -0.21, 0.02], [0.1 * m, -0.29, 0.015], 0.02, 0.016), tube([0.1 * m, -0.29, 0.015], [0.18 * m, -0.24, 0.012], 0.016, 0.012)]));
save('laurel', blend(0.004, ...leaves, bow), [-0.26, -0.34, -0.012], [0.26, 0.36, 0.075], 0.0075, 1100);
