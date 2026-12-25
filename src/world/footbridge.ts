import * as THREE from 'three/webgpu';
import { Batch, type Glow, type Surface, colorsOf, glowOf, patternOf } from './monumentParts';
import type { Finish } from '../render/monumentMaterial';
import type { PlaceKit, PlaceSite, PlaceType } from './placeKit';

/** Lo que se pinta en el tablero: rayas por el medio y barras a lo ancho junto a un borde. */
interface Marks {
  color: string;
  /** Raya, hueco y ancho; y a cuánto del medio va (m, + al sur). */
  centre: [dash: number, gap: number, width: number, at: number];
  /** Barra (a lo ancho y a lo largo), hueco y a cuánto de la baranda. */
  edge: [across: number, along: number, gap: number, inset: number];
  /** Cuánto se separa del piso. */
  lift: number;
}

/**
 * Una pasarela sobre una avenida (tipo `footbridge`, config/sites/<archivo>.json): viga cajón de paneles con los
 * costados redondeados, tres pilares con capitel, baranda de vidrio y, en cada punta, una torre de ascensor con
 * una escalera metálica de tres tramos al costado sur. El eje x va a lo largo del tablero desde el pilar del
 * medio; z, hacia el costado de las escaleras. Medidas en m.
 */
/** Un puente de los datos que se dibuja modelado: un punto (x, z) de su eje y cuánto se corre para caer en el modelado (m). */
export interface Crossing {
  at: readonly [number, number];
  shift: readonly [number, number];
}

export interface FootbridgeFile {
  name: string;
  /** De dónde salió cada cosa, con su fecha. */
  sources: string[];
  /** Un punto (x, z del mundo) sobre el eje del puente de los datos que esta reemplaza. */
  replaces: [number, number];
  /** Contornos (x a lo largo del tablero, z hacia un lado) sin edificios, árboles ni postes de los datos: la planta de sus propias torres, que los datos traen como casa. */
  clear?: [number, number][][];
  /** Dónde van los tres pilares (m del eje). */
  piers: [number, number, number];
  /** Ancho que se camina y lo que queda libre entre la calle y la viga. */
  width: number;
  clearance: number;
  /** Cuánto se entierra lo que toca el suelo. */
  bury: number;
  /** La viga: alto, cuánto sale el costado, el bordillo [ancho, alto], cada cuánto hay junta y su ancho, y cuánto pasa del último pilar. */
  girder: { depth: number; bulge: number; upstand: [number, number]; panel: number; joint: number; end: number };
  /** Barandas: alto, lado del parante y del pasamanos, y cada cuánto va un parante en las de barras. */
  railing: { height: number; post: number; rail: number; every: number };
  /** Pilares: sección [a lo largo, a lo ancho] y capitel (cuánto se abre a lo largo, su alto y su canto). */
  pier: { shaft: [number, number]; cap: { along: number; height: number; band: number } };
  /**
   * Torres: de qué m a qué m del pilar va el techo, sus columnas, alto libre, canto y vuelo del techo; el pozo del
   * ascensor [desde, hasta, fondo]; con `glazed` es de vidrio con marco, si no, macizo con celosía; `screen`, alto de las celosías de la escalera (0 = sin ellas).
   */
  tower: { from: number; to: number; column: number; height: number; fascia: number; overhang: number; shaft: [number, number, number]; glazed: boolean; frame: number; screen: number };
  /** Escaleras: de cada pilar al descanso de adentro, los dos descansos, el largo y el ancho de un tramo, lo que hay entre la galería y la escalera y entre tramos, los peldaños de un tramo, el grueso de descansos y peldaños, las zancas [ancho, alto] y los parantes del marco. */
  stairs: { from: number; landing: [number, number]; run: number; lane: number; gap: number; between: number; steps: number; slab: number; tread: number; stringer: [number, number]; frame: number };
  /** Postes sobre la baranda: cada cuánto, alto, brazo, luminaria [largo, alto, ancho] y su luz. */
  lamps: { every: number; height: number; arm: number; rise: number; post: number; head: [number, number, number]; glow: Glow };
  marks: Marks | null;
  /** Grueso con que ataja una baranda y en cuántas partes se pisa cada peldaño. */
  physics: { rail: number; slices: number };
  /** Hasta dónde se ven las barandas y peldaños, y lo pintado y los postes. */
  near: { stairs: number; deck: number };
  glass: Finish;
  /** Dibujos de los muros y de las celosías (monumentParts.ts → PATTERN). */
  patterns: { wall: string; louver: string };
  colors: Record<'panel' | 'belly' | 'pier' | 'tower' | 'roof' | 'steel' | 'floor' | 'glass' | 'louver' | 'door' | 'lens', string>;
}

function check(f: FootbridgeFile, where: string): void {
  if (!(f.sources?.length > 0)) throw new Error(`${where}: falta "sources"`);
  const [west, middle, east] = f.piers;
  if (!(west < middle && middle < east)) throw new Error(`${where}: "piers" va de oeste a este`);
  for (const [name, v] of Object.entries({ width: f.width, clearance: f.clearance, panel: f.girder.panel, 'railing.every': f.railing.every, 'lamps.every': f.lamps.every, steps: f.stairs.steps, slices: f.physics.slices })) {
    if (!(v > 0)) throw new Error(`${where}: "${name}" tiene que ser mayor que 0`);
  }
  patternOf(f.patterns.wall);
  patternOf(f.patterns.louver);
}

type Colors = Record<keyof FootbridgeFile['colors'], THREE.Color>;
const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Una caja por sus lados (en cualquier orden). */
function slab(b: Batch, [x0, x1]: readonly number[], [y0, y1]: readonly number[], [z0, z1]: readonly number[], color: THREE.Color, surface: Surface = {}): void {
  b.box(new THREE.Matrix4().makeTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), color, surface);
}

/** Una barra de sección w (de lado) × h, del punto p al q. */
function beam(b: Batch, p: THREE.Vector3, q: THREE.Vector3, w: number, h: number, color: THREE.Color): void {
  const along = q.clone().sub(p);
  const length = along.length();
  if (length < 1e-3) return;
  along.divideScalar(length);
  const side = along.clone().cross(UP);
  if (side.lengthSq() < 1e-6) side.set(0, 0, 1);
  side.normalize();
  const m = new THREE.Matrix4().makeBasis(along, side.clone().cross(along), side).setPosition(p.clone().add(q).multiplyScalar(0.5));
  b.box(m, length, h, w, color);
}

/** Tronco de pirámide derecho: medio lado (x, z) abajo y arriba. */
function taper(b: Batch, x: number, [y0, y1]: readonly number[], [ax, az]: readonly number[], [bx, bz]: readonly number[], color: THREE.Color, surface: Surface): void {
  const at = (sx: number, sz: number, top: boolean): THREE.Vector3 => (top ? V(x + sx * bx, y1, sz * bz) : V(x + sx * ax, y0, sz * az));
  for (const [[px, pz], [qx, qz]] of [[[-1, 1], [1, 1]], [[1, 1], [1, -1]], [[1, -1], [-1, -1]], [[-1, -1], [-1, 1]]]) {
    b.quad(at(px, pz, false), at(qx, qz, false), at(qx, qz, true), at(px, pz, true), color, surface);
  }
}

/** Contorno de la viga (z, y desde el piso), del pie de la baranda sur por abajo hasta el de la norte; `belly`: el lado mira al suelo. */
function outline(f: FootbridgeFile): { z: number; y: number; belly: boolean }[] {
  const { depth, bulge, upstand } = f.girder;
  const half = f.width / 2;
  const round = [[upstand[0], upstand[1]], [0.68 * bulge, 0.02 * depth], [0.95 * bulge, -0.2 * depth], [bulge, -0.42 * depth], [0.84 * bulge, -0.66 * depth], [0.42 * bulge, -0.86 * depth], [-0.2 * bulge, -0.96 * depth], [-0.8 * bulge, -depth]];
  const south = [{ z: half, y: 0 }, { z: half, y: upstand[1] }, ...round.map(([z, y]) => ({ z: half + z, y }))];
  return [...south, ...south.map(({ z, y }) => ({ z: -z, y })).reverse()].map((p, k, all) => ({ ...p, belly: k === all.length / 2 - 1 }));
}

/** Lo que hace falta para armar cada parte. */
interface Work {
  f: FootbridgeFile;
  c: Colors;
  kit: PlaceKit;
  /** Lo que se ve de lejos, y el vidrio. */
  stone: Batch;
  glass: Batch;
  /** Altura del piso del tablero (mundo). */
  top: number;
}

/** La viga entre x0 y x1: panel por panel, con una junta oscura entre uno y otro, y sus dos tapas. */
function girder({ f, c, stone, top }: Work, x0: number, x1: number): void {
  const line = outline(f);
  const { panel, joint } = f.girder;
  const normals = line.slice(1).map((q, k) => V(0, q.z - line[k].z, line[k].y - q.y).normalize());
  /** La normal en un punto: la media de sus dos lados, si no hay una arista entre ellos. */
  const soft = (side: number, other: number): THREE.Vector3 => {
    const [a, b] = [normals[side], normals[other]];
    return b && a.dot(b) > 0.7 ? a.clone().add(b).normalize() : a;
  };
  const strip = (a: number, b: number, shade: number): void => {
    let arc = 0;
    for (let k = 0; k + 1 < line.length; k++) {
      const [p, q] = [line[k], line[k + 1]];
      const next = arc + Math.hypot(q.z - p.z, q.y - p.y);
      const [n0, n1] = [soft(k, k - 1), soft(k, k + 1)];
      const paint = (p.belly ? c.belly : c.panel).clone().multiplyScalar(shade);
      stone.sheet([V(a, top + q.y, q.z), V(b, top + q.y, q.z), V(b, top + p.y, p.z), V(a, top + p.y, p.z)], [n1, n1, n0, n0], [0, 1, 2, 0, 2, 3], paint, { ao: p.belly ? 0.7 : 1 }, [a, next, b, next, b, arc, a, arc]);
      arc = next;
    }
  };
  const count = Math.max(1, Math.round((x1 - x0) / panel));
  const step = (x1 - x0) / count;
  for (let k = 0; k < count; k++) {
    strip(x0 + k * step, x0 + (k + 1) * step - joint, 1);
    strip(x0 + (k + 1) * step - joint, x0 + (k + 1) * step, 0.45);
  }
  for (const [x, facing] of [[x0, -1], [x1, 1]]) {
    const heart = V(x, top - f.girder.depth / 2, 0);
    for (let k = 0; k + 1 < line.length; k++) {
      const [p, q] = [line[k], line[k + 1]].map(({ z, y }) => V(x, top + y, z));
      if (facing > 0) stone.tri(heart, p, q, c.belly);
      else stone.tri(heart, q, p, c.belly);
    }
  }
}

/** Baranda de barras de p a q (los pies): parantes, pasamanos y dos barras. */
function bars(b: Batch, p: THREE.Vector3, q: THREE.Vector3, { f, c }: Work): void {
  const { height, post, rail, every } = f.railing;
  const lift = (v: THREE.Vector3, y: number): THREE.Vector3 => V(v.x, v.y + y, v.z);
  const count = Math.max(1, Math.round(p.distanceTo(q) / every));
  for (let k = 0; k <= count; k++) {
    const foot = p.clone().lerp(q, k / count);
    slab(b, [foot.x - post / 2, foot.x + post / 2], [foot.y, foot.y + height], [foot.z - post / 2, foot.z + post / 2], c.steel);
  }
  for (const [share, size] of [[1, rail], [0.66, rail / 2], [0.33, rail / 2]]) beam(b, lift(p, height * share), lift(q, height * share), size, size, c.steel);
}

/** Lo que ataja esa baranda: en una pendiente, por partes. */
function fence(site: PlaceSite, p: THREE.Vector3, q: THREE.Vector3, f: FootbridgeFile): void {
  const parts = Math.max(1, Math.ceil(Math.abs(q.y - p.y) / 0.5));
  const half = Math.hypot(q.x - p.x, q.z - p.z) / parts / 2;
  const angle = Math.atan2(q.z - p.z, q.x - p.x);
  for (let k = 0; k < parts; k++) {
    const [a, b] = [p.clone().lerp(q, k / parts), p.clone().lerp(q, (k + 1) / parts)];
    site.box((a.x + b.x) / 2, (a.z + b.z) / 2, half, f.physics.rail / 2, angle, Math.max(a.y, b.y) + f.railing.height, false, Math.min(a.y, b.y));
  }
}

/** Un pilar: fuste, capitel que se abre a lo largo del tablero y su canto. */
function pier({ f, c, kit, stone, top }: Work, x: number, site: PlaceSite): void {
  const { shaft, cap } = f.pier;
  const [hx, hz] = [shaft[0] / 2, shaft[1] / 2];
  const wide = Math.max(hz, (f.width / 2) * 0.86);
  const under = top - f.girder.depth;
  const ground = kit.terrain(x, 0);
  const wall: Surface = { pattern: patternOf(f.patterns.wall) };
  slab(stone, [x - hx, x + hx], [ground - f.bury, under - cap.height], [-hz, hz], c.pier, wall);
  taper(stone, x, [under - cap.height, under - cap.band], [hx, hz], [hx + cap.along, wide], c.pier, wall);
  slab(stone, [x - hx - cap.along, x + hx + cap.along], [under - cap.band, under], [-wide, wide], c.pier, wall);
  site.box(x, 0, hx, hz, 0, under, false, -Infinity);
}

/** La escalera de una punta, del suelo a la galería. `X`: de m desde el pilar hacia afuera a x. */
function stair(w: Work, X: (a: number) => number, site: PlaceSite, detail: Batch): void {
  const { f, c, kit, stone, top } = w;
  const S = f.stairs;
  const half = f.width / 2;
  const a = [S.from, S.from + S.landing[0], S.from + S.landing[0] + S.run, S.from + S.landing[0] + S.run + S.landing[1]];
  const near = [half + S.gap, half + S.gap + S.lane];
  const far = [near[1] + S.between, near[1] + S.between + S.lane];
  const foot = kit.terrain(X(a[1]), (near[0] + near[1]) / 2);
  const level = [0, 1, 2, 3].map((k) => foot + ((top - foot) * k) / 3);
  const rail = (p: THREE.Vector3, q: THREE.Vector3): void => {
    bars(detail, p, q, w);
    fence(site, p, q, f);
  };
  const floor = ([x0, x1]: number[], [z0, z1]: number[], y: number, thick: number): void =>
    site.box((x0 + x1) / 2, (z0 + z1) / 2, Math.abs(x1 - x0) / 2, (z1 - z0) / 2, 0, y, true, y - thick);
  // Los tres tramos: de `from` a `to` (m del pilar), subiendo un tercio.
  for (const [k, [z0, z1], from, to] of [[0, near, a[1], a[2]], [1, far, a[2], a[1]], [2, near, a[1], a[2]]] as const) {
    const [y0, y1] = [level[k], level[k + 1]];
    for (let s = 0; s < S.steps; s++) {
      const [p, q] = [s, s + 1].map((n) => X(from + ((to - from) * n) / S.steps));
      const y = y0 + ((y1 - y0) * (s + 1)) / S.steps;
      slab(detail, [p, q], [y - S.tread, y], [z0, z1], c.steel, { ao: 0.9 });
      const parts = f.physics.slices;
      for (let n = 0; n < parts; n++) floor([p + ((q - p) * n) / parts, p + ((q - p) * (n + 1)) / parts], [z0, z1], y - ((y1 - y0) * (parts - 1 - n)) / S.steps / parts, S.stringer[1]);
    }
    for (const z of [z0, z1]) {
      const [p, q] = [V(X(from), y0, z), V(X(to), y1, z)];
      beam(stone, p.clone().setY(y0 - S.stringer[1] / 4), q.clone().setY(y1 - S.stringer[1] / 4), S.stringer[0], S.stringer[1], c.steel);
      rail(p, q);
    }
  }
  /** Un descanso y las barandas de sus lados cerrados. */
  const landing = (a0: number, a1: number, z0: number, y: number, open: readonly THREE.Vector3[][]): void => {
    slab(stone, [X(a0), X(a1)], [y - S.slab, y], [z0, far[1]], c.steel, { ao: 0.85 });
    floor([X(a0), X(a1)], [z0, far[1]], y, S.slab);
    for (const [p, q] of open) rail(p, q);
  };
  const P = (m: number, y: number, z: number): THREE.Vector3 => V(X(m), y, z);
  landing(a[2], a[3], near[0], level[1], [[P(a[3], level[1], near[0]), P(a[3], level[1], far[1])], [P(a[2], level[1], near[0]), P(a[3], level[1], near[0])], [P(a[2], level[1], far[1]), P(a[3], level[1], far[1])]]);
  landing(a[0], a[1], near[0], level[2], [[P(a[0], level[2], near[0]), P(a[0], level[2], far[1])], [P(a[0], level[2], near[0]), P(a[1], level[2], near[0])], [P(a[0], level[2], far[1]), P(a[1], level[2], far[1])]]);
  landing(a[2], a[3], half, top, [[P(a[3], top, half), P(a[3], top, far[1])], [P(a[2], top, far[1]), P(a[3], top, far[1])], [P(a[2], top, far[0]), P(a[2], top, far[1])], [P(a[2], top, half), P(a[2], top, near[0])]]);
  // El marco: cuatro parantes hasta la baranda de arriba (o hasta la celosía).
  const post = S.frame / 2;
  const sides = [near[0] - post, far[1] + S.stringer[0] / 2 + post];
  const screen = f.tower.screen;
  for (const [m, y] of [[a[0] - post, level[2] + f.railing.height], [a[3] + post, top + Math.max(screen, f.railing.height)]]) {
    for (const z of sides) {
      const high = z === sides[1] && screen ? top + screen : y;
      const ground = kit.terrain(X(m), z);
      slab(stone, [X(m) - post, X(m) + post], [ground - f.bury, high], [z - post, z + post], c.steel);
      site.box(X(m), z, post, post, 0, high, false, -Infinity);
    }
    for (const y0 of [level[1], level[2], top]) {
      if (y0 === level[1] ? m > a[1] : y0 === level[2] ? m < a[1] : m > a[1]) slab(stone, [X(m) - post, X(m) + post], [y0 - S.slab - S.stringer[1], y0 - S.slab], [sides[0], sides[1]], c.steel);
    }
  }
  if (!screen) return;
  const louver: Surface = { pattern: patternOf(f.patterns.louver) };
  const thin = S.stringer[0];
  slab(stone, [X(a[0]), X(a[3])], [level[2] + f.railing.height, top + screen], [sides[1], sides[1] + thin], c.louver, louver);
  slab(stone, [X(a[3] + post), X(a[3] + post) + thin], [top + f.railing.height, top + screen], [sides[0], sides[1]], c.louver, louver);
}

/** La torre de una punta: galería a la altura del tablero, columnas, techo y pozo del ascensor. */
function tower(w: Work, X: (a: number) => number, site: PlaceSite, detail: Batch): void {
  const { f, c, kit, stone, glass, top } = w;
  const [T, S] = [f.tower, f.stairs];
  const half = f.width / 2;
  const end = S.from + S.landing[0] + S.run + S.landing[1];
  const open = end - S.landing[1];
  const wall: Surface = { pattern: patternOf(f.patterns.wall) };
  const louver: Surface = { pattern: patternOf(f.patterns.louver) };
  const base = Math.min(kit.terrain(X(T.from), half), kit.terrain(X(T.to), half), kit.terrain(X(T.from), -half - T.shaft[2]), kit.terrain(X(T.to), -half - T.shaft[2]));
  const roof = [top + T.height, top + T.height + T.fascia];
  const box = (a0: number, a1: number, z0: number, z1: number, high: number, floor: boolean, low = -Infinity): void =>
    site.box((X(a0) + X(a1)) / 2, (z0 + z1) / 2, Math.abs(X(a1) - X(a0)) / 2, (z1 - z0) / 2, 0, high, floor, low);

  // La galería.
  const thick = S.slab * 2;
  slab(stone, [X(f.girder.end), X(end)], [top - thick, top], [-half, half], c.floor, { ao: 0.9 });
  box(f.girder.end, end, -half, half, top, true, top - thick);
  const gallery = (a0: number, z0: number, a1: number, z1: number): void => {
    const [p, q] = [V(X(a0), top, z0), V(X(a1), top, z1)];
    bars(detail, p, q, w);
    fence(site, p, q, f);
  };
  gallery(f.girder.end, half, open, half);
  gallery(f.girder.end, -half, T.shaft[0], -half);
  gallery(T.shaft[1], -half, end, -half);
  gallery(end, -half, end, half);

  // Dos columnas del lado de la escalera, el techo y sus luces.
  const inside = half + S.gap / 2;
  for (const a of [T.from + T.column / 2, T.to - T.column / 2]) {
    const ground = kit.terrain(X(a), inside);
    slab(stone, [X(a) - T.column / 2, X(a) + T.column / 2], [ground - f.bury, roof[0]], [inside - T.column / 2, inside + T.column / 2], c.tower, wall);
    site.box(X(a), inside, T.column / 2, T.column / 2, 0, roof[0], false, -Infinity);
  }
  const back = -half - T.shaft[2];
  const cover = [back - T.overhang, inside + T.column / 2 + T.overhang];
  slab(stone, [X(T.from - T.overhang), X(T.to + T.overhang)], roof, cover, c.roof, wall);
  box(T.from - T.overhang, T.to + T.overhang, cover[0], cover[1], roof[1], true, roof[0]);
  const light = f.lamps.head;
  for (const z of [-half / 2, half / 2]) slab(detail, [X((T.from + T.to) / 2) - light[0] / 2, X((T.from + T.to) / 2) + light[0] / 2], [roof[0] - light[1], roof[0] + light[1]], [z - light[2] / 2, z + light[2] / 2], c.lens, { glow: glowOf(f.lamps.glow) });

  // El pozo del ascensor, al costado norte.
  const [s0, s1] = T.shaft;
  const face = -half;
  box(s0, s1, back, face, roof[0], false);
  const frame = T.frame;
  if (T.glazed) {
    for (const [a0, a1] of [[s0, s0 + frame], [s1 - frame, s1]]) for (const [z0, z1] of [[back, back + frame], [face - frame, face]]) slab(stone, [X(a0), X(a1)], [base - f.bury, roof[0]], [z0, z1], c.tower, wall);
    for (const [y0, y1] of [[base - f.bury, base + frame * 1.5], [roof[0] - frame, roof[0]]]) slab(stone, [X(s0 + 0.01), X(s1 - 0.01)], [y0, y1], [back + 0.01, face - 0.01], c.tower, wall);
    // Los paños: el de afuera y los dos costados, con un travesaño por piso del marco.
    const [y0, y1] = [base + frame * 1.5, roof[0] - frame];
    const inset = frame / 2;
    const rows = Math.max(1, Math.round((y1 - y0) / f.girder.panel));
    for (const [p, q] of [[V(X(s0), 0, back + inset), V(X(s1), 0, back + inset)], [V(X(s0) + (X(s1) > X(s0) ? inset : -inset), 0, back), V(X(s0) + (X(s1) > X(s0) ? inset : -inset), 0, face)], [V(X(s1) - (X(s1) > X(s0) ? inset : -inset), 0, back), V(X(s1) - (X(s1) > X(s0) ? inset : -inset), 0, face)]]) {
      glass.quad(p.clone().setY(y0), q.clone().setY(y0), q.clone().setY(y1), p.clone().setY(y1), c.glass);
      for (let k = 1; k < rows; k++) beam(detail, p.clone().setY(y0 + ((y1 - y0) * k) / rows), q.clone().setY(y0 + ((y1 - y0) * k) / rows), f.railing.rail, f.railing.rail, c.steel);
    }
  } else {
    slab(stone, [X(s0), X(s1)], [base - f.bury, roof[0]], [back, face], c.tower, wall);
    // La celosía que mira a la avenida.
    const x = X(s0);
    const out = x - Math.sign(X(s1) - x) * f.railing.rail;
    slab(stone, [out, x], [base + frame, roof[0] - frame], [back + frame, face - frame], c.louver, louver);
  }
  // Puertas: a la galería y, abajo, hacia afuera.
  const depth = f.railing.rail / 2;
  const middle = (X(s0) + X(s1)) / 2;
  const doorway = f.railing.height;
  slab(detail, [middle - doorway / 2, middle + doorway / 2], [top, top + doorway * 2], [face, face + depth], c.door);
  const x = X(s1);
  const ground = kit.terrain(x, (back + face) / 2);
  slab(detail, [x, x + Math.sign(x - X(s0)) * depth], [ground - f.bury, ground + doorway * 2], [(back + face - doorway) / 2, (back + face + doorway) / 2], c.door);
}

/** Baranda de vidrio, postes y lo pintado, a lo largo del tablero. */
function deckDetail(w: Work, x0: number, x1: number, detail: Batch): void {
  const { f, c, glass, top } = w;
  const half = f.width / 2;
  const { height, post, rail } = f.railing;
  const [edge, lip] = f.girder.upstand;
  const count = Math.max(1, Math.round((x1 - x0) / f.girder.panel));
  for (const side of [-1, 1]) {
    const z = side * (half + edge / 2);
    for (let k = 0; k <= count; k++) {
      const x = Math.min(Math.max(x0 + ((x1 - x0) * k) / count, x0 + post / 2), x1 - post / 2);
      slab(detail, [x - post / 2, x + post / 2], [top + lip, top + height], [z - post / 2, z + post / 2], c.steel);
    }
    beam(detail, V(x0, top + height, z), V(x1, top + height, z), rail, rail, c.steel);
    glass.quad(V(x0, top + lip + rail, z), V(x1, top + lip + rail, z), V(x1, top + height - rail, z), V(x0, top + height - rail, z), c.glass);
  }
  const L = f.lamps;
  const lit: Surface = { glow: glowOf(L.glow) };
  const lamps = Math.max(1, Math.floor((x1 - x0) / L.every));
  const z = -(half + edge / 2);
  for (let k = 0; k < lamps; k++) {
    const x = (x0 + x1) / 2 + (k - (lamps - 1) / 2) * L.every;
    slab(detail, [x - L.post / 2, x + L.post / 2], [top + lip, top + L.height], [z - L.post / 2, z + L.post / 2], c.steel);
    for (const side of [-1, 1]) {
      const tip = V(x, top + L.height + L.rise, z + side * L.arm);
      beam(detail, V(x, top + L.height, z), tip, L.post / 2, L.post / 2, c.steel);
      const [long, thick, wide] = L.head;
      const middle = tip.z + (side * long) / 2;
      slab(detail, [x - wide / 2, x + wide / 2], [tip.y, tip.y + thick], [middle - long / 2, middle + long / 2], c.door);
      slab(detail, [x - wide / 2.4, x + wide / 2.4], [tip.y - thick / 3, tip.y], [middle - long / 2.4, middle + long / 2.4], c.lens, lit);
    }
  }
  if (!f.marks) return;
  const paint = new THREE.Color(f.marks.color);
  const y = top + f.marks.lift;
  const mark = (a: number, b: number, z0: number, z1: number): void => detail.quad(V(a, y, z1), V(b, y, z1), V(b, y, z0), V(a, y, z0), paint);
  const [dash, hole, width, at] = f.marks.centre;
  for (let k = 0; k < Math.floor((x1 - x0) / (dash + hole)); k++) mark(x0 + k * (dash + hole), x0 + k * (dash + hole) + dash, at - width / 2, at + width / 2);
  const [across, long, space, inset] = f.marks.edge;
  for (let k = 0; k < Math.floor((x1 - x0) / (long + space)); k++) mark(x0 + k * (long + space), x0 + k * (long + space) + long, half - inset - across, half - inset);
}

function* build(f: FootbridgeFile, kit: PlaceKit): Generator<void> {
  const [west, , east] = f.piers;
  // Lo más alto de la calle que cruza manda la altura del tablero.
  let ground = -Infinity;
  for (let x = west; x <= east; x += 1) ground = Math.max(ground, kit.terrain(x, 0));
  const top = ground + f.clearance + f.girder.depth;
  const batch = (): Batch => {
    const b = new Batch();
    b.flood[0] = kit.flood;
    b.flood[1] = ground;
    b.flood[2] = top + f.tower.height - ground;
    return b;
  };
  const c = colorsOf(f.colors);
  const w: Work = { f, c, kit, stone: batch(), glass: batch(), top };
  const mesh = (b: Batch, name: string, material: THREE.Material, shadow: boolean): THREE.Mesh | null => {
    if (b.empty) return null;
    const m = new THREE.Mesh(b.build(), material);
    m.name = `footbridge-${name}`;
    m.castShadow = shadow;
    m.receiveShadow = true;
    kit.root.add(m);
    return m;
  };

  const middle = kit.site(0, 0);
  const [x0, x1] = [west - f.girder.end, east + f.girder.end];
  girder(w, x0, x1);
  const half = f.width / 2;
  w.stone.quad(V(x0, top, half), V(x1, top, half), V(x1, top, -half), V(x0, top, -half), c.floor);
  middle.box((x0 + x1) / 2, 0, (x1 - x0) / 2, half, 0, top, true, top - f.girder.depth);
  for (const z of [-half, half]) fence(middle, V(x0, top, z), V(x1, top, z), f);
  yield;
  const deck = batch();
  deckDetail(w, x0, x1, deck);
  yield;
  for (const x of f.piers) pier(w, x, middle);
  for (const [x, out, name] of [[west, -1, 'west'], [east, 1, 'east']] as const) {
    const X = (a: number): number => x + out * a;
    const site = kit.site(X(f.stairs.from + f.stairs.run), 0);
    const detail = batch();
    tower(w, X, site, detail);
    yield;
    stair(w, X, site, detail);
    const m = mesh(detail, name, kit.materials.stone, true);
    if (m) site.near(m, f.near.stairs);
    yield;
  }
  mesh(w.stone, 'body', kit.materials.stone, true);
  const m = mesh(deck, 'deck', kit.materials.stone, false);
  if (m) middle.near(m, f.near.deck);
  mesh(w.glass, 'glass', kit.finish(f.glass), false);
}

export const FOOTBRIDGE: PlaceType<FootbridgeFile> = { check, signs: () => [], lights: () => [], clear: (f) => f.clear ?? [], bridges: (f) => ({ crosses: f.replaces }), build } as PlaceType<FootbridgeFile>;
