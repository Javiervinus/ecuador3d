/**
 * Un prócer de uniforme, de bronce: sobre un cuerpo puesto en pose (pose.ts) se esculpen casaca, faja, charreteras,
 * cuello alto, puños, botas, capa, sable y sombrero. En metros de persona; la escala de la estatua se da después.
 */
import { type Body } from './pose.ts';
import { Matrix4 } from 'three';
import { type Frame, type Sdf, Shell, type Vec, add, box, clamp, cross, ellipsoid, frame, into, join, lerp, mix, noise, out, outer, refine, rope, smax, smin, step, table, tube, unit, within } from './sculpt.ts';

export interface Dress {
  id: string;
  /** Cuánto más alto que el modelo; la pose va en la medida del modelo. */
  tall: number;
  /** `spread`: cuánto se abre abajo a su izquierda y a su derecha (m), para que asome a los lados del cuerpo. */
  cape: { from: number; to: number; hem: number[][]; flare: number; folds: number; depth: number; spread: [number, number] };
  hair: { line: number; temple: number; thick: number; curl: number; burns: number };
  face: { narrow: number; hollow: number; nose: number; age: number };
  hat: boolean;
}
export interface Sculpted { cloth: Sdf; head: Sdf; hands: { R: Sdf; L: Sdf }; at: { R: Vec; L: Vec; head: Vec } }

const axes = (m: Matrix4): Frame => {
  const e = m.elements;
  return { o: [e[12], e[13], e[14]], x: unit([e[0], e[1], e[2]]), y: unit([e[4], e[5], e[6]]), z: unit([e[8], e[9], e[10]]) };
};
const near = (c: Vec, r: number, s: Sdf): Sdf => (x, y, z) => {
  const o = Math.hypot(x - c[0], y - c[1], z - c[2]) - r;
  return o > 0.05 ? o : s(x, y, z);
};
const bell = (v: number, w: number): number => Math.exp(-(v * v) / (w * w));
/** Rama bordada: 0 en el paño, 1 en lo alto del bordado. `u` de costado, `v` a lo largo. */
function sprig(u: number, v: number, size = 1): number {
  const s = 0.036 * size;
  let best = bell(u - 0.004 * Math.sin(v / s), 0.0028 * size) * 0.7;
  for (const side of [1, -1]) {
    const k = Math.round(v / s - side * 0.25);
    const [a, b] = [u * side - 0.017 * size, v - (k + side * 0.25) * s - 0.006 * size];
    const [p, q] = [a * 0.72 + b * 0.69, b * 0.72 - a * 0.69];
    best = Math.max(best, clamp(1.35 - Math.hypot(p / (0.019 * size), q / (0.0062 * size)) * 1.1));
  }
  return best;
}
/** Dónde toca la función quien llega desde `from` yendo hacia `dir`. */
export function touch(s: Sdf, from: Vec, dir: Vec, lift = 0): Vec {
  const d = unit(dir);
  let p = from;
  for (let k = 0; k < 60; k++) {
    const g = s(...p) - lift;
    if (g < 0.0008) break;
    p = add(p, d, g * 0.8);
  }
  return p;
}

export function dress(body: Body, calm: Body, spec: Dress): Sculpted {
  const skin = ({ skin: s, head }: Body): Shell => new Shell(refine(join([s, head]), 2));
  const [flesh, still, skull] = [skin(body), skin(calm), new Shell(refine(outer(body.head), 2))];
  const chest = axes(body.frame('Spine2'));
  const arms = (['R', 'L'] as const).map((side) => {
    const [a, b, c] = [body.at(`${side} UpperArm`), body.at(`${side} Forearm`), body.at(`${side} Hand`)];
    const back = unit(add(b, c, -1));
    return { side, sign: side === 'R' ? 1 : -1, a, b, c, back, upper: unit(add(b, a, -1)), long: Math.hypot(...add(b, a, -1)), cuff: frame(c, back, cross(back, side === 'R' ? [0, 0, 1] : [0, 0, -1])) };
  });
  const legs = (['R', 'L'] as const).map((side) => {
    const [hip, knee, ankle, toe] = ['Thigh', 'Calf', 'Foot', 'Toe0'].map((n) => body.at(`${side} ${n}`));
    return { hip, knee, ankle, foot: frame([ankle[0], 0, ankle[2]], [toe[0] - ankle[0], 0, toe[2] - ankle[2]], [0, 1, 0]) };
  });

  const boots = legs.map(({ knee, ankle, foot }): Sdf => {
    const toe = ellipsoid([0.112, 0.03, 0], [0.09, 0.043, 0.049]);
    const heel = ellipsoid([-0.03, 0.045, 0], [0.052, 0.06, 0.041]);
    const instep = tube([0.0, 0.1, 0], [0.09, 0.045, 0], 0.047, 0.04);
    const strap = tube([0.055, 0.1, 0], [-0.055, 0.052, 0], 0.012);
    const upper = (x: number, y: number, z: number): number => smin(smin(toe(x, y, z), instep(x, y, z), 0.03), heel(x, y, z), 0.03);
    const shoe: Sdf = (x, y, z) => {
      const u = upper(x, y, z);
      const sole = Math.max(upper(x, 0.028, z) - 0.007, y - 0.016, -y);
      // Correa y espuela sobre el empeine.
      const line = Math.abs((x - 0.03) * 0.42 - (y - 0.085) * 0.9) - 0.009;
      const band = Math.max(u - 0.0055, line);
      return Math.min(smax(u, -y, 0.004), sole, band, near([-0.075, 0.06, 0], 0.05, tube([-0.06, 0.055, 0], [-0.105, 0.05, 0], 0.007, 0.004))(x, y, z), strap(x, y, z) + 0.02);
    };
    const shaft = tube(knee, ankle, 0.066, 0.05);
    return (x, y, z) => {
      const s = shaft(x, y, z);
      if (s > 0.2) return s - 0.08;
      const p = into(foot, x, y, z);
      const front = p[0] - (into(foot, ...knee)[0] * clamp(y / 0.5));
      const top = 0.605 + front * 0.35;
      const wrinkle = 0.0045 * bell(y - 0.165, 0.045) * Math.sin(y * 230 + 3 * noise(x * 14, y * 9, z * 14)) + 0.004 * bell(y - 0.47, 0.09) * noise(x * 16, y * 38, z * 16);
      const leg = Math.max(s - 0.035, flesh.distance(x, y, z, 0.3) - 0.017 - wrinkle - 0.006 * step(0.05, 0, top - y) - 0.004 * step(0.014, 0.006, Math.abs(top - y - 0.008)), y - top, 0.07 - y);
      return smin(leg, shoe(...p), 0.018);
    };
  });

  const sleeve = arms.map(({ a, b, c, cuff, long }): Sdf => {
    const upper = tube(a, b, 0.074, 0.064);
    const fore = tube(b, c, 0.064, 0.05);
    const middle: Vec = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    return near(middle, 0.33, (x, y, z) => {
      const f = into(cuff, x, y, z);
      const elbow = Math.hypot(x - b[0], y - b[1], z - b[2]);
      const high = Math.hypot(x - a[0], y - a[1], z - a[2]);
      const fold = 0.0075 * bell(elbow, 0.12) * Math.sin(high * 100 + 5 * noise(x * 9, y * 9, z * 9)) + 0.006 * noise(x * 13 + 7, y * 22, z * 13) + 0.004 * bell(high - long * 0.55, 0.08) * Math.sin(high * 90 + x * 40);
      const cloth = smin(upper(x, y, z), fore(x, y, z), 0.03) - fold;
      // Puño: ancho, con ribete y rama.
      const r = Math.hypot(f[1], f[2] * 0.94);
      const w = 0.054 + 0.16 * f[0];
      const turn = Math.atan2(f[2], f[1]);
      const trim = 0.003 * (bell(f[0] - 0.098, 0.004) + bell(f[0] - 0.016, 0.004) + bell(f[0] - 0.09, 0.0025)) + 0.0035 * sprig((f[0] - 0.056) * 1.15, turn * 0.06, 0.9);
      const wide = smax(r - w - trim, Math.abs(f[0] - 0.056) - 0.05, 0.006);
      return Math.min(smax(cloth, -f[0], 0.01), wide);
    });
  });

  /** Peto: solapas bordadas con botones, al frente de la casaca. */
  const plastron = (c: Vec): number => {
    if (c[0] < 0) return 0;
    const [v, s] = [c[1], Math.abs(c[2])];
    if (v < -0.27 || v > 0.15 || s > 0.17) return 0;
    const w = lerp(0.07, 0.128, clamp((v + 0.24) / 0.34));
    const top = 0.112 - s * 0.12;
    const inside = Math.min(w - s, top - v);
    const cord = bell(inside, 0.0045) * (0.0055 + 0.0018 * Math.sin((v + s) * 420));
    const tooth = 0.004 * bell(inside - 0.012 - 0.003 * Math.cos((v * 1.2 + s) * 330), 0.0035);
    const k = Math.round(v / 0.052);
    const button = 0.008 * clamp(1 - (((s - w + 0.021) ** 2 + (v - k * 0.052) ** 2) / 0.0085 ** 2)) ** 0.5;
    const placket = 0.003 * bell(s - 0.014, 0.0035);
    return 0.004 * step(-0.002, 0.004, inside) + (inside > -0.02 ? cord + tooth * +(inside > 0) + (inside > 0.004 ? button + placket + 0.0048 * sprig(s - 0.052, v, 1.25) : 0) : 0);
  };
  // El calzón, tirante: por encima de lo que el cuerpo marca.
  const [hipR, hipL] = legs.map((l) => tube(add(l.hip, [0.022, -0.02, 0]), mix(l.hip, l.knee, 0.55), 0.094, 0.07));
  const belly = ellipsoid([-0.005, 0.925, (legs[0].hip[2] + legs[1].hip[2]) / 2], [0.143, 0.16, 0.165]);
  const seat: Sdf = (x, y, z) => smin(smin(hipR(x, y, z), hipL(x, y, z), 0.05), belly(x, y, z), 0.05);
  const waist = 1.075;
  const mid = (legs[0].hip[2] + legs[1].hip[2]) / 2;
  const collarAt = out(chest, [0.012, 0.128, 0]);
  const neck = frame(collarAt, add(chest.x, [0, 0.06, 0]), add(chest.y, chest.x, 0.13));

  const trunk = (skin: Shell, withArms: boolean): Sdf => (x, y, z) => {
    const d = skin.distance(x, y, z, 0.35);
    if (d > 0.2) return d - 0.06;
    const c = into(chest, x, y, z);
    const n = into(neck, x, y, z);
    let arm = 0;
    if (withArms) for (const { a, upper, long, b, c: hand } of arms) {
      const t = ((x - a[0]) * upper[0] + (y - a[1]) * upper[1] + (z - a[2]) * upper[2]) / long;
      const off = Math.hypot(x - a[0] - upper[0] * t * long, y - a[1] - upper[1] * t * long, z - a[2] - upper[2] * t * long);
      arm = Math.max(arm, step(0.13, 0.09, off) * step(0.05, 0.4, t) * +(t < 1.2), step(0.13, 0.1, tube(b, hand, 0)(x, y, z)), step(0.3, 0.2, Math.hypot(x - hand[0], y - hand[1], z - hand[2])) * +(Math.hypot(x - hand[0], y - hand[1], z - hand[2]) < 0.16 && d < tube(b, hand, 0.03)(x, y, z)));
    }
    const pec = 0.007 * bell(c[1] + 0.02, 0.1) * step(0.02, 0.1, c[0]);
    const drag = 0.0055 * noise(x * 12, y * 7 + z * 16, z * 9) * (1 - step(0.05, 0.1, c[0]) * 0.8);
    const coat = d - lerp(0.026 + pec + plastron(c) + drag, 0.006, arm);
    const hips = d + 0.04 * step(0.19, 0.05, Math.hypot(y - 0.85, z - mid)) * step(0, 0.04, x) - 0.009 - 0.0065 * noise(x * 11, y * 20 + z * 22 * Math.sign(z), z * 11) * (1 - arm);
    let all = Math.min(y > waist - 0.03 ? smax(Math.max(coat, waist - 0.02 - y), n[1] - 0.012 - 0.06 * step(0.088, 0.13, Math.hypot(n[0], n[2])), 0.01) : Infinity, y < waist + 0.03 ? Math.max(smin(hips, seat(x, y, z), 0.05), 0.45 - y) : Infinity);
    if (arm < 0.5) {
      const h = y - waist;
      const sash = smax(d - 0.036 - 0.0035 * Math.cos((h + 0.12 * c[2] * 0.3) * 260), Math.abs(h + 0.02 * Math.sin(z * 9)) - 0.036, 0.008);
      // Faldones de la casaca, abiertos adelante.
      const cut = (0.075 + Math.max(waist - y, 0) * 0.42 - Math.abs(z - mid) - Math.max(-x, 0) * 3) * 0.8;
      const tails = Math.max(d - 0.03 - 0.004 * bell(cut + 0.012, 0.004), cut, y - waist, 0.62 - y);
      all = Math.min(all, sash, tails);
    }
    return all;
  };

  const collar: Sdf = near(collarAt, 0.12, (x, y, z) => {
    const p = into(neck, x, y, z);
    const a = Math.atan2(p[2], p[0]);
    const r = Math.hypot(p[0] * 0.95, p[2]);
    const gap = Math.abs(a);
    const height = 0.088 + 0.014 * bell(gap - 0.55, 0.35) - 0.012 * step(2, 3.1, gap);
    const open = (0.34 + p[1] * 2.6 - gap) * r;
    const R = 0.073 + p[1] * 0.1 + 0.02 * step(1.0, 0.35, gap) * clamp(p[1] / 0.08);
    const edge = Math.max(p[1] - height, -0.03 - p[1], open);
    const trim = 0.003 * bell(edge + 0.006, 0.003) + 0.0036 * sprig(p[1] - 0.045, a * 0.075, 0.95);
    const wall = smax(Math.abs(r - R) - 0.0062 - (r > R ? trim : 0), edge, 0.004);
    const stock = Math.max(r - 0.064 + p[1] * 0.06 - 0.003 * Math.sin(p[1] * 190 + a), p[1] - 0.075, -0.05 - p[1]);
    return Math.min(wall, stock);
  });

  const epaulettes = arms.map(({ sign, a, upper }): Sdf => {
    const side: Vec = [chest.z[0] * sign, chest.z[1] * sign, chest.z[2] * sign];
    const tilt = unit(add(add([0, 0, 0], side, 1), upper, 0.28));
    const o = add(add(a, side, 0.018), chest.y, 0.078);
    const f = frame(o, tilt, chest.y);
    const strap = box([-0.075, 0.0, 0], [0.07, 0.007, 0.027], 0.006);
    return near(o, 0.17, within(f, (x, y, z) => {
      const e = Math.hypot(x / 0.07, z / 0.078);
      const t = Math.atan2(z / 0.078, x / 0.07);
      const pad = smax((e - 1) * 0.068, Math.abs(y - 0.006 + 0.016 * e * e) - 0.009, 0.006);
      const cord = Math.hypot((e - 1.0) * 0.072, y + 0.008) - 0.0095 - 0.0018 * Math.sin(t * 34);
      const inner = Math.hypot((e - 0.8) * 0.072, y - 0.004) - 0.006 - 0.0014 * Math.sin(t * 30);
      const fall = clamp(-y / 0.085);
      const lobe = Math.abs(Math.cos(t * 9.5));
      const fringe = smax(Math.abs((e - 0.985 - 0.2 * Math.sqrt(fall)) * 0.07) - 0.004 - 0.0085 * Math.sqrt(lobe), Math.max(-0.08 - 0.004 * lobe - y, y + 0.006, (Math.abs(t) - 1.95) * 0.06), 0.007);
      return Math.min(pad, cord, inner, fringe, strap(x, y + 0.01, z) - 0.002 * Math.cos(z * 330));
    }));
  });

  const under: Sdf = (x, y, z) => Math.min(trunk(flesh, true)(x, y, z), sleeve[0](x, y, z), sleeve[1](x, y, z), boots[0](x, y, z), boots[1](x, y, z));
  const cape = drape(spec, trunk(still, false), spec.cape.from > -90 ? sleeve[1] : undefined, body);

  const bust = trunk(still, false);
  // Cordón de la capa: de charretera a charretera, con nudo y dos borlas.
  const laid = (v: number, s: number, lift = 0.006): Vec => touch(bust, out(chest, [0.3, v, s]), [-chest.x[0], -chest.x[1], -chest.x[2]], lift);
  const knot = laid(0.125, 0.012, 0.01);
  const cords: Sdf[] = [
    near(laid(0.06, 0.02), 0.16, rope([knot, laid(0.09, 0.022), laid(0.05, 0.03), laid(0.012, 0.03)], 0.0055)),
    near(laid(0.03, 0), 0.18, rope([knot, laid(0.085, 0), laid(0.03, 0.004), laid(-0.035, 0.002)], 0.0055)),
    near(knot, 0.08, rope([knot, laid(0.142, 0.03, 0.012), laid(0.125, 0.043, 0.012), laid(0.11, 0.026, 0.012), knot], 0.005)),
    near(out(chest, [0.06, 0.13, 0]), 0.24, rope([laid(0.135, 0.125), laid(0.135, 0.08), knot, laid(0.135, -0.08), laid(0.135, -0.125)], 0.0075)),
    ...([[0.012, 0.03], [-0.035, 0.002]] as const).map(([v, s]): Sdf => {
      const [p, q] = [laid(v, s, 0.008), laid(v - 0.055, s, 0.008)];
      const tassel = tube(p, q, 0.0085, 0.013);
      return near(q, 0.1, (x, y, z) => {
        const t = clamp((p[1] - y) / (p[1] - q[1]));
        return tassel(x, y, z) - 0.0022 * Math.cos(Math.atan2(z - p[2], x - p[0]) * 7) * step(0.25, 0.4, t) + 0.003 * bell(t - 0.3, 0.08);
      });
    }),
  ];

  const extras = spec.hat ? sanMartin(body, bust) : bolivar(body, bust);
  const cloth: Sdf = (x, y, z) => {
    let d = under(x, y, z);
    d = Math.min(d, collar(x, y, z), epaulettes[0](x, y, z), epaulettes[1](x, y, z), cape(x, y, z));
    for (const part of cords) d = Math.min(d, part(x, y, z));
    for (const part of extras) d = Math.min(d, part(x, y, z));
    // Lo que sigue más allá del puño es mano: va aparte, con más detalle.
    return Math.max(d, -y);
  };
  const hand = (k: number): Sdf => {
    const { cuff } = arms[k];
    return (x, y, z) => Math.max(flesh.distance(x, y, z, 0.2) - 0.0025, into(cuff, x, y, z)[0] - 0.035);
  };
  const palm = (k: number): Vec => add(arms[k].c, arms[k].back, -0.08);
  return { cloth, head: face(body, skull, spec), hands: { R: hand(0), L: hand(1) }, at: { R: palm(0), L: palm(1), head: body.at('Head') } };
}

/** La capa: una tela colgada por fuera del cuerpo, que cae a plomo desde lo más saliente y hace pliegues. */
function drape(spec: Dress, trunk: Sdf, arm: Sdf | undefined, body: Body): Sdf {
  const { from, to, hem, flare, folds, depth, spread } = spec.cape;
  const [A, H] = [180, 90];
  const top = 1.505;
  const axis: Vec = [-0.045, 0, body.at('Pelvis')[2]];
  const solid: Sdf = arm ? (x, y, z) => Math.min(trunk(x, y, z), arm(x, y, z)) : trunk;
  const reach = new Float32Array(A * H);
  for (let h = 0; h < H; h++) for (let a = 0; a < A; a++) {
    const [y, t] = [(top * h) / (H - 1), ((a / A) * 2 - 1) * Math.PI];
    const [c, s] = [Math.cos(t), Math.sin(t)];
    let r = 0.55;
    while (r > 0.03) {
      const d = solid(axis[0] + c * r, y, axis[2] + s * r);
      if (d < 0.014) break;
      r -= Math.max((d - 0.013) * 0.75, 0.002);
    }
    reach[h * A + a] = r;
  }
  // Cae: nunca más adentro que lo de arriba, menos lo que el paño se arrima.
  for (let h = H - 2; h >= 0; h--) for (let a = 0; a < A; a++) reach[h * A + a] = Math.max(reach[h * A + a], reach[(h + 1) * A + a] - (top / H) * (h / H > 0.62 ? 0.35 : -flare));
  for (let round = 0; round < 30; round++) {
    const old = reach.slice();
    for (let h = 0; h < H; h++) for (let a = 0; a < A; a++) {
      const at = (dh: number, da: number): number => old[clamp(h + dh, 0, H - 1) * A + ((a + da + A) % A)];
      const mean = (at(0, 0) * 2 + at(0, 1) + at(0, -1) + at(1, 0) + at(-1, 0)) / 6;
      reach[h * A + a] = Math.max(mean, old[h * A + a] - 0.004);
    }
  }
  const [t0, t1] = [(from * Math.PI) / 180, (to * Math.PI) / 180];
  const seed = spec.hat ? 5 : 1;
  const radius = (t: number, y: number): number => {
    const [fa, fh] = [((t / Math.PI + 1) / 2) * A, clamp((y / top) * (H - 1), 0, H - 1.001)];
    const [a, h] = [Math.floor(fa), Math.floor(fh)];
    const at = (i: number, j: number): number => reach[j * A + (((i % A) + A) % A)];
    const base = lerp(lerp(at(a, h), at(a + 1, h), fa - a), lerp(at(a, h + 1), at(a + 1, h + 1), fa - a), fh - h);
    const low = step(1.46, 0.75, y);
    const side = Math.max(Math.sin(t) * (t < 0 ? -1 : 1), 0) ** 2 * spread[t < 0 ? 0 : 1] * step(1.42, 0.55, y);
    const wave = t * folds + 1.3 * noise(t * 2.2, y * 1.1, seed) + 0.5 * noise(t * 5, y * 2.2, seed + 3);
    const s = Math.sin(wave);
    // Lomos anchos y valles hondos y angostos.
    const ridge = 1 - Math.max(1.02 - Math.sqrt(s * s + 0.02), 0) ** 1.8;
    const small = 0.18 * Math.sin(wave * 3.1 + y * 3);
    return base + side + lerp(0.12, 1, low) * depth * (ridge * (0.75 + 0.5 * noise(t * 3 + 9, y * 1.6, seed)) + small - 0.35) + 0.0035 * noise(t * 16, y * 14, seed);
  };
  return (x, y, z) => {
    if (y > top + 0.05) return y - top;
    const [px, pz] = [x - axis[0], z - axis[2]];
    const r = Math.hypot(px, pz);
    if (r > 0.75) return r - 0.65;
    let t = Math.atan2(pz, px);
    // Se cuenta desde el borde izquierdo, por la espalda, hasta el derecho.
    const sway = 0.035 * Math.sin(y * 7 + seed) * step(1.3, 0.6, y);
    const past = (((t0 + sway - t) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const total = t0 - t1 + 2 * Math.PI + sway;
    const outside = past > total ? Math.min(past - total, 2 * Math.PI - past) : -Math.min(past, total - past);
    const y0 = table(hem, clamp((past / total) * 100, 0, 100))[0];
    t = t0 + sway - past;
    const R = radius(t, Math.max(y, 0));
    const e = 0.012;
    const [ry, rt] = [(radius(t, Math.max(y, 0) + e) - R) / e, (radius(t + e, Math.max(y, 0)) - R) / e];
    const g = 1 / Math.sqrt(1 + ry * ry + (rt / Math.max(R, 0.05)) ** 2);
    const lip = 0.004 * bell(outside * r + 0.012, 0.008);
    const away = Math.abs((r - R) * g);
    const sheet = Math.min(away, 0.03 + (away - 0.03) * 0.5) - 0.0115 - lip;
    return smax(sheet, Math.max(outside * Math.max(r, 0.05) * 0.8, y0 - y, y - top + 0.012), 0.012);
  };
}

/** Sombrero de Bolívar bajo el brazo derecho (se le ven las plumas) y su sable a la izquierda. */
function bolivar(body: Body, trunk: Sdf): Sdf[] {
  const hip = body.at('L Thigh');
  const p = (v: number, s: number, lift: number): Vec => touch(trunk, [0.5, v, s], [-1, 0, 0], lift);
  const z = body.at('Pelvis')[2];
  const line = [p(1.2, z + 0.1, 0.012), p(1.14, z + 0.075, 0.02), p(1.08, z + 0.05, 0.024), p(1.02, z + 0.02, 0.024), p(0.985, z - 0.005, 0.016)];
  const plume = rope(line, 0.024, 0.02);
  const mid = line[2];
  const o: Vec = [hip[0] + 0.105, 0.845, hip[2] - 0.115];
  return [
    near(mid, 0.18, (x, y, zz) => plume(x, y, zz) - 0.007 * Math.sin((y * 0.9 + zz * 0.5) * 210 + 2.5 * noise(x * 20, y * 12, zz * 20))),
    ...sword(o, [0.35, 1, 0.12], [-0.05, 0.12, hip[2] - 0.2]),
  ];
}

/** Bicornio de San Martín contra el vientre, en la mano izquierda; talabarte y sable con dragona. */
function sanMartin(body: Body, trunk: Sdf): Sdf[] {
  const hand = body.at('L Hand');
  const hip = body.at('L Thigh');
  const z = body.at('Pelvis')[2];
  const p = (v: number, s: number, lift: number): Vec => touch(trunk, [0.5, v, z + s], [-1, 0, 0], lift);
  const c: Vec = [hand[0] - 0.035, hand[1] + 0.045, hand[2] + 0.06];
  const f = frame(c, [1, 0.1, -0.25], [0.05, 1, 0.42]);
  const crown = ellipsoid([0, -0.02, 0], [0.05, 0.105, 0.145]);
  const hat = within(f, (x, y, s) => {
    const a = Math.atan2(y + 0.02, s);
    const e = Math.hypot((y + 0.02) / 0.105, s / 0.145);
    const wave = Math.sin(a * 38 + 1.4 * Math.sin(a * 5));
    const plume = smax(Math.hypot((e - 1.13) * 0.115, (x - 0.004 - 0.008 * wave * step(0.95, 1.2, e)) * 0.95) - 0.018 - 0.003 * wave, -y - 0.055, 0.01);
    return Math.min(Math.max(crown(x, y, s) - 0.003 * bell(e - 0.86, 0.03), -0.075 - y), plume);
  });
  const belt = [p(1.03, 0.12, 0.004), p(1.0, 0.06, 0.004), p(0.965, 0, 0.004), p(0.93, -0.06, 0.004), p(0.9, -0.12, 0.004)];
  const strap = rope(belt, 0.012);
  const o: Vec = [hip[0] + 0.105, 0.865, hip[2] - 0.095];
  return [
    near(c, 0.2, hat),
    near(belt[2], 0.17, strap),
    near(p(0.965, 0.02, 0.01), 0.05, ellipsoid(p(0.972, 0.012, 0.008), [0.012, 0.022, 0.016])),
    ...sword(o, [0.25, 1, 0.1], [0.0, 0.2, hip[2] - 0.235]),
    // Dragona: cinta y borla que cuelgan de la empuñadura.
    near([o[0] + 0.03, o[1] - 0.03, o[2]], 0.18, rope([[o[0], o[1] + 0.1, o[2]], [o[0] + 0.03, o[1] + 0.03, o[2] + 0.012], [o[0] + 0.036, o[1] - 0.03, o[2] + 0.01], [o[0] + 0.036, o[1] - 0.1, o[2] + 0.012]], 0.009, 0.019)),
  ];
}

/** Sable: empuñadura con guardamano en `o`, hacia `up`, y vaina hasta `tip`. */
function sword(o: Vec, up: Vec, tip: Vec): Sdf[] {
  const f = frame(o, [1, -0.35, 0], up);
  const grip = tube([0, 0, 0], [0.006, 0.11, 0], 0.012, 0.0145);
  const bow = (x: number, y: number, z: number): number => {
    const a = Math.atan2(y - 0.05, x);
    return Math.hypot(Math.hypot(x / 0.056, (y - 0.05) / 0.063) * 0.06 - 0.06, z) - 0.0065 + (Math.abs(a) > 1.9 ? 1 : 0);
  };
  return [
    near(add(o, f.y, 0.05), 0.14, within(f, (x, y, z) => Math.min(grip(x, y, z) - 0.0013 * Math.sin(y * 520), Math.max(bow(x, y, z), -0.02 - x), ellipsoid([0.004, 0.122, 0], [0.018, 0.016, 0.017])(x, y, z), tube([-0.055, -0.006, 0], [0.055, -0.006, 0], 0.0085)(x, y, z)))),
    near([(o[0] + tip[0]) / 2, (o[1] + tip[1]) / 2, (o[2] + tip[2]) / 2], 0.5, (x, y, z) => tube(o, tip, 0.018, 0.0125)(x, y, z) - 0.0035 * (bell(y - o[1] + 0.05, 0.01) + bell(y - o[1] + 0.22, 0.01) + bell(y - tip[1] - 0.04, 0.03))),
  ];
}

/** La cabeza: el rostro del modelo, con su nariz, sus pómulos, sus cejas, patillas y pelo. */
function face(body: Body, skull: Shell, { hair, face: f, id }: Dress): Sdf {
  const h = axes(body.frame('Head'));
  const seed = id.length * 3.7;
  return (x, y, z) => {
    const p = into(h, x, y, z);
    // Más angosta de lado a lado que el modelo.
    const q = out(h, [p[0], p[1], p[2] * lerp(1, f.narrow, step(-0.03, 0.05, p[1]))]);
    let d = skull.distance(...q, 0.3);
    if (d > 0.05) return d - 0.03;
    const s = Math.abs(p[2]);
    // Mejillas hundidas, arrugas de la frente y del costado de la boca.
    d += f.hollow * bell(Math.hypot((p[0] - 0.082) / 0.03, (p[1] - 0.032) / 0.024, (s - 0.054) / 0.02), 1);
    d -= f.age * step(0.07, 0.095, p[0]) * bell(p[1] - 0.143, 0.018) * Math.sin(p[1] * 560 + 14 * s + 2.5 * noise(p[1] * 40, p[2] * 40, seed)) * step(0.055, 0.03, s);
    // Ceja y párpado: en bronce, la mirada la dan las sombras.
    d -= 0.0042 * bell(Math.hypot((p[1] - 0.108 - 0.004 * Math.cos((s - 0.034) * 90)) / 0.0065, (s - 0.034) / 0.022), 1) * step(0.06, 0.09, p[0]);
    // Nariz larga y aguileña.
    const bridge = tube([0.115, 0.102, 0], [0.133 + f.nose * 0.7, 0.07, 0], 0.0075, 0.009)(p[0], p[1], p[2]);
    const tip = ellipsoid([0.134 + f.nose, 0.06, 0], [0.013, 0.0095, 0.0105])(p[0], p[1], p[2]);
    d = smin(d, smin(bridge, tip, 0.012), 0.012);
    // Ojos, con la pupila hundida, y la boca cerrada.
    const e = Math.hypot(p[0] - 0.0925, p[1] - 0.0955, s - 0.0325);
    d = Math.min(d, e - 0.0128 + 0.0022 * bell(Math.hypot(p[1] - 0.0955, s - 0.0325), 0.0032), ellipsoid([0.109, 0.031, 0], [0.012, 0.005, 0.027])(p[0], p[1], p[2]));
    // Pelo: desde la línea de la frente hacia atrás, más patillas.
    const c: Vec = [p[0] - 0.015, p[1] - 0.1, p[2]];
    const turn = Math.atan2(s, c[0]);
    const line = hair.line - hair.temple * bell(turn - 0.62, 0.3) * -1 - 0.125 * step(0.75, 1.35, turn);
    const crown = step(-0.007, 0.007, c[1] - line);
    const behind = step(1.75, 1.95, turn) * step(-0.1, -0.075, c[1] + 0.02 * step(1.9, 2.6, turn));
    const burn = step(0.013, 0.006, Math.abs(turn - 1.2 - 0.1 * step(0, -0.08, c[1])) * 0.075) * step(-0.055 - hair.burns, -0.045 - hair.burns, c[1]) * step(0.05, 0.02, c[1]);
    const ear = Math.max(step(0.034, 0.024, Math.hypot((p[0] - 0.008) * 1.2, p[1] - 0.072)) * step(0.055, 0.065, s), step(0.076, 0.08, s) * step(0.12, 0.1, p[1]));
    const mask = Math.max(crown, behind, burn) * (1 - ear);
    if (mask > 0) {
      const r = Math.hypot(c[0], c[2]);
      const flow = Math.atan2(c[1] + 0.02, r) * 9 + turn * 5;
      const curl = noise(p[0] * hair.curl + seed, p[1] * hair.curl, p[2] * hair.curl);
      const lock = Math.sin(flow * 3.4 + curl * 4.5 + c[1] * 60);
      const thin = Math.sin(flow * 9 + curl * 9 + c[1] * 150);
      d -= mask * (hair.thick * (0.75 + 0.45 * curl) + 0.0036 * lock + 0.0014 * thin) * (burn > crown && burn > behind ? 0.62 : 1);
    }
    // El cuello termina dentro del corbatín.
    return Math.max(d, -0.09 - p[1]);
  };
}
