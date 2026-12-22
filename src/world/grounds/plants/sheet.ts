import { type Random, between, randomFrom } from './random';

/**
 * Hojas pintadas por código para todas las plantas, en una sola textura (config/plants.json → sheet):
 * rojo y verde, hacia dónde se inclina la hoja; azul, su tono (entre los dos colores de cada pieza);
 * alfa, dónde hay hoja. Corre en un worker (plantWorker.ts).
 */

type Range = [number, number];
type Outline = keyof typeof OUTLINES;

/** Una hoja: medidas en partes del alto de su dibujo. */
interface LeafLook {
  length: Range;
  /** Medio ancho, en largos de la hoja. */
  width: Range;
  outline: Outline;
  /** Cuánto cambia el tono de una hoja a otra. */
  spread: number;
  tilt: number;
  vein?: number;
  /** Nervios laterales: cuántos y cuánto se notan. */
  ribs?: [number, number];
  /** Comba a lo largo. */
  bend?: number;
}

interface Twigs extends LeafLook {
  paint: 'spray';
  twigs: number;
  reach: Range;
  step: number;
  curl: number;
  forks: number;
  angle: Range;
  missing: number;
  /** Hoja compuesta: folíolos por lado sobre un raquis de `rachis` de largo. */
  compound?: { pairs: number; rachis: Range };
}
interface Rosettes extends LeafLook {
  paint: 'rosettes';
  count: number;
  leaves: number;
  place: number;
}
interface Clump extends LeafLook {
  paint: 'clump';
  leaves: number;
  reach: number;
  lobes: { count: number; depth: number }[];
}
interface Frond extends LeafLook {
  paint: 'frond';
  leaflets: number;
  /** Ángulo del folíolo con el raquis, en la base y en la punta (rad). */
  angle: Range;
  /** Parte del largo sin folíolos (el pecíolo). */
  bare: number;
  ragged: number;
}
interface Fan extends LeafLook {
  paint: 'fan';
  rays: number;
  open: number;
  /** Hasta dónde van unidos los segmentos. */
  joined: number;
}
interface Blade extends LeafLook {
  paint: 'blade';
  edge?: number;
  bars?: [number, number];
}
interface Tuft extends LeafLook {
  paint: 'tuft';
  leaves: number;
  open: number;
}
interface Mat extends LeafLook {
  paint: 'mat';
  leaves: number;
  flowers: number;
  flower: Range;
}
interface Blossom {
  paint: 'blossom';
  flowers: number;
  petals: number;
  size: Range;
  reach: number;
  spread: number;
}
interface Umbel {
  paint: 'umbel';
  rays: number;
  spread: number;
}
interface Spike extends LeafLook {
  paint: 'spike';
  bracts: number;
}

export interface SheetCell {
  /** Lugar en octavos de la hoja: x, y, ancho, alto. */
  at: [number, number, number, number];
  look: Twigs | Rosettes | Clump | Frond | Fan | Blade | Tuft | Mat | Blossom | Umbel | Spike;
}

export interface SheetConfig {
  size: number;
  cut: number;
  seed: number;
  cells: Record<string, SheetCell>;
}

/** Medio ancho a lo largo de la hoja (0…1). */
const OUTLINES = {
  leaf: (u: number) => Math.pow(Math.max(Math.sin(Math.PI * Math.pow(u, 0.8)), 0), 0.8),
  round: (u: number) => Math.sqrt(Math.max(1 - (2 * u - 1) ** 2, 0)),
  /** Angosta abajo y ancha cerca de la punta (almendro). */
  spoon: (u: number) => Math.pow(Math.max(Math.sin(Math.PI * Math.pow(u, 1.9)), 0), 0.75) * 0.94 + 0.06 * (1 - u),
  lance: (u: number) => Math.pow(Math.max(Math.sin(Math.PI * Math.pow(u, 0.6)), 0), 0.9),
  /** De bordes casi paralelos, con punta. */
  strap: (u: number) => Math.min(0.45 + 0.55 * Math.sin(Math.min(u * 4, 1) * Math.PI * 0.5), Math.pow((1 - u) * 1.6, 0.75), 1),
  stem: (u: number) => 1 - 0.55 * u,
};
const STEPS = 64;
const TABLES = Object.fromEntries(Object.entries(OUTLINES).map(([k, f]) => [k, Float32Array.from({ length: STEPS + 1 }, (_, i) => f(i / STEPS))])) as Record<Outline, Float32Array>;

interface Stroke {
  x: number;
  y: number;
  angle: number;
  length: number;
  width: number;
  tone: number;
  outline: Outline;
  tilt?: [number, number];
  vein?: number;
  ribs?: [number, number];
  bend?: number;
  /** Tono del borde y franjas a lo ancho. */
  edge?: number;
  bars?: [number, number];
}

/** Píxeles de un dibujo mientras se pinta. */
class Cell {
  readonly w: number;
  readonly h: number;
  readonly data: Float32Array;

  constructor(w: number, h: number) {
    [this.w, this.h] = [w, h];
    this.data = new Float32Array(w * h * 4);
    for (let i = 2; i < this.data.length; i += 4) this.data[i] = 0.5;
  }

  /** Pinta una hoja encima de lo que hay. */
  stroke({ x, y, angle, length, width, tone, outline, tilt = [0, 0], vein = 0, ribs, bend = 0, edge = 0, bars }: Stroke): void {
    const { w, h, data } = this;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const sag = bend * length;
    const table = TABLES[outline];
    const [ex, ey] = [x + c * length - s * sag, y + s * length + c * sag];
    const pad = width + 1.5;
    const [x0, x1] = [Math.max(Math.floor(Math.min(x, ex) - pad), 1), Math.min(Math.ceil(Math.max(x, ex) + pad), w - 2)];
    const [y0, y1] = [Math.max(Math.floor(Math.min(y, ey) - pad), 1), Math.min(Math.ceil(Math.max(y, ey) + pad), h - 2)];
    const plain = outline === 'stem';
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const u = ((px - x) * c + (py - y) * s) / length;
        if (u < 0 || u > 1) continue;
        const v = -(px - x) * s + (py - y) * c - sag * u * u;
        const step = Math.min(Math.floor(u * STEPS), STEPS - 1);
        const half = width * (table[step] + (table[step + 1] - table[step]) * (u * STEPS - step));
        const a = Math.min(half - Math.abs(v) + 0.5, 1);
        if (a <= 0) continue;
        // Las dos mitades miran a lados distintos y el nervio es más claro.
        const fold = plain ? 0 : v > 0 ? 0.35 : -0.35;
        let t = tone + fold * 0.12;
        if (Math.abs(v) < Math.max(width * 0.08, 0.6)) t += vein;
        if (ribs) t += Math.sin((u * ribs[0] - (Math.abs(v) / width) * 0.35 * Math.sqrt(ribs[0])) * Math.PI * 2) * ribs[1];
        if (edge && half - Math.abs(v) < width * 0.22) t += edge;
        if (bars) t += Math.sin(u * bars[0] * Math.PI * 2 + Math.sin(v * 0.6 + u * 40) * 0.9) * bars[1];
        const o = (py * w + px) * 4;
        const put = (k: number, value: number): void => void (data[o + k] += (value - data[o + k]) * a);
        put(0, tilt[0] - s * fold);
        put(1, tilt[1] + c * fold);
        put(2, Math.min(Math.max(t, 0), 1));
        data[o + 3] += (1 - data[o + 3]) * a;
      }
    }
  }
}

/** De la más oscura a la más clara: las claras son las de encima. */
function paintAll(cell: Cell, strokes: Stroke[]): void {
  strokes.sort((a, b) => a.tone - b.tone);
  for (const s of strokes) cell.stroke(s);
}

function leafStroke(look: LeafLook, h: number, random: Random, at: { x: number; y: number; angle: number; tone?: number; scale?: number }): Stroke {
  const length = between(look.length, random) * h * (at.scale ?? 1);
  const aim = random() * Math.PI * 2;
  const lean = look.tilt * random();
  return {
    x: at.x,
    y: at.y,
    angle: at.angle,
    length,
    width: Math.max(length * between(look.width, random), 0.6),
    tone: (at.tone ?? 0.5) + (random() - 0.5) * look.spread,
    outline: look.outline,
    tilt: [Math.cos(aim) * lean, Math.sin(aim) * lean],
    vein: look.vein,
    ribs: look.ribs,
    bend: (look.bend ?? 0) * (random() - 0.5) * 2,
  };
}

/** Rama vista de frente: tallos que salen del centro y se abren en otros, con hojas (o plumas de folíolos) a los lados. */
function paintSpray(cell: Cell, look: Twigs, random: Random): void {
  const { h, w } = cell;
  const leaves: Stroke[] = [];
  const stem = (x: number, y: number, angle: number, length: number, width: number): void => cell.stroke({ x, y, angle, length, width, tone: 0.18, outline: 'stem' });
  const leaf = (x: number, y: number, angle: number, tone: number): void => {
    if (!look.compound) {
      leaves.push(leafStroke(look, h, random, { x, y, angle, tone }));
      return;
    }
    const { pairs, rachis } = look.compound;
    const reach = between(rachis, random) * h;
    const lift = (random() - 0.5) * look.spread;
    stem(x, y, angle, reach, h * 0.0025);
    for (let k = 1; k <= pairs; k++) {
      const [px, py] = [x + Math.cos(angle) * reach * (k / pairs), y + Math.sin(angle) * reach * (k / pairs)];
      const scale = 0.75 + 0.5 * Math.sin((Math.PI * k) / (pairs + 1));
      for (const side of [-1, 1]) leaves.push(leafStroke(look, h, random, { x: px, y: py, angle: angle + side * (1.15 - 0.35 * (k / pairs)), tone: tone + lift * 0.7, scale }));
    }
  };
  const grow = (fromX: number, fromY: number, heading: number, reach: number, forks: number): void => {
    const step = look.step * h;
    const count = Math.max(Math.round(reach / step), 1);
    const curl = ((random() - 0.5) * look.curl) / count;
    let [x, y, angle] = [fromX, fromY, heading];
    for (let i = 0; i < count; i++) {
      stem(x, y, angle, step * 1.15, h * 0.0035);
      x += Math.cos(angle) * step;
      y += Math.sin(angle) * step;
      angle += curl;
      if (forks > 0 && random() < look.forks) grow(x, y, angle + (random() < 0.5 ? -1 : 1) * between(look.angle, random), reach * (1 - (i + 1) / count) * 0.9, forks - 1);
      const out = Math.hypot(x - w / 2, y - h / 2) / (look.reach[1] * h);
      for (const side of i === count - 1 ? [-1, 0, 1] : [-1, 1]) {
        if (random() < look.missing) continue;
        leaf(x, y, angle + side * between(look.angle, random) + (random() - 0.5) * 0.4, 0.5 + (out - 0.6) * look.spread * 0.6);
      }
    }
  };
  const turn = random() * Math.PI * 2;
  for (let k = 0; k < look.twigs; k++) grow(w / 2, h / 2, turn + ((k + (random() - 0.5) * 0.7) / look.twigs) * Math.PI * 2, between(look.reach, random) * h, 1);
  paintAll(cell, leaves);
}

/** Hojas grandes en roseta en la punta de cada rama (almendro, croto). */
function paintRosettes(cell: Cell, look: Rosettes, random: Random): void {
  const { w, h } = cell;
  for (let k = 0; k < look.count; k++) {
    const turn = ((k + random() * 0.5) / look.count) * Math.PI * 2;
    const away = k === look.count - 1 ? 0 : look.place * h;
    const [x, y] = [w / 2 + Math.cos(turn) * away, h / 2 + Math.sin(turn) * away];
    cell.stroke({ x: w / 2, y: h / 2, angle: turn, length: Math.max(away, 1), width: h * 0.008, tone: 0.15, outline: 'stem' });
    const strokes: Stroke[] = [];
    const first = random() * Math.PI * 2;
    for (let i = 0; i < look.leaves; i++) {
      const inner = i / look.leaves;
      strokes.push(leafStroke(look, h, random, { x, y, angle: first + i * 2.399, tone: 0.32 + inner * 0.36, scale: 1.05 - inner * 0.45 }));
    }
    paintAll(cell, strokes);
  }
}

/** Masa de hojas chicas vista de lejos: tupida, de contorno en lóbulos. */
function paintClump(cell: Cell, look: Clump, random: Random): void {
  const { w, h } = cell;
  const phases = look.lobes.map(() => random() * Math.PI * 2);
  const strokes: Stroke[] = [];
  for (let k = 0; k < look.leaves; k++) {
    const turn = random() * Math.PI * 2;
    const lobes = look.lobes.reduce((sum, { count, depth }, i) => sum + depth * Math.sin(count * turn + phases[i]), 1);
    const reach = look.reach * h * lobes * Math.pow(random(), 0.62);
    strokes.push(leafStroke(look, h, random, { x: w / 2 + Math.cos(turn) * reach, y: h / 2 + Math.sin(turn) * reach, angle: turn + (random() - 0.5) * 2.4 }));
  }
  paintAll(cell, strokes);
}

/** Hoja de palma de pluma: raquis de izquierda a derecha y folíolos hacia los dos lados. */
function paintFrond(cell: Cell, look: Frond, random: Random): void {
  const { w, h } = cell;
  const from = look.bare * w;
  for (let k = 0; k < look.leaflets; k++) {
    // De la punta a la base: los de más atrás quedan encima.
    const u = 1 - (k + 0.5) / look.leaflets;
    const x = from + u * (w - from) * 0.97;
    // Más largos hacia el medio; el dibujo llena el alto del cuadro.
    const long = Math.min(0.42 + u * 2.2, 1, 0.06 + Math.pow(1 - u, 0.75) * 1.3) * (1 - look.ragged * random());
    const angle = look.angle[0] + (look.angle[1] - look.angle[0]) * u + (random() - 0.5) * 0.1;
    for (const side of [-1, 1]) {
      const stroke = leafStroke(look, h, random, { x, y: h / 2, angle: side * angle, tone: 0.45 + u * 0.12 });
      stroke.length = (h * 0.5 * long) / Math.sin(angle);
      stroke.width = Math.max(h * between(look.width, random), 0.7);
      stroke.bend = side * -(look.bend ?? 0) * (0.6 + random() * 0.8);
      cell.stroke(stroke);
    }
  }
  cell.stroke({ x: 0, y: h / 2, angle: 0, length: w * 0.98, width: h * 0.022, tone: 0.86, outline: 'stem' });
}

/** Hoja de abanico: segmentos que salen de un punto, unidos hasta la mitad y con la punta libre. */
function paintFan(cell: Cell, look: Fan, random: Random): void {
  const { w, h } = cell;
  const [x, y] = [w / 2, h * 0.36];
  for (let k = 0; k < look.rays; k++) {
    const t = (k + 0.5) / look.rays;
    const angle = Math.PI / 2 + (t - 0.5) * look.open;
    const length = h * between(look.length, random) * (0.72 + 0.28 * Math.sin(Math.PI * t));
    // El segmento ensancha hasta donde se separa del vecino.
    const widest = Math.tan(look.open / look.rays / 2) * length * look.joined * 1.12;
    const tone = 0.5 + (random() - 0.5) * look.spread + (k % 2 ? 0.1 : -0.1);
    const steps = Math.ceil(length);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const sag = (random() - 0.5) * (look.bend ?? 0);
    for (let i = 0; i < steps; i++) {
      const u = i / steps;
      const half = u < look.joined ? widest * (u / look.joined) : widest * (1 - (u - look.joined) / (1 - look.joined));
      const drift = sag * Math.max(u - look.joined, 0) ** 2 * length;
      cell.stroke({ x: x + c * i - s * drift, y: y + s * i + c * drift, angle, length: 2, width: Math.max(half, 0.7), tone: tone + (1 - u) * 0.12, outline: 'stem', tilt: [(k % 2 ? 0.4 : -0.4) * -s, (k % 2 ? 0.4 : -0.4) * c] });
    }
  }
}

/** Una sola hoja que llena el cuadro, de izquierda (base) a derecha. */
function paintBlade(cell: Cell, look: Blade): void {
  const { w, h } = cell;
  cell.stroke({ x: 1, y: h / 2, angle: 0, length: w - 3, width: h * 0.5 * look.width[1], tone: 0.5, outline: look.outline, vein: look.vein, ribs: look.ribs, edge: look.edge, bars: look.bars });
}

/** Hierba: hojas que salen de abajo y se abren. */
function paintTuft(cell: Cell, look: Tuft, random: Random): void {
  const { w, h } = cell;
  const strokes: Stroke[] = [];
  for (let k = 0; k < look.leaves; k++) {
    const x = w * (0.12 + 0.76 * random());
    const lean = (x / w - 0.5) * look.open + (random() - 0.5) * look.open * 0.8;
    const stroke = leafStroke(look, h, random, { x, y: h - 2, angle: -Math.PI / 2 + lean, tone: 0.45 });
    stroke.bend = lean * 0.35;
    strokes.push(stroke);
  }
  paintAll(cell, strokes);
}

/** Flor de pétalos redondos: tono 1 (el color claro de la pieza). */
function flower(cell: Cell, x: number, y: number, size: number, petals: number, tone: number, random: Random): void {
  const turn = random() * Math.PI * 2;
  for (let k = 0; k < petals; k++) {
    const angle = turn + (k / petals) * Math.PI * 2;
    cell.stroke({ x, y, angle, length: size, width: size * 0.36, tone: tone + (random() - 0.5) * 0.1, outline: 'round', tilt: [Math.cos(angle) * 0.4, Math.sin(angle) * 0.4] });
  }
}

/** Cubresuelo visto de arriba: hojitas redondas y alguna flor. */
function paintMat(cell: Cell, look: Mat, random: Random): void {
  const { w, h } = cell;
  const strokes: Stroke[] = [];
  const spot = (): [number, number] => {
    const [turn, r] = [random() * Math.PI * 2, Math.pow(random(), 0.6) * 0.44];
    return [w / 2 + Math.cos(turn) * r * w, h / 2 + Math.sin(turn) * r * h];
  };
  for (let k = 0; k < look.leaves; k++) {
    const [x, y] = spot();
    strokes.push(leafStroke(look, h, random, { x, y, angle: random() * Math.PI * 2, tone: 0.3 }));
  }
  paintAll(cell, strokes);
  for (let k = 0; k < look.flowers; k++) flower(cell, ...spot(), between(look.flower, random) * h, 4, 0.97, random);
}

/** Racimo de flores. */
function paintBlossom(cell: Cell, look: Blossom, random: Random): void {
  const { w, h } = cell;
  for (let k = 0; k < look.flowers; k++) {
    const [turn, r] = [random() * Math.PI * 2, Math.sqrt(1 - (k + 0.5) / look.flowers) * look.reach * h];
    flower(cell, w / 2 + Math.cos(turn) * r, h / 2 + Math.sin(turn) * r, between(look.size, random) * h, look.petals, 0.4 + (0.55 * k) / look.flowers + (random() - 0.5) * look.spread, random);
  }
}

/** Cabeza de papiro: rayos finos desde el centro. */
function paintUmbel(cell: Cell, look: Umbel, random: Random): void {
  const { w, h } = cell;
  for (let k = 0; k < look.rays; k++) {
    const angle = random() * Math.PI * 2;
    const length = h * (0.3 + 0.18 * random());
    cell.stroke({ x: w / 2, y: h / 2, angle, length, width: Math.max(h * 0.006, 0.8), tone: 0.5 + (random() - 0.5) * look.spread, outline: 'stem', bend: (random() - 0.5) * 0.2 });
    cell.stroke({ x: w / 2 + Math.cos(angle) * length * 0.86, y: h / 2 + Math.sin(angle) * length * 0.86, angle, length: length * 0.14, width: Math.max(h * 0.009, 1), tone: 0.85, outline: 'leaf' });
  }
}

/** Espiga de brácteas (ginger, heliconia), de abajo hacia arriba. */
function paintSpike(cell: Cell, look: Spike, random: Random): void {
  const { w, h } = cell;
  for (let k = 0; k < look.bracts; k++) {
    const u = k / look.bracts;
    const side = k % 2 ? 1 : -1;
    const stroke = leafStroke(look, h, random, { x: w / 2, y: h * (0.96 - u * 0.62), angle: -Math.PI / 2 + side * (0.75 - 0.6 * u), tone: 0.4 + 0.35 * u, scale: 1 - 0.35 * u });
    cell.stroke(stroke);
  }
}

function paint(cell: Cell, look: SheetCell['look'], random: Random): void {
  switch (look.paint) {
    case 'spray': return paintSpray(cell, look, random);
    case 'rosettes': return paintRosettes(cell, look, random);
    case 'clump': return paintClump(cell, look, random);
    case 'frond': return paintFrond(cell, look, random);
    case 'fan': return paintFan(cell, look, random);
    case 'blade': return paintBlade(cell, look);
    case 'tuft': return paintTuft(cell, look, random);
    case 'mat': return paintMat(cell, look, random);
    case 'blossom': return paintBlossom(cell, look, random);
    case 'umbel': return paintUmbel(cell, look, random);
    case 'spike': return paintSpike(cell, look, random);
  }
}

/** El nivel siguiente, a la mitad: lo que tiene hoja pesa más en el promedio. */
function halve(data: Float32Array, w: number, h: number): Float32Array {
  const [hw, hh] = [Math.max(w >> 1, 1), Math.max(h >> 1, 1)];
  const out = new Float32Array(hw * hh * 4);
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < hw; x++) {
      const o = (y * hw + x) * 4;
      let total = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = (Math.min(y * 2 + dy, h - 1) * w + Math.min(x * 2 + dx, w - 1)) * 4;
        const a = data[i + 3] + 1e-3;
        total += a;
        for (let k = 0; k < 3; k++) out[o + k] += data[i + k] * a;
      }
      for (let k = 0; k < 3; k++) out[o + k] /= total;
      out[o + 3] = total / 4 - 1e-3;
    }
  }
  return out;
}

/** Por cuánto multiplicar la cobertura para que siga pasando del corte la misma parte del dibujo. */
function keepCover(data: Float32Array, cut: number, share: number): number {
  const counts = new Uint32Array(256);
  for (let a = 3; a < data.length; a += 4) counts[Math.min(Math.round(data[a] * 255), 255)]++;
  let left = (share * data.length) / 4;
  let level = 255;
  while (level > 1 && left > counts[level]) left -= counts[level--];
  return Math.min(cut / (level / 255), 8);
}

export interface SheetLevel {
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** Pinta la hoja entera con sus niveles. Cada dibujo se achica por su lado: conserva cuánto tapa y no se mezcla con el vecino. */
export function paintSheet({ size, cells, cut, seed }: SheetConfig): SheetLevel[] {
  const levels: SheetLevel[] = [];
  for (let s = size; s >= 1; s /= 2) levels.push({ data: new Uint8Array(s * s * 4), width: s, height: s });
  const unit = size / 8;
  let turn = 0;
  for (const { at, look } of Object.values(cells)) {
    const cell = new Cell(at[2] * unit, at[3] * unit);
    paint(cell, look, randomFrom(seed + 101 * turn++));
    let { data, w, h } = cell;
    let covered = 0;
    for (let a = 3; a < data.length; a += 4) if (data[a] > cut) covered++;
    const share = covered / (w * h);
    for (let k = 0; k < levels.length; k++) {
      const { data: out, width } = levels[k];
      const scale = k ? keepCover(data, cut, share) : 1;
      const [x0, y0] = [Math.floor((at[0] * width) / 8), Math.floor((at[1] * width) / 8)];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const o = ((y0 + y) * width + x0 + x) * 4;
          out[o] = Math.round((data[i] * 0.5 + 0.5) * 255);
          out[o + 1] = Math.round((data[i + 1] * 0.5 + 0.5) * 255);
          out[o + 2] = Math.round(data[i + 2] * 255);
          out[o + 3] = Math.round(Math.min(data[i + 3] * scale, 1) * 255);
        }
      }
      data = halve(data, w, h);
      [w, h] = [Math.max(w >> 1, 1), Math.max(h >> 1, 1)];
    }
  }
  return levels;
}
