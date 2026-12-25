import kit from '../../../../config/grounds/structures/kit.json';
import type { Point } from '../format';
import type { LampName, LampStyle, Light, LookName, PieceName, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const LAMPS = kit.lamps as unknown as Record<LampName, LampStyle>;

/** El marco de una pieza: su pie, y hacia dónde mira. */
interface Seat {
  shapes: Shapes;
  at: Vec;
  turn: number;
}

/** Punto del marco de la pieza: `s` hacia adelante, `t` a su derecha, `y` sobre el pie. */
const put = ({ at, turn }: Seat, s: number, t: number, y: number): Vec => [at[0] + Math.cos(turn) * s - Math.sin(turn) * t, at[1] + y, at[2] + Math.sin(turn) * s + Math.cos(turn) * t];
const up = (seat: Seat, y0: number, y1: number, profile: Point[], sides: number, look: LookName, sharp = true, s = 0, t = 0): void =>
  seat.shapes.turned(put(seat, s, t, y0), put(seat, s, t, y1), profile, sides, look, sharp);

const ball = (r: number, rows = 6): Point[] => Array.from({ length: rows + 1 }, (_, k): Point => [Math.max(0.004, Math.sin((k / rows) * Math.PI) * r), r - Math.cos((k / rows) * Math.PI) * r]);

/** Pie ancho de chapa de los postes del Parque Samanes. */
const skirt = (seat: Seat): void => up(seat, -0.12, 0.55, [[0.28, 0], [0.28, 0.24], [0.13, 0.67]], 8, 'greenPaint');

/** Poste del Parque Samanes, como en las fotos: grueso abajo, delgado arriba, y un brazo curvo con su LED hacia el camino. */
function parkLamp(seat: Seat, height: number, reach: number): void {
  const { shapes } = seat;
  skirt(seat);
  shapes.tube(put(seat, 0, 0, 0.5), put(seat, 0, 0, height * 0.45), 0.095, 'greenPaint');
  shapes.tube(put(seat, 0, 0, height * 0.45), put(seat, 0, 0, height - 0.6), 0.062, 'greenPaint', 0.05);
  lampArm(seat, height, reach, 'greenPaint');
}

/** Un brazo curvo con su LED en la punta, a `height` m. */
function lampArm(seat: Seat, height: number, reach: number, look: LookName): void {
  const { shapes } = seat;
  let last = put(seat, 0, 0, height - 0.62);
  for (let k = 1; k <= 4; k++) {
    const next = put(seat, reach * (k / 4), 0, height - 0.62 + 0.6 * Math.sin((k / 4) * Math.PI * 0.5));
    shapes.tube(last, next, 0.035, look);
    last = next;
  }
  shapes.box(put(seat, reach + 0.25, 0, height - 0.03), [0.62, 0.08, 0.24], seat.turn, look, true);
  shapes.box(put(seat, reach + 0.27, 0, height - 0.045), [0.5, 0.015, 0.19], seat.turn, 'lampGlass', true);
}

const LAMP: Record<LampName, (seat: Seat) => void> = {
  /** Jardines: poste negro delgado con una linterna de sombrero plano. */
  garden(seat) {
    up(seat, 0, 0.35, [[0.11, 0], [0.1, 0.05], [0.075, 0.09], [0.06, 0.35]], 10, 'black');
    seat.shapes.tube(put(seat, 0, 0, 0.3), put(seat, 0, 0, 3.55), 0.045, 'black', 0.034);
    up(seat, 3.5, 3.62, [[0.035, 0], [0.09, 0.05], [0.1, 0.12]], 8, 'black');
    up(seat, 3.62, 3.9, [[0.085, 0], [0.115, 0.28]], 8, 'lampGlass');
    up(seat, 3.9, 4.02, [[0.2, 0], [0.2, 0.03], [0.05, 0.1], [0.01, 0.12]], 10, 'black');
    seat.shapes.face([put(seat, 0.18, 0, 3.9), put(seat, 0, 0.18, 3.9), put(seat, -0.18, 0, 3.9), put(seat, 0, -0.18, 3.9)], [0, -1, 0], 'black');
  },
  /** Mástil blanco en forma de aleta, con dos paneles azul marino como banderas y un globo en un brazo. */
  fin(seat) {
    const cuts: [number, number, number, number][] = [
      [0, -0.24, 0.24, 0.13],
      [2.6, -0.22, 0.2, 0.11],
      [6.6, -0.16, 0.06, 0.07],
      [7.4, -0.14, -0.1, 0.05],
    ];
    const { shapes } = seat;
    for (let k = 0; k + 1 < cuts.length; k++) {
      const [[y0, a0, b0, w0], [y1, a1, b1, w1]] = [cuts[k], cuts[k + 1]];
      const low = [put(seat, a0, -w0, y0), put(seat, b0, -w0 * 0.5, y0), put(seat, b0, w0 * 0.5, y0), put(seat, a0, w0, y0)];
      const high = [put(seat, a1, -w1, y1), put(seat, b1, -w1 * 0.5, y1), put(seat, b1, w1 * 0.5, y1), put(seat, a1, w1, y1)];
      const c = put(seat, (a0 + b0) / 2, 0, y0);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        shapes.face([low[i], low[j], high[j], high[i]], [(low[i][0] + low[j][0]) / 2 - c[0], 0, (low[i][2] + low[j][2]) / 2 - c[2]], 'whitePaint');
      }
    }
    for (const [y, l] of [[3.5, 1.55], [5.25, 1.3]]) {
      shapes.bar(put(seat, -0.14, 0, y + l), put(seat, -0.78, 0, y + l), 0.035, 0.035, 'whitePaint');
      shapes.bar(put(seat, -0.14, 0, y), put(seat, -0.78, 0, y), 0.035, 0.035, 'whitePaint');
      shapes.box(put(seat, -0.49, 0, y + 0.03), [0.5, l - 0.06, 0.03], seat.turn, 'navy', true);
    }
    shapes.tube(put(seat, 0.1, 0, 2.75), put(seat, 0.5, 0, 2.85), 0.025, 'whitePaint');
    up(seat, 2.84, 2.95, [[0.05, 0], [0.1, 0.03], [0.1, 0.11]], 10, 'steel', true, 0.5);
    up(seat, 2.93, 3.35, ball(0.21), 14, 'globe', false, 0.5);
  },
  /** Poste curvo gris del paseo bajo, con su globo en la punta. */
  curved(seat) {
    const { shapes } = seat;
    up(seat, 0, 0.25, [[0.13, 0], [0.13, 0.04], [0.085, 0.07], [0.075, 0.25]], 10, 'greyPaint');
    const line: Vec[] = [];
    for (let k = 0; k <= 9; k++) {
      const a = (k / 9) ** 1.5;
      line.push(put(seat, 1.15 * a, 0, 0.1 + 4.6 * (1 - (1 - k / 9) ** 1.35)));
    }
    line.slice(1).forEach((p, k) => shapes.tube(line[k], p, 0.062 - k * 0.003, 'greyPaint', 0.059 - k * 0.003));
    up(seat, 4.32, 4.42, [[0.09, 0], [0.1, 0.1]], 10, 'greyPaint', true, 1.15);
    shapes.tube(put(seat, 1.15, 0, 4.4), put(seat, 1.15, 0, 4.72), 0.03, 'greyPaint');
    up(seat, 3.92, 4.34, ball(0.21), 14, 'globe', false, 1.15);
  },
  /** Poste recto gris con una luminaria corta hacia el camino. */
  parkPole(seat) {
    const { shapes } = seat;
    shapes.box(put(seat, 0, 0, -0.1), [0.34, 0.22, 0.34], seat.turn, 'concrete');
    shapes.tube(put(seat, 0, 0, 0.1), put(seat, 0, 0, 5.6), 0.06, 'greyPaint', 0.045);
    shapes.box(put(seat, 0.3, 0, 5.55), [0.62, 0.08, 0.2], seat.turn, 'greyPaint', true);
    shapes.box(put(seat, 0.36, 0, 5.535), [0.42, 0.015, 0.15], seat.turn, 'lampGlass', true);
  },
  /** Canchas del Parque Samanes: poste oscuro de 9 m con una cruceta sobre dos tirantes en V y dos reflectores por lado. */
  courtPole(seat) {
    const { shapes } = seat;
    skirt(seat);
    shapes.tube(put(seat, 0, 0, 0.5), put(seat, 0, 0, 9), 0.085, 'greenPaint', 0.06);
    shapes.bar(put(seat, 0, -0.75, 8.85), put(seat, 0, 0.75, 8.85), 0.07, 0.07, 'greenPaint');
    for (const d of [-1, 1]) {
      shapes.tube(put(seat, 0, 0, 8.3), put(seat, 0, d * 0.6, 8.82), 0.025, 'greenPaint');
      for (const t of [-0.55, 0.55]) {
        shapes.bar(put(seat, d * 0.08, t, 8.96), put(seat, d * 0.4, t, 8.78), 0.36, 0.07, 'greyPaint');
        shapes.bar(put(seat, d * 0.09, t, 8.9), put(seat, d * 0.39, t, 8.73), 0.3, 0.015, 'lampGlass');
      }
    }
  },
  /** Ciclovía y senderos secundarios del Parque Samanes. */
  pathPole(seat) {
    parkLamp(seat, 6, 1.3);
  },
  /** Solo el brazo: el poste de cemento que lo lleva ya está puesto (o es de la casa). */
  streetArm(seat) {
    lampArm(seat, 6, 1.3, 'greyPaint');
  },
  /** Caminos peatonales y parqueos del Parque Samanes. */
  tallPole(seat) {
    parkLamp(seat, 10, 1.7);
  },
  /** El lado este del Parque Samanes, donde están los postes más altos. */
  highPole(seat) {
    parkLamp(seat, 12, 1.9);
  },
  /** Avenida con carril de la Metrovía: poste negro en medio del parterre, con un brazo curvo para cada calzada, como alas de gaviota. */
  gull(seat) {
    const { shapes } = seat;
    up(seat, 0, 0.6, [[0.2, 0], [0.2, 0.05], [0.12, 0.12], [0.1, 0.6]], 8, 'black');
    shapes.tube(put(seat, 0, 0, 0.5), put(seat, 0, 0, 7.75), 0.085, 'black', 0.055);
    for (const d of [-1, 1]) {
      let last = put(seat, 0, 0, 7.6);
      for (let k = 1; k <= 6; k++) {
        const t = k / 6;
        const next = put(seat, 1.55 * t * d, 0, 7.6 + 0.92 * Math.sin(t * Math.PI * 0.62));
        shapes.tube(last, next, 0.05 - 0.003 * k, 'black');
        last = next;
      }
      shapes.box(put(seat, 1.82 * d, 0, 8.4), [0.62, 0.09, 0.24], seat.turn, 'black', true);
      shapes.box(put(seat, 1.84 * d, 0, 8.385), [0.44, 0.015, 0.17], seat.turn, 'lampGlass', true);
    }
  },
  /** Tubo de luz que cuelga de dos cables bajo el toldo de un mercado, atravesado a su rumbo. */
  marketTube(seat) {
    const { shapes } = seat;
    const along = seat.turn + Math.PI / 2;
    shapes.box(put(seat, 0, 0, 3.93), [1.3, 0.06, 0.15], along, 'greyPaint', true);
    shapes.box(put(seat, 0, 0, 3.89), [1.2, 0.04, 0.07], along, 'lampGlass', true);
    for (const t of [-0.55, 0.55]) shapes.tube(put(seat, 0, t, 3.98), put(seat, 0, t, 5.66), 0.008, 'black');
  },
  /** Gran Vía del Parque Samanes: poste alto verde casi negro sobre un dado, con un brazo curvo hacia el paseo. */
  avenue(seat) {
    const { shapes } = seat;
    up(seat, 0, 0.55, [[0.36, 0], [0.36, 0.3], [0.22, 0.55]], 4, 'greenPaint');
    shapes.tube(put(seat, 0, 0, 0.5), put(seat, 0, 0, 6.1), 0.085, 'greenPaint', 0.075);
    let last = put(seat, 0, 0, 5.75);
    for (let k = 1; k <= 6; k++) {
      const next = put(seat, 1.9 * (k / 6), 0, 5.75 + 0.75 * Math.sin((k / 6) * Math.PI * 0.5));
      shapes.tube(last, next, 0.045, 'greenPaint');
      last = next;
    }
    shapes.box(put(seat, 2.12, 0, 6.43), [0.5, 0.1, 0.2], seat.turn, 'greyPaint', true);
    shapes.box(put(seat, 2.12, 0, 6.415), [0.4, 0.015, 0.15], seat.turn, 'lampGlass', true);
  },
  /** Malecón del Salado: tubo ladrillo sobre un cono de acero, con un globo grande. */
  globe(seat) {
    up(seat, -0.05, 0.34, [[0.27, 0], [0.25, 0.07], [0.09, 0.39]], 14, 'steel');
    seat.shapes.tube(put(seat, 0, 0, 0.3), put(seat, 0, 0, 3.62), 0.065, 'mastBrown');
    up(seat, 3.6, 3.72, [[0.08, 0], [0.12, 0.12]], 12, 'steel');
    up(seat, 3.7, 4.26, ball(0.28), 14, 'globe', false);
  },
  /** Bolardo negro con un globo grande. */
  bollard(seat) {
    up(seat, 0, 0.82, [[0.17, 0], [0.17, 0.72], [0.19, 0.74], [0.19, 0.8], [0.12, 0.82]], 14, 'black');
    up(seat, 0.8, 1.22, ball(0.21), 14, 'globe', false);
  },
  /** Puerto Santa Ana: fuste verde oscuro con anillos y una copa de vidrio claro. */
  green(seat) {
    up(seat, 0, 3.0, [[0.17, 0], [0.17, 0.22], [0.125, 0.26], [0.115, 2.1], [0.14, 2.12], [0.14, 2.2], [0.115, 2.22], [0.11, 2.78], [0.15, 2.82], [0.15, 2.9], [0.08, 3.0]], 12, 'greenPaint');
    up(seat, 3.0, 3.42, [[0.07, 0], [0.11, 0.06], [0.24, 0.36]], 12, 'lampGlass', false);
    up(seat, 3.34, 3.46, [[0.27, 0], [0.27, 0.07], [0.05, 0.12]], 12, 'greyPaint');
  },
  /** Parque Seminario: columna de hierro verde oscuro con un globo en la punta. */
  seminario(seat) {
    up(seat, 0, 3.12, [[0.18, 0], [0.18, 0.1], [0.13, 0.16], [0.12, 0.6], [0.075, 0.7], [0.06, 2.8], [0.09, 2.84], [0.06, 2.9], [0.12, 3.06], [0.1, 3.12]], 12, 'greenPaint');
    up(seat, 3.1, 3.58, ball(0.24), 14, 'globe', false);
  },
  /** El mismo farol, corto, sobre el pedestal de una baranda. */
  greenShort(seat) {
    up(seat, 0, 1.75, [[0.14, 0], [0.14, 0.12], [0.1, 0.16], [0.092, 1.1], [0.115, 1.12], [0.115, 1.2], [0.092, 1.22], [0.09, 1.55], [0.125, 1.58], [0.125, 1.66], [0.07, 1.75]], 12, 'greenPaint');
    up(seat, 1.75, 2.1, [[0.06, 0], [0.09, 0.05], [0.2, 0.3]], 12, 'lampGlass', false);
    up(seat, 2.03, 2.14, [[0.225, 0], [0.225, 0.06], [0.04, 0.11]], 12, 'greyPaint');
  },
};

/** Arco de cancha: postes blancos, soportes y su red. `width` × `height` por dentro; mira hacia la cancha. */
function goal(seat: Seat, width: number, height: number, depth: number, r: number): void {
  const { shapes } = seat;
  const post = (s: number, t: number, y: number): Vec => put(seat, s, t, y);
  for (const e of [-1, 1]) {
    const t = (width / 2 + r) * e;
    shapes.tube(post(0, t, 0), post(0, t, height + r), r, 'signWhite');
    shapes.tube(post(0, t, height), post(-depth * 0.45, t, height), r * 0.5, 'signWhite');
    shapes.tube(post(-depth * 0.45, t, height), post(-depth, t, 0), r * 0.5, 'signWhite');
    shapes.net(post(0, t, 0), post(-depth * 0.7, t, 0), 0.02, height, 'signWhite');
  }
  shapes.tube(post(0, -width / 2 - r, height + r), post(0, width / 2 + r, height + r), r, 'signWhite');
  shapes.tube(post(-depth, -width / 2, 0.03), post(-depth, width / 2, 0.03), r * 0.5, 'signWhite');
  shapes.net(post(-depth * 0.7, -width / 2, 0), post(-depth * 0.7, width / 2, 0), 0.02, height, 'signWhite');
}

/** Banca de listones: `legs` y `slats` dicen de qué es. */
function bench(seat: Seat, legs: LookName, slats: LookName, length: number): void {
  const { shapes } = seat;
  for (const t of [-length / 2 + 0.18, length / 2 - 0.18]) {
    shapes.bar(put(seat, -0.2, t, 0), put(seat, -0.2, t, 0.4), 0.05, 0.05, legs, seat.turn);
    shapes.bar(put(seat, 0.2, t, 0), put(seat, 0.2, t, 0.4), 0.05, 0.05, legs, seat.turn);
    shapes.bar(put(seat, -0.26, t, 0.4), put(seat, 0.26, t, 0.4), 0.05, 0.045, legs);
    shapes.bar(put(seat, -0.22, t, 0.4), put(seat, -0.36, t, 0.86), 0.05, 0.045, legs);
    shapes.bar(put(seat, -0.24, t, 0.62), put(seat, 0.2, t, 0.62), 0.05, 0.035, legs);
    shapes.bar(put(seat, 0.2, t, 0.4), put(seat, 0.2, t, 0.63), 0.05, 0.035, legs, seat.turn);
  }
  for (let k = 0; k < 4; k++) shapes.bar(put(seat, -0.18 + k * 0.125, -length / 2, 0.44), put(seat, -0.18 + k * 0.125, length / 2, 0.44), 0.1, 0.035, slats);
  for (let k = 0; k < 3; k++) shapes.bar(put(seat, -0.24 - k * 0.04, -length / 2, 0.56 + k * 0.13), put(seat, -0.24 - k * 0.04, length / 2, 0.56 + k * 0.13), 0.035, 0.1, slats);
}

function pole(seat: Seat, height: number, r: number, look: LookName): void {
  up(seat, 0, 0.3, [[r * 3, 0], [r * 3, 0.3]], 12, 'concrete');
  seat.shapes.tube(put(seat, 0, 0, 0.25), put(seat, 0, 0, height), r, look, r * 0.55);
  up(seat, height, height + r * 2.4, ball(r * 1.2), 8, look, false);
}

/** Bandera al viento: franjas iguales de arriba a abajo; con `stars`, estrellas blancas en la del medio. */
function flag(seat: Seat, top: number, length: number, height: number, stripes: LookName[], stars = 0): void {
  const cols = 12;
  const cloth = (u: number, v: number, off = 0): Vec => put(seat, 0.12 + u * length * 0.96, Math.sin(u * 7 + v * 0.8) * 0.09 * length * Math.sqrt(u) + off, top - 0.25 - v * height - u * u * 0.12 * height);
  const rows = stripes.length;
  const grid = Array.from({ length: rows + 1 }, (_, i) => Array.from({ length: cols + 1 }, (_, j) => cloth(j / cols, i / rows)));
  for (const side of [1, -1] as const) {
    seat.shapes.surface(grid, side, (i) => stripes[i]);
    for (let k = 0; k < stars; k++) {
      const [cu, cv, r] = [0.5 + (k - (stars - 1) / 2) * 0.24, 0.5, 0.4 / rows];
      const tip = (n: number): Vec => {
        const a = -Math.PI / 2 + (n * Math.PI) / 5;
        const l = r * (n % 2 ? 0.4 : 1);
        return cloth(cu + (Math.cos(a) * l * height) / length, cv + Math.sin(a) * l, side * 0.03);
      };
      const out = put(seat, 0, side, 0);
      const n: Vec = [out[0] - seat.at[0], 0, out[2] - seat.at[2]];
      for (let m = 0; m < 5; m++) seat.shapes.face([cloth(cu, cv, side * 0.03), tip(m * 2 - 1), tip(m * 2), tip(m * 2 + 1)], n, 'signWhite');
    }
  }
}

/** Mesa cuadrada de café con cuatro sillas de tubo y espaldar de listones. */
function cafe(seat: Seat, chairs: LookName): void {
  const { shapes } = seat;
  shapes.box(put(seat, 0, 0, 0.71), [0.72, 0.03, 0.72], seat.turn, 'tableTop', true);
  shapes.tube(put(seat, 0, 0, 0), put(seat, 0, 0, 0.71), 0.035, 'steel');
  for (const e of [-1, 1]) shapes.bar(put(seat, -0.25 * e, -0.25, 0.02), put(seat, 0.25 * e, 0.25, 0.02), 0.05, 0.03, 'steel');
  for (let k = 0; k < 4; k++) {
    // Cada silla, un poco girada y corrida: nadie las deja en fila.
    const a = seat.turn + (k * Math.PI) / 2 + Math.sin(seat.at[0] * 3 + k * 2.4) * 0.16;
    const off = 0.68 + Math.sin(seat.at[2] * 5 + k * 1.7) * 0.07;
    const chair: Seat = { shapes, at: [seat.at[0] + Math.cos(a) * off, seat.at[1], seat.at[2] + Math.sin(a) * off], turn: a };
    for (const t of [-0.21, 0.21]) {
      shapes.tube(put(chair, -0.2, t, 0), put(chair, -0.16, t, 0.44), 0.014, chairs);
      shapes.tube(put(chair, 0.28, t, 0), put(chair, 0.17, t, 0.44), 0.014, chairs);
      shapes.tube(put(chair, 0.17, t, 0.42), put(chair, 0.27, t, 0.82), 0.014, chairs);
    }
    shapes.bar(put(chair, -0.18, 0, 0.45), put(chair, 0.2, 0, 0.44), 0.42, 0.02, chairs, 0);
    for (const y of [0.62, 0.76]) shapes.bar(put(chair, 0.21 + (y - 0.6) * 0.25, -0.21, y), put(chair, 0.21 + (y - 0.6) * 0.25, 0.21, y), 0.015, 0.08, chairs);
  }
}

/** Foco tibio colgado de un alero. */
const bulb = (seat: Seat, s: number, t: number, y: number): void => seat.shapes.tube(put(seat, s, t, y), put(seat, s, t, y + 0.07), 0.045, 'globe');

/** La banca curva: radio de su eje, cuánto abarca (rad) y en cuántos tramos. */
const ARC_BENCH = { r: 3.65, sweep: 1.9, parts: 12 };

interface Piece {
  make(seat: Seat): void;
  /** Lo que estorba: medio largo a lo ancho, radio y alto. */
  solid: [across: number, radius: number, height: number];
  /** Si solo estorban sus patas: dónde van (`s`, `t`). */
  legs?: Point[];
}

const PIECES: Record<PieceName, Piece> = {
  cafeSteel: { make: (seat) => cafe(seat, 'steel'), solid: [0, 0.8, 0.8] },
  cafeYellow: { make: (seat) => cafe(seat, 'chairYellow'), solid: [0, 0.8, 0.8] },
  cafeCoral: { make: (seat) => cafe(seat, 'chairCoral'), solid: [0, 0.8, 0.8] },
  /** Carpa blanca de 3 × 3 m, a cuatro aguas, con su faldón. */
  whiteTent: {
    make(seat) {
      const { shapes } = seat;
      const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => [s * 1.5, t * 1.5] as Point);
      const top = put(seat, 0, 0, 3.25);
      ring.forEach(([s, t], k) => {
        const [q, r] = ring[(k + 1) % 4];
        const [a, b] = [put(seat, s, t, 2.35), put(seat, q, r, 2.35)];
        const out: Vec = [(a[0] + b[0]) / 2 - top[0], 1, (a[2] + b[2]) / 2 - top[2]];
        const down = (p: Vec): Vec => [p[0], p[1] - 0.24, p[2]];
        for (const e of [1, -1]) {
          const n: Vec = [out[0] * e, out[1] * e, out[2] * e];
          shapes.face([a, b, top], n, 'sailWhite');
          shapes.face([down(a), down(b), b, a], [n[0], 0, n[2]], 'sailWhite');
        }
        shapes.tube(put(seat, s * 0.97, t * 0.97, 0), put(seat, s * 0.97, t * 0.97, 2.35), 0.03, 'whiteMetal');
        bulb(seat, s * 0.6, t * 0.6, 2.42);
      });
    },
    solid: [0, 0.06, 2.3],
    legs: [[-1.45, -1.45], [1.45, -1.45], [1.45, 1.45], [-1.45, 1.45]],
  },
  /** Claraboya redonda de la terraza del Salado: tambor de tablones, borde claro y vidrio en gajos. */
  skylight: {
    make(seat) {
      up(seat, 0, 0.42, [[2.3, 0], [2.3, 0.3]], 32, 'plankRed');
      up(seat, 0.3, 0.44, [[2.36, 0], [2.36, 0.1], [1.92, 0.14]], 32, 'creamConcrete');
      up(seat, 0.42, 0.45, [[1.94, 0], [0.01, 0.03]], 32, 'skyGlass');
      for (let k = 0; k < 3; k++) {
        const off = (k - 1) * 1.05;
        const half = Math.sqrt(1.9 * 1.9 - off * off);
        seat.shapes.bar(put(seat, off, -half, 0.452), put(seat, off, half, 0.452), 0.03, 0.02, 'greyPaint');
      }
      seat.shapes.bar(put(seat, -1.9, 0, 0.452), put(seat, 1.9, 0, 0.452), 0.03, 0.02, 'greyPaint');
    },
    solid: [0, 2.36, 0.5],
  },
  /** Banca curva alrededor de la claraboya: dos muros de concreto y asiento de listones. El pie es el centro del arco. */
  arcBench: {
    make(seat) {
      const { shapes } = seat;
      const { r, sweep, parts } = ARC_BENCH;
      const at = (q: number, k: number, y: number): Vec => put(seat, Math.cos((k / parts - 0.5) * sweep) * q, Math.sin((k / parts - 0.5) * sweep) * q, y);
      const rows = (list: [number, number][]): Vec[][] => list.map(([q, y]) => Array.from({ length: parts + 1 }, (_, k) => at(q, k, y)));
      for (const [a, b] of [[-0.27, -0.16], [0.16, 0.27]]) {
        shapes.surface(rows([[r + a, 0], [r + a, 0.42]]), -1, () => 'wornConcrete');
        shapes.surface(rows([[r + b, 0], [r + b, 0.42]]), 1, () => 'wornConcrete');
      }
      for (const q of [-0.19, 0, 0.19]) for (let k = 0; k < parts; k++) shapes.bar(at(r + q, k, 0.44), at(r + q, k + 1, 0.44), 0.16, 0.05, 'plankRed');
      for (const k of [0, parts]) {
        const [a, b] = [at(r - 0.27, k, 0), at(r + 0.27, k, 0)];
        const out: Vec = [at(r, k ? parts + 1 : -1, 0)[0] - at(r, k, 0)[0], 0, at(r, k ? parts + 1 : -1, 0)[2] - at(r, k, 0)[2]];
        shapes.face([a, b, [b[0], b[1] + 0.42, b[2]], [a[0], a[1] + 0.42, a[2]]], out, 'wornConcrete');
      }
    },
    solid: [0, 0.32, 0.5],
    legs: Array.from({ length: 21 }, (_, k): Point => [Math.cos((k / 20 - 0.5) * ARC_BENCH.sweep) * ARC_BENCH.r, Math.sin((k / 20 - 0.5) * ARC_BENCH.sweep) * ARC_BENCH.r]),
  },
  /** Quiosco redondo del Salado: barra roja, alero claro y tambor de borde rojo. Sin letrero. */
  roundKiosk: {
    make(seat) {
      const N = 20;
      up(seat, 0, 1.12, [[2.6, 0], [2.6, 1.05]], N, 'kioskRed');
      up(seat, 1.05, 1.13, [[2.3, 0], [2.78, 0], [2.78, 0.07], [2.3, 0.08]], N, 'steelSheet');
      up(seat, 0, 2.75, [[1.5, 0], [1.5, 2.75]], 12, 'boxDark');
      up(seat, 2.55, 3.15, [[4.1, 0], [2.95, 0.6]], N, 'whiteMetal');
      up(seat, 2.5, 3.1, [[4.1, 0], [4.1, 0.05]], N, 'whiteMetal');
      up(seat, 2.52, 3.1, [[1.5, 0.2], [4.08, 0]], N, 'whiteMetal');
      up(seat, 3.1, 3.9, [[2.95, 0], [3.02, 0.04], [3.02, 0.62], [3.08, 0.66], [3.08, 0.76], [2.9, 0.78]], N, 'kioskRed');
      up(seat, 3.86, 3.95, [[2.92, 0], [0.01, 0.08]], N, 'whiteMetal');
      for (let k = 0; k < 8; k++) {
        const a = ((k + 0.5) / 8) * Math.PI * 2;
        const [s, t] = [Math.cos(a) * 2.68, Math.sin(a) * 2.68];
        seat.shapes.tube(put(seat, s, t, 0), put(seat, s, t, 2.75), 0.045, 'steel');
        for (const e of [-0.13, 0.13]) bulb(seat, Math.cos(a + e) * 3.9, Math.sin(a + e) * 3.9, 2.44);
      }
    },
    solid: [0, 2.85, 3.9],
  },
  woodBench: { make: (seat) => bench(seat, 'black', 'benchWood', 1.8), solid: [0.85, 0.28, 0.6] },
  goal: { make: (seat) => goal(seat, 7.32, 2.44, 2, 0.06), solid: [3.66, 0.1, 2.44] },
  smallGoal: { make: (seat) => goal(seat, 4, 2, 1.2, 0.045), solid: [2, 0.1, 2] },
  /** Juego infantil: una torre con techo a cuatro aguas, su tobogán y su escalera. */
  playTower: {
    make(seat) {
      const { shapes } = seat;
      for (const s of [-0.7, 0.7]) for (const t of [-0.7, 0.7]) shapes.tube(put(seat, s, t, 0), put(seat, s, t, 2.9), 0.055, 'tileBlue');
      shapes.box(put(seat, 0, 0, 1.4), [1.5, 0.08, 1.5], seat.turn, 'tileYellow', true);
      for (const t of [-0.7, 0.7]) shapes.box(put(seat, 0, t, 1.5), [1.4, 0.6, 0.05], seat.turn, 'tileRed', true);
      const [top, ...foot] = [put(seat, 0, 0, 3.7), put(seat, -0.95, -0.95, 2.8), put(seat, 0.95, -0.95, 2.8), put(seat, 0.95, 0.95, 2.8), put(seat, -0.95, 0.95, 2.8)];
      foot.forEach((p, k) => {
        const q = foot[(k + 1) % 4];
        const out: Vec = [(p[0] + q[0]) / 2 - top[0], 0.6, (p[2] + q[2]) / 2 - top[2]];
        shapes.face([p, q, top], out, 'tileRed');
        shapes.face([p, q, top], [-out[0], -0.6, -out[2]], 'tileRed');
      });
      for (const side of [1, -1]) shapes.face([put(seat, 0.75, -0.3, 1.45), put(seat, 0.75, 0.3, 1.45), put(seat, 3, 0.3, 0.25), put(seat, 3, -0.3, 0.25)], [0, side, 0], 'tileYellow');
      for (const t of [-0.3, 0.3]) shapes.bar(put(seat, 0.75, t, 1.55), put(seat, 3, t, 0.35), 0.04, 0.2, 'tileYellow');
      for (let k = 1; k < 5; k++) shapes.tube(put(seat, -1.5 + k * 0.17, -0.3, k * 0.3), put(seat, -1.5 + k * 0.17, 0.3, k * 0.3), 0.025, 'greyPaint');
      for (const t of [-0.3, 0.3]) shapes.tube(put(seat, -1.5, t, 0), put(seat, -0.72, t, 1.45), 0.03, 'greyPaint');
    },
    solid: [0.8, 0.8, 1.4],
  },
  /** Columpio de dos asientos. */
  swing: {
    make(seat) {
      const { shapes } = seat;
      for (const t of [-1.5, 1.5]) for (const s of [-0.9, 0.9]) shapes.tube(put(seat, s, t, 0), put(seat, 0, t, 2.3), 0.045, 'tileRed');
      shapes.tube(put(seat, 0, -1.5, 2.3), put(seat, 0, 1.5, 2.3), 0.05, 'tileBlue');
      for (const t of [-0.65, 0.65]) {
        for (const e of [-0.22, 0.22]) shapes.tube(put(seat, 0, t + e, 2.3), put(seat, 0, t + e, 0.5), 0.012, 'black');
        shapes.box(put(seat, 0, t, 0.46), [0.2, 0.05, 0.5], seat.turn, 'black', true);
      }
    },
    solid: [0.2, 1.5, 2],
  },
  /** Bote a pedal: dos flotadores, un piso, dos asientos y una caña. */
  pedalBoat: {
    make(seat) {
      const { shapes } = seat;
      for (const e of [-0.55, 0.55]) {
        shapes.box(put(seat, -0.1, e, -0.14), [2.2, 0.38, 0.42], seat.turn, 'seatYellow', true);
        shapes.face([put(seat, 1, e - 0.21, 0.24), put(seat, 1, e + 0.21, 0.24), put(seat, 1.4, e, 0.26)], [0, 1, 0], 'seatYellow');
        shapes.box(put(seat, -0.25, e * 0.6, 0.3), [0.45, 0.1, 0.5], seat.turn, 'signWhite', true);
        shapes.box(put(seat, -0.5, e * 0.6, 0.35), [0.08, 0.5, 0.5], seat.turn, 'signWhite', true);
      }
      shapes.box(put(seat, -0.1, 0, 0.2), [1.7, 0.06, 0.9], seat.turn, 'signWhite', true);
      shapes.tube(put(seat, 0.25, 0, 0.2), put(seat, 0.12, 0, 0.75), 0.02, 'black');
    },
    solid: [0.7, 1.1, 1],
  },
  hoop: {
    make(seat) {
      const { shapes } = seat;
      shapes.tube(put(seat, -1.4, 0, 0), put(seat, -1.4, 0, 3), 0.08, 'black');
      shapes.tube(put(seat, -1.4, 0, 3), put(seat, 0, 0, 3.3), 0.06, 'black');
      shapes.box(put(seat, 0.02, 0, 2.9), [0.05, 1.05, 1.8], seat.turn, 'signWhite', true);
      const ring = Array.from({ length: 9 }, (_, k) => put(seat, 0.3 + Math.cos((k / 4) * Math.PI) * 0.23, Math.sin((k / 4) * Math.PI) * 0.23, 3.05));
      for (let k = 1; k < ring.length; k++) shapes.tube(ring[k - 1], ring[k], 0.012, 'redPaint');
    },
    solid: [0, 0.15, 3],
  },
  ironBench: { make: (seat) => bench(seat, 'black', 'black', 1.6), solid: [0.75, 0.28, 0.6] },
  greenBench: { make: (seat) => bench(seat, 'greenPaint', 'greenPaint', 1.6), solid: [0.75, 0.28, 0.6] },
  bin: {
    make(seat) {
      up(seat, 0.06, 0.86, [[0.21, 0], [0.23, 0.02], [0.24, 0.74], [0.25, 0.76], [0.25, 0.8]], 14, 'navy');
      up(seat, 0, 0.08, [[0.18, 0], [0.18, 0.08]], 12, 'black');
      up(seat, 0.84, 1.02, [[0.24, 0], [0.24, 0.03], [0.12, 0.17], [0.02, 0.18]], 14, 'navy');
    },
    solid: [0, 0.27, 1],
  },
  post: { make: (seat) => up(seat, 0, 0.75, [[0.09, 0], [0.09, 0.62], [0.105, 0.64], [0.105, 0.7], [0.04, 0.75]], 12, 'greyPaint'), solid: [0, 0.12, 0.75] },
  /** Macetero redondo de acero inoxidable, con su tierra; la planta va aparte. */
  steelPot: {
    make(seat) {
      up(seat, 0, 0.72, [[0.56, 0], [0.56, 0.05], [0.6, 0.055], [0.6, 0.68], [0.625, 0.69], [0.625, 0.72], [0.57, 0.72], [0.56, 0.62]], 24, 'steelSheet');
      const rim = Array.from({ length: 12 }, (_, k) => put(seat, Math.cos((k / 12) * Math.PI * 2) * 0.57, Math.sin((k / 12) * Math.PI * 2) * 0.57, 0.63));
      seat.shapes.face(rim, [0, 1, 0], 'soil');
    },
    solid: [0, 0.65, 0.72],
  },
  /** Asta verde vacía, y con la bandera del Ecuador. */
  greenPole: { make: (seat) => pole(seat, 11, 0.07, 'greenPaint'), solid: [0, 0.12, 3] },
  flagEcuador: {
    make(seat) {
      pole(seat, 11, 0.07, 'greenPaint');
      flag(seat, 11, 2.7, 1.8, ['flagYellow', 'flagYellow', 'flagBlue', 'flagRed']);
    },
    solid: [0, 0.12, 3],
  },
  /** Asta alta de la plaza, con la bandera de Guayaquil: celeste y blanca, con tres estrellas. */
  flagGuayaquil: {
    make(seat) {
      pole(seat, 20, 0.16, 'whitePaint');
      flag(seat, 20, 6, 3.75, ['flagSky', 'signWhite', 'flagSky', 'signWhite', 'flagSky'], 3);
    },
    solid: [0, 0.3, 3],
  },
  /** Vela azul marino de metal, a media altura, como las que marcan el paseo de la Plaza Cívica. */
  sail: {
    make(seat) {
      const { shapes } = seat;
      const [a, b, c] = [put(seat, -0.75, 0, 0.12), put(seat, 0.75, 0, 0.12), put(seat, -0.3, 0, 1.15)];
      const out = Math.sin(seat.turn);
      const across = Math.cos(seat.turn);
      const thick = (p: Vec, s: number): Vec => [p[0] - out * 0.07 * s, p[1], p[2] + across * 0.07 * s];
      for (const s of [-1, 1]) shapes.face([thick(a, s), thick(b, s), thick(c, s)], [-out * s, 0, across * s], 'navy');
      for (const [p, q] of [[a, c], [c, b]]) shapes.face([thick(p, -1), thick(q, -1), thick(q, 1), thick(p, 1)], [(p[0] + q[0]) / 2 - put(seat, -0.1, 0, 0)[0], 0.5, (p[2] + q[2]) / 2 - put(seat, -0.1, 0, 0)[2]], 'navy');
      shapes.box(put(seat, 0, 0, 0), [1.7, 0.12, 0.34], seat.turn, 'whitePaint');
    },
    solid: [0, 0.6, 1],
  },
};

export const isLamp = (name: string): name is LampName => name in LAMP;

const pieceOf = (name: string): Piece => {
  const piece = PIECES[name as PieceName];
  if (!piece) throw new Error(`No hay una pieza "${name}" para config/grounds/structures/`);
  return piece;
};

/** Solo el dibujo de un mueble. */
export function drawPiece(shapes: Shapes, name: string, at: Vec, turn: number): void {
  shapes.floor = at[1];
  pieceOf(name).make({ shapes, at, turn });
}

/** Solo lo que un mueble estorba. Es un mueble (`prop`): los ajustes pueden apagar su choque. */
export function blockPiece(walk: Walkable, name: string, at: Vec, turn: number): void {
  const { solid, legs } = pieceOf(name);
  const [across, radius, height] = solid;
  const spot = (s: number, t: number): Point => [at[0] + Math.cos(turn) * s - Math.sin(turn) * t, at[2] + Math.sin(turn) * s + Math.cos(turn) * t];
  if (legs) for (const [s, t] of legs) walk.post(spot(s, t), radius, at[1], height, true);
  else walk.wall(spot(0, -across), spot(0, across), [at[1], at[1]], height, radius, true);
}

/** Pone un farol o un mueble con el pie en `at`, mirando hacia `turn` (rad). Los faroles devuelven su luz. */
export function placePiece(shapes: Shapes, walk: Walkable, name: string, at: Vec, turn: number, floor = at[1]): Light | null {
  const seat = { shapes, at, turn };
  shapes.floor = floor;
  if (isLamp(name)) {
    LAMP[name](seat);
    const { light, solid } = LAMPS[name];
    // El que cuelga no tiene poste: se pasa por debajo.
    if (solid) walk.post([at[0], at[2]], solid / 2 + 0.05, at[1], light.height, true);
    const [x, , z] = put(seat, light.reach ?? 0, 0, 0);
    return { x, z, y: floor, h: at[1] + light.height - floor, arm: turn, power: light.power, led: light.led, spread: light.spread, aimed: light.aimed };
  }
  pieceOf(name).make(seat);
  blockPiece(walk, name, at, turn);
  return null;
}
