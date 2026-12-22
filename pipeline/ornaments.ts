/**
 * Los otros bronces del Hemiciclo de La Rotonda, esculpidos desde las fotos (build_statues.ts): el cóndor, el pebetero,
 * la placa de las torres, la guirnalda, los escudos y la corona de laurel. En metros reales, de frente a +x, con y hacia
 * arriba y el origen al pie (o en el centro de la cara que se apoya en la pared).
 */
import { type Sdf, type Vec, add, box, clamp, ellipsoid, frame, lerp, noise, ring, rope, smax, smin, step, table, tube, within } from './sculpt.ts';

export interface Ornament { sdf: Sdf; min: Vec; max: Vec }

const bell = (v: number, w: number): number => Math.exp(-(v * v) / (w * w));
/** Hojas encimadas como tejas: `u` a lo ancho, `v` a lo largo (la punta hacia +v), en hojas. 0…1. */
function leaves(u: number, v: number): number {
  let best = 0;
  for (const row of [0, 1]) {
    const j = Math.floor(v) - row;
    const off = ((j % 2) + 2) % 2 ? 0.5 : 0;
    const i = Math.round(u - off);
    const [a, b] = [(u - off - i) * 2, v - j];
    const wide = 1.05 * Math.sqrt(Math.max(1 - (b / 1.7) ** 2, 0));
    if (Math.abs(a) < wide && b < 1.7) best = Math.max(best, (0.35 + 0.38 * b) * (1 - 0.45 * (a / wide) ** 2) - 0.12 * bell(a, 0.12));
  }
  return best;
}
/** Hoja de laurel en el plano (y, z): centro, dirección, largo y ancho; 0…1. */
const blade = (y: number, z: number, cy: number, cz: number, angle: number, long: number, wide: number): number => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const [a, b] = [(y - cy) * c + (z - cz) * s, (z - cz) * c - (y - cy) * s];
  const w = wide * (1 - (a / long) ** 2);
  return Math.abs(a) < long && Math.abs(b) < w ? Math.sqrt(1 - (b / w) ** 2) * (1 - 0.35 * bell(b, wide * 0.18)) : 0;
};

/** Cóndor parado, con las alas entreabiertas como un manto y la cabeza vuelta hacia −z. */
export function condor(): Ornament {
  const neck = rope([[0.03, 1.0, 0], [-0.02, 1.2, 0.015], [-0.005, 1.42, 0.025], [0.03, 1.58, 0.0], [0.05, 1.65, -0.055]], 0.105, 0.075);
  const head = ellipsoid([0.055, 1.665, -0.085], [0.07, 0.07, 0.095]);
  const beak = rope([[0.06, 1.655, -0.15], [0.065, 1.65, -0.215], [0.066, 1.615, -0.24], [0.064, 1.585, -0.232]], 0.05, 0.022);
  const comb = ellipsoid([0.055, 1.745, -0.115], [0.024, 0.07, 0.066]);
  const body = ellipsoid([0.015, 0.78, 0], [0.215, 0.36, 0.225]);
  const belly = ellipsoid([0.06, 0.5, 0], [0.16, 0.26, 0.2]);
  const ruff = within(frame([0.015, 1.06, 0], [1, 0.75, 0], [-0.75, 1, 0]), ring([0, 0, 0], 0.155, 0.062));
  const legs = [1, -1].map((s) => {
    const thigh = tube([0.06, 0.6, s * 0.12], [0.13, 0.2, s * 0.17], 0.15, 0.075);
    const foot = tube([0.13, 0.2, s * 0.17], [0.13, 0.05, s * 0.17], 0.04, 0.042);
    const toes = [-0.5, 0, 0.5].map((a) => tube([0.13, 0.03, s * 0.17], [0.13 + 0.14 * Math.cos(a), 0.02, s * 0.17 + 0.14 * Math.sin(a)], 0.032, 0.02));
    return { thigh, foot: (x: number, y: number, z: number) => Math.min(foot(x, y, z), ...toes.map((t) => t(x, y, z))) };
  });
  const outer = [[-0.06, 0.4], [0, 0.42], [0.45, 0.545], [0.85, 0.545], [1.12, 0.51], [1.28, 0.455], [1.33, 0.4]];
  const upper = [[0, 1.02], [0.22, 1.0], [0.29, 1.08], [0.34, 1.26], [0.39, 1.345], [0.46, 1.355], [0.515, 1.28], [0.56, 1.04], [0.6, 0.85]];
  const wing: Sdf = (x, y, z) => {
    const s = Math.abs(z);
    const out = table(outer, y)[0];
    const top = table(upper, s)[0];
    const low = -0.02 + 0.12 * step(0.42, 0.2, s) + 0.025 * Math.abs(Math.sin(s * 34));
    // Se adelanta en la punta, como abrazando; el hombro es un rollo.
    const deep = -0.05 + 0.2 * clamp((s - 0.15) / 0.4) ** 2 * lerp(0.7, 1, clamp(y / 1.2));
    const quill = step(0.78, 0.6, y + 0.25 * s);
    const feather = quill * 0.013 * Math.abs(Math.sin(s * 42 + y * 2.5)) + (1 - quill) * 0.014 * leaves(s * 15, (1.35 - y) * 12);
    const thick = 0.022 + 0.045 * step(0.85, 1.25, y) * step(0.3, 0.42, s);
    const sheet = Math.abs(x - deep) * 0.85 - thick - feather;
    return smax(sheet, Math.max(s - out, y - top, low - y) * 0.85, 0.05);
  };
  const tail: Sdf = (x, y, z) => box([-0.14 - 0.06 * (0.6 - y), 0.32, 0], [0.028, 0.33, 0.17], 0.02)(x, y, z) - 0.008 * Math.abs(Math.sin(z * 40));
  const sdf: Sdf = (x, y, z) => {
    const plume = 0.011 * leaves(Math.atan2(z, x) * 5, (1.15 - y) * 17);
    let d = smin(body(x, y, z), belly(x, y, z), 0.09);
    for (const { thigh } of legs) d = smin(d, thigh(x, y, z), 0.05);
    d -= plume * step(1.12, 0.95, y);
    d = Math.min(smin(d, neck(x, y, z) - 0.005 * noise(x * 25, y * 20, z * 25), 0.05), ruff(x, y, z) - 0.03 * noise(x * 19, y * 19, z * 19));
    d = smin(d, head(x, y, z) - 0.004 * noise(x * 60, y * 60, z * 60), 0.03);
    d = Math.min(d, smin(beak(x, y, z), comb(x, y, z) - 0.008 * noise(x * 30, y * 30, z * 30), 0.02));
    d += 0.006 * bell(Math.hypot(Math.abs(x - 0.055) - 0.066, y - 1.68, z + 0.105), 0.013);
    d = smin(d, wing(x, y, z), 0.03);
    for (const { foot } of legs) d = Math.min(d, foot(x, y, z));
    return Math.min(d, tail(x, y, z));
  };
  return { sdf, min: [-0.32, -0.08, -0.64], max: [0.42, 1.86, 0.64] };
}

/** Pebetero: cuatro patas de león, guirnaldas, caja ochavada y el cuenco con la llama volcada hacia +z. */
export function brazier(): Ornament {
  const corner = (x: number, y: number, z: number): Vec => [(Math.abs(x) + Math.abs(z)) / Math.SQRT2, y, (Math.abs(x) - Math.abs(z)) / Math.SQRT2];
  const leg = rope([[0.6, 0.1, 0], [0.52, 0.24, 0], [0.445, 0.42, 0], [0.41, 0.62, 0], [0.42, 0.86, 0]], 0.05, 0.062);
  const paw = ellipsoid([0.64, 0.095, 0], [0.1, 0.06, 0.075]);
  /** Caja cuadrada de esquinas cortadas, de medio lado `h`. */
  const eight = (x: number, z: number, h: number): number => Math.max(Math.abs(x) - h, Math.abs(z) - h, (Math.abs(x) + Math.abs(z)) / Math.SQRT2 - h * 1.22);
  const profile = [[0.9, 0.3], [0.94, 0.375], [0.975, 0.395], [0.99, 0.37], [1.13, 0.37], [1.15, 0.4], [1.185, 0.405], [1.2, 0.36], [1.22, 0.34], [1.3, 0.24], [1.38, 0.175], [1.395, 0.195], [1.43, 0.195], [1.45, 0.14]];
  const bowl = ellipsoid([0, 1.6, 0], [0.225, 0.2, 0.225]);
  // Lenguas en remolino: arrancan alrededor del cuenco y todas terminan volcadas hacia +z.
  const tongues: Sdf[] = Array.from({ length: 11 }, (_, k) => {
    const a = (k / 11) * Math.PI * 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const top = 1.8 + 0.13 * noise(k * 3.1, 0.5, 2) - 0.08 * s;
    return rope([[c * 0.15, 1.62, s * 0.15], [c * 0.17, 1.7, s * 0.17 + 0.02], [c * 0.13, lerp(1.7, top, 0.7), s * 0.13 + 0.09], [c * 0.09, top, s * 0.11 + 0.17], [c * 0.07, top - 0.005, s * 0.12 + 0.23]], 0.062, 0.01);
  });
  const sdf: Sdf = (x, y, z) => {
    const p = corner(x, y, z);
    let d = Math.min(leg(...p) - 0.006 * Math.cos(p[2] * 130), smin(paw(...p), paw(p[0], y, p[2]) - 0.01 * Math.cos(p[2] * 85), 0.01));
    d = Math.min(d, box([0.42, 0.025, 0], [0.32, 0.025, 0.11], 0.008)(...p));
    if (y > 0.86) {
      const h = table(profile, clamp(y, 0.9, 1.45))[0];
      d = Math.min(d, Math.max(eight(x, z, h) * 0.75, 0.9 - y, y - 1.45));
    }
    // Una guirnalda por lado, colgada de pata a pata, con rosetas en las esquinas.
    const [a, b] = Math.abs(x) > Math.abs(z) ? [Math.abs(x), z] : [Math.abs(z), x];
    const t = clamp(b / 0.36, -1, 1);
    const sag = 0.79 + 0.1 * t * t;
    const swag = Math.hypot(a - 0.385, y - sag) * 0.9 - 0.062 - 0.024 * leaves(Math.atan2(y - sag, a - 0.385) * 1.6, Math.abs(b) * 17);
    d = Math.min(d, Math.max(swag, Math.abs(b) - 0.37), ellipsoid([0.47, 0.88, 0], [0.05, 0.06, 0.06])(...p));
    let fire = bowl(x, y, z) - 0.008 * Math.cos(Math.atan2(z, x) * 8);
    for (const f of tongues) fire = smin(fire, f(x, y, z), 0.045);
    return Math.min(d, smax(fire, -(y - 1.4), 0.01));
  };
  return { sdf, min: [-0.72, -0.01, -0.72], max: [0.72, 2.0, 0.72] };
}

/** La placa alta de cada torre, con su remate, la rama de laurel y tres cintas. `bend` (m por m): cuánto se abre el pie. */
export function plaque(height: number, width: number): Ornament {
  const top = height - width * 0.5 - 0.12;
  const shape = (y: number, z: number): number => {
    const s = Math.abs(z);
    const half = width * 0.5;
    const flare = 0.1 * step(0.75, 0.05, y) ** 1.6;
    const side = s - half - flare + 0.055 * step(top - 0.02, top + 0.01, y);
    const arch = Math.hypot(Math.max(y - top - 0.02, 0), s) - half + 0.055;
    const ears = Math.hypot(Math.max(Math.abs(y - top + 0.43) - 0.05, 0), s - half - 0.005) - 0.055;
    const crest = Math.hypot((y - height + 0.1) * 0.9, s) - 0.1;
    const foot = 0.31 - Math.hypot(y - 0.0, s * 0.85);
    return Math.max(Math.min(Math.max(side, arch * +(y > top + 0.02) - 1 * +(y <= top + 0.02)), ears, crest), foot, -y);
  };
  const relief = (y: number, z: number): number => {
    const edge = -shape(y, z);
    let h = 0.028 * bell(edge - 0.045, 0.028) + 0.012 * bell(edge - 0.095, 0.01);
    if (edge < 0.11) return h;
    // La rama sube torcida; las hojas salen de a pares.
    const stem = 0.05 * Math.sin(y * 3.1);
    h = Math.max(h, 0.016 * bell(z - stem, 0.012) * step(0.45, 0.55, y));
    const gap = 0.115;
    const k = Math.round(y / gap);
    for (let j = k - 1; j <= k + 1; j++) for (const s of [1, -1]) {
      const cy = j * gap + (s > 0 ? 0.05 : 0);
      if (cy < 0.6 || cy > top + 0.1) continue;
      h = Math.max(h, 0.03 * blade(y, z, cy + 0.05, 0.05 * Math.sin(cy * 3.1) + s * 0.085, s * 0.95, 0.105, 0.03));
    }
    for (const at of [0.95, 1.85, 2.65]) {
      const tilt = y - at - 0.3 * z - 0.02 * Math.sin(z * 14);
      if (Math.abs(tilt) < 0.085 && Math.abs(z) < 0.2) h = Math.max(h, 0.036 - 0.006 * bell(Math.abs(tilt) - 0.07, 0.008));
    }
    return h;
  };
  const sdf: Sdf = (x, y, z) => smax(Math.abs(x - 0.01) - 0.04 - relief(y, z) * +(x > 0), shape(y, z), 0.012) * 0.8;
  return { sdf, min: [-0.02, -0.03, -width * 0.5 - 0.2], max: [0.13, height + 0.06, width * 0.5 + 0.2] };
}

/** Un tramo de guirnalda: roseta con su racimo en z = 0 y la tira que cae hasta la siguiente, en z = `span`. */
export function garland(span: number, sag: number): Ornament {
  const sdf: Sdf = (x, y, z) => {
    const t = clamp(z / span);
    const mid = -0.06 - sag * 4 * t * (1 - t);
    const r = 0.058 + 0.026 * Math.sin(Math.PI * t);
    const [a, b] = [x - 0.045, (y - mid) * (1 - 0.12 * Math.abs(t - 0.5))];
    const toward = Math.abs(z - span / 2);
    const strip = Math.max(Math.hypot(a, b) - r - 0.022 * leaves(Math.atan2(b, a) * 1.75, (span / 2 - toward) * 13) - 0.012 * bell(toward, 0.03), -z, z - span);
    const c = Math.hypot(y + 0.055, z);
    const flower = Math.max(Math.hypot(x - 0.09, c - 0.05) - 0.03 - 0.006 * Math.cos(Math.atan2(y + 0.055, z) * 5), -x);
    const bud = ellipsoid([0.09, -0.055, 0], [0.03, 0.028, 0.028])(x, y, z);
    const bunch = ellipsoid([0.05, -0.2, 0], [0.06, 0.12, 0.085])(x, y, z) - 0.02 * leaves(z * 13, (-y - 0.08) * 13);
    return Math.max(Math.min(strip, flower, bud, bunch), -x - 0.01) * 0.85;
  };
  return { sdf, min: [-0.02, -0.4, -0.12], max: [0.18, 0.06, span + 0.02] };
}

/** Escudo de bronce: óvalo con laureles (`oval`) o cuarteles con banderas, sobre la tarja. */
export function shield(width: number, height: number, oval: boolean): Ornament {
  const shape = (y: number, z: number): number => {
    const s = Math.abs(z) / (width / 2);
    const t = y / (height / 2);
    const side = 0.94 + 0.06 * Math.cos(t * 5.5);
    const low = -0.86 - 0.14 * step(0.55, 0, s) + 0.1 * step(0.62, 0.95, s);
    const high = 0.86 + 0.14 * step(0.5, 0.05, s) + 0.02 * step(0.75, 1, s);
    return Math.max((s - side) * (width / 2), (t - high) * (height / 2), (low - t) * (height / 2)) * 0.9;
  };
  const relief = (y: number, z: number): number => {
    const edge = -shape(y, z);
    let h = 0.014 * bell(edge - 0.02, 0.014);
    const [a, r] = [Math.atan2(y - 0.01, z), Math.hypot((y - 0.01) / 1.22, z)];
    if (oval) {
      h = Math.max(h, 0.022 * step(0.145, 0.13, r) + 0.012 * bell(r - 0.14, 0.012));
      if (r < 0.125) h = Math.max(h, 0.026 + 0.012 * noise(y * 26, z * 26, 4) + 0.012 * bell(y + 0.035 * Math.sin(z * 22), 0.016));
      const k = (Math.abs(a + Math.PI / 2 > Math.PI ? a - 1.5 * Math.PI : a + Math.PI / 2) / Math.PI) * 11;
      if (r > 0.15 && r < 0.235 && k < 9) h = Math.max(h, 0.03 * leaves((r - 0.19) * 24, k));
      h = Math.max(h, 0.026 * step(0.02, 0.012, Math.abs(Math.sin(a * 9)) * r * 0.35) * step(0.16, 0.18, y) * step(0.235, 0.21, r));
    } else {
      const [sz, sy] = [Math.abs(z), y + 0.0];
      const inner = Math.max(sz - 0.125, sy - 0.14, -sy - 0.13 + 0.28 * Math.max(sz - 0.04, 0));
      h = Math.max(h, 0.028 * step(0.004, -0.004, inner) + 0.01 * bell(inner, 0.008) + (inner < -0.01 ? -0.012 * bell(sy - 0.03, 0.005) + 0.008 * noise(y * 30, z * 30, 9) - 0.012 * bell(z, 0.004) * +(sy > 0.03) : 0));
      // Banderas a los lados, corona arriba y ramas cruzadas abajo.
      if (inner > 0.004 && Math.hypot(sz, sy * 1.05) < 0.27) h = Math.max(h, 0.017 + 0.013 * Math.sin((sz * 0.8 + sy * 0.45) * 95) * step(0.27, 0.2, Math.hypot(sz, sy)), 0.03 * leaves((sz - 0.2) * 20, (0.25 - sy) * 16) * step(0.02, -0.05, sy));
      h = Math.max(h, 0.032 * step(0.09, 0.07, Math.hypot(sz * 0.8, (y - 0.215) * 1.7)));
    }
    return h;
  };
  const sdf: Sdf = (x, y, z) => smax(Math.abs(x) - 0.03 - relief(y, z) * +(x > 0), shape(y, z), 0.01) * 0.8;
  return { sdf, min: [-0.012, -height / 2 - 0.05, -width / 2 - 0.05], max: [0.1, height / 2 + 0.05, width / 2 + 0.05] };
}

/** Corona de laurel abierta arriba, con las puntas cruzadas abajo, sobre su tarja. */
export function wreath(radius: number): Ornament {
  const sdf: Sdf = (x, y, z) => {
    const a = Math.atan2(Math.abs(z), -y);
    const r = Math.hypot(y, z);
    const thick = 0.075 - 0.02 * step(1.8, 2.7, a);
    const u = Math.atan2(x - 0.02, r - radius);
    const band = Math.max(Math.hypot(r - radius, x - 0.02) - thick - 0.026 * leaves(u * 1.7, a * radius * 13), (a - 2.72) * 0.25);
    const tie = Math.min(...[1, -1].map((s) => tube([0.05, -radius - 0.03, s * -0.05], [0.04, -radius - 0.09, s * 0.17], 0.03, 0.014)(x, y, z)));
    const card = box([-0.0, 0.13, 0], [0.05, 0.12, 0.2], 0.01)(x, y, z);
    const frameLine = 0.012 * bell(Math.max(Math.abs(y - 0.13) - 0.09, Math.abs(z) - 0.17), 0.012);
    return Math.max(Math.min(band, tie, card - frameLine), -x) * 0.85;
  };
  return { sdf, min: [-0.012, -radius - 0.16, -radius - 0.13], max: [0.17, radius + 0.14, radius + 0.13] };
}

/** Capitel corintio de mármol, con el eje en el origen y el collarino en y = 0; `r` = radio del fuste arriba. */
export function capital(r: number, height: number, abacus: number): Ornament {
  const deck = height * 0.82;
  const cup = (y: number): number => r * (1 + 0.32 * clamp(y / deck) ** 2.2);
  const row = (x: number, y: number, z: number, high: number, turn: number): number => {
    const sector = Math.PI / 4;
    const a = Math.atan2(z, x) - turn;
    const side = Math.abs(a - Math.round(a / sector) * sector);
    const q = Math.hypot(x, z);
    const t = clamp(y / high, 0, 1.05);
    const out = cup(y) + 0.012 + 0.03 * Math.sin(t * 2.2) + 0.055 * step(0.72, 1, t);
    const width = r * 0.42 * (1 - 0.55 * t ** 3) * (0.9 + 0.1 * Math.cos(t * 26));
    return Math.max(Math.abs(q - out) - 0.014 - 0.006 * Math.cos(side * q * 190), side * q - width, y - high, -y) * 0.8;
  };
  const curl = [1, -1].flatMap((s) => [1, -1].map((k): Sdf => {
    const f = frame([s * 0.7071 * abacus * 0.47, deck - 0.062, k * 0.7071 * abacus * 0.47], [s, 0, k], [0, 1, 0]);
    return within(f, (x, y, z) => {
      const d = Math.hypot(x, y);
      return smax(d - 0.07 - 0.006 * Math.cos(d * 260 - Math.atan2(y, x)), Math.abs(z) - 0.034, 0.012) * 0.8;
    });
  }));
  const stalks = [1, -1].flatMap((s) => [1, -1].map((k) => rope([[s * r * 0.75, height * 0.4, k * r * 0.75], [s * r * 0.95, height * 0.62, k * r * 0.95], [s * r * 1.25, deck - 0.02, k * r * 1.25]], 0.03, 0.026)));
  const sdf: Sdf = (x, y, z) => {
    const [a, b] = [Math.max(Math.abs(x), Math.abs(z)), Math.min(Math.abs(x), Math.abs(z))];
    const hollow = abacus / 2 - 0.055 * Math.cos((b / (abacus / 2)) * 1.4);
    const top = smax(a - hollow - 0.012 * step(height - 0.05, height - 0.04, y), Math.max(deck - y, y - height), 0.006) * 0.8;
    const cupped = Math.max(Math.hypot(x, z) - cup(y), -y, y - deck - 0.01) * 0.8;
    const rose = ellipsoid([abacus / 2 - 0.05, height - 0.05, 0], [0.03, 0.055, 0.06])(a, y, b) - 0.005 * Math.cos(b * 120);
    return Math.min(top, cupped, row(x, y, z, height * 0.36, 0), row(x, y, z, height * 0.66, Math.PI / 8), rose, ...stalks.map((c) => c(x, y, z)), ...curl.map((c) => c(x, y, z)));
  };
  const h = abacus / 2 + 0.05;
  return { sdf, min: [-h, -0.01, -h], max: [h, height + 0.02, h] };
}

/** Remate de mármol sobre cada escudo: un arco con su venera y dos volutas. */
export function shell(width: number, height: number, depth: number): Ornament {
  const sdf: Sdf = (x, y, z) => {
    const [a, b] = [z / (width / 2), y / height];
    const edge = (Math.hypot(a, b) - 1) * Math.min(width / 2, height) * 0.9;
    const angle = Math.atan2(y, z);
    const r = Math.hypot(a, b);
    const flute = 0.024 * Math.abs(Math.cos((angle - Math.PI / 2) * 4.6)) * step(0.16, 0.3, r) * step(0.8, 0.7, r) * step(0.5, 0.9, Math.sin(angle));
    const roll = 0.022 * bell(r - 0.9, 0.06);
    const s = Math.hypot(Math.abs(a) - 0.66, b - 0.17) * (width / 2);
    const scroll = 0.03 * step(0.085, 0.075, s) - 0.014 * bell(s - 0.045, 0.01);
    return Math.max(x - 0.012 - Math.max(flute, roll, scroll), -depth - x, edge, -y) * 0.85;
  };
  return { sdf, min: [-depth - 0.02, -0.02, -width / 2 - 0.03], max: [0.07, height + 0.03, width / 2 + 0.03] };
}

/** La malla puesta en su lugar del monumento: escala, espejo en z, giro (rad, de x hacia z) y corrimiento. `radius` lo curva sobre una pared. */
export interface Spot { at: Vec; yaw: number; scale?: number; mirror?: boolean; radius?: number }
export function placeVertex(p: Vec, s: Spot): { p: Vec; yaw: number } {
  const k = s.scale ?? 1;
  const [x, y, z] = [p[0] * k, p[1] * k, p[2] * k * (s.mirror ? -1 : 1)];
  let yaw = s.yaw;
  if (s.radius) {
    // Tramo sobre un muro curvo que mira hacia su centro: lo que era largo pasa a ser ángulo.
    yaw -= z / s.radius;
    const r = s.radius - x;
    return { p: add(s.at, [-Math.cos(yaw) * r, y, -Math.sin(yaw) * r]), yaw };
  }
  return { p: add(s.at, [x * Math.cos(yaw) - z * Math.sin(yaw), y, x * Math.sin(yaw) + z * Math.cos(yaw)]), yaw };
}
