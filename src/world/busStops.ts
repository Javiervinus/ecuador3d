import type { Look, Part, PavilionFile, Point, Vec3 } from './pavilionFormat';
import type { PlaceLight } from './placeKit';

/** Una parada: dónde está el centro de su techo, hacia dónde va su largo y cuánto mide, medido en la foto aérea. */
interface Stop {
  id: string;
  lat: number;
  lon: number;
  at: Point;
  /** Rumbo del largo (grados en planta, 0 = este, 90 = sur). La rampa sale por la punta de atrás; con `ramps: 2`, por las dos. */
  turn: number;
  /** Largo y ancho del techo (m). */
  size: Point;
  ramps?: 0 | 1 | 2;
  /** En una calle con pendiente, la rampa de atrás: su largo y a qué alto queda el suelo en su punta, contra el del centro (m). */
  ramp?: { length: number; tip: number };
  /** El toldo azul sobre la rampa de atrás (-1) o de adelante (1), donde la foto o la aérea lo muestran. */
  awning?: -1 | 1;
  /** Escalera en una punta sin rampa, donde la foto la muestra. */
  steps?: -1 | 1;
  /** Los bloques de los datos que reemplaza (contornos en metros del mundo). */
  clear: Point[][];
}

/**
 * Las paradas de la Metrovía del parterre (config/sites/paradas-metrovia.json): todas del mismo modelo, un andén
 * alto con reja, puertas de vidrio hacia los dos carriles del bus y techo rojo a cuatro aguas con sus linternas.
 * Cambian el largo y el sitio: con eso `stopFile` arma el archivo de pabellón de cada una (world/pavilion.ts).
 */
export interface StopsFile {
  name: string;
  sources: string[];
  near: number;
  wall: number;
  finishes: PavilionFile['finishes'];
  looks: Record<string, Look>;
  /** Medidas del modelo (m). */
  model: {
    /** Alto del andén, del borde del techo y de su cumbrera, y cuánto vuela el techo sobre el andén a los lados y en las puntas. */
    deck: number;
    /** Cuánto baja el zócalo por debajo del suelo del centro, para que en una pendiente no quede en el aire. */
    sink: number;
    eave: number;
    rise: number;
    over: Point;
    /** Reja: dónde va, alto y cada cuánto un barrote. */
    fence: { inset: number; top: number; every: number };
    /** Marcos del techo y puertas: cada cuánto, más o menos. */
    frames: number;
    doors: { every: number; leaf: number; height: number };
    /** Linternas del techo: cada cuánto y [largo, ancho, alto, subida]. */
    vents: { every: number; size: [number, number, number, number] };
    /** Rampa: largo, ancho, alto del pasamanos y cuánto se despeja a cada lado. */
    ramp: { length: number; width: number; rail: number; clear: number };
    lamps: { every: number; power: number };
    /** Escalera de una punta: cuántos escalones y su huella (m); el ancho es el de la rampa. */
    steps: { count: number; tread: number };
    /** El torniquete en la entrada de cada rampa: a cuánto de la punta del andén y [largo, alto, ancho]. A pie se pasa por los lados; un carro no cabe. */
    gate: { inset: number; size: Vec3 };
    /** Toldo de la rampa: alto de su borde sobre el andén, cuánto sube, cuánto vuela a cada lado y cada cuánto un par de postes. */
    awning: { eave: number; rise: number; over: number; every: number };
  };
  stops: Stop[];
}

/** Cuántos van parejos cada `every` m en un largo, y dónde quedan (el centro en 0). */
function spread(length: number, every: number): number[] {
  const n = Math.max(1, Math.round(length / every));
  return Array.from({ length: n }, (_, k) => ((k + 0.5) / n - 0.5) * length);
}

function parts(f: StopsFile, s: Stop): Part[] {
  const m = f.model;
  const [l, w] = [s.size[0] / 2, s.size[1] / 2];
  const [deckL, deckW] = [l - m.over[0], w - m.over[1]];
  const { deck, eave } = m;
  const out: Part[] = [
    { is: 'box', at: [0, -m.sink, 0], size: [deckL * 2, deck + m.sink - 0.12, deckW * 2 - 0.16], look: 'zocalo' },
    { is: 'box', at: [0, deck - 0.12, 0], size: [deckL * 2, 0.12, deckW * 2], look: 'anden', floor: true },
  ];
  // Reja y puertas de vidrio, iguales a los dos lados.
  const z = deckW - m.fence.inset;
  const from = deckL - 0.4;
  const doors = spread(from * 2 - 5, m.doors.every);
  const gate = m.doors.leaf + 0.1;
  const spans: [number, number][] = [];
  let x = -from;
  for (const d of doors) {
    spans.push([x, d - gate]);
    x = d + gate;
  }
  spans.push([x, from]);
  for (const k of [-1, 1]) {
    out.push({ is: 'box', at: [0, deck, k * (deckW - 0.28)], size: [from * 2, 0.012, 0.36], look: 'amarillo', open: true });
    for (const [a, b] of spans) {
      const [c, long] = [(a + b) / 2, b - a];
      for (const y of [0.12, 1.0, m.fence.top - 0.05]) out.push({ is: 'box', at: [c, deck + y, k * z], size: [long, 0.05, 0.05], look: 'negro', open: y > 1 });
      out.push({ is: 'plate', at: [a, deck, k * z], outline: [[0, 0.12], [long, 0.12], [long, m.fence.top], [0, m.fence.top]], thickness: 0, face: 'malla', back: 'malla', edge: 'malla', open: true });
      out.push({ is: 'box', at: [a + 0.08, deck + 0.05, k * z], size: [0.022, m.fence.top, 0.022], look: 'negro', near: true, open: true, repeat: { count: Math.floor((long - 0.1) / m.fence.every), step: [m.fence.every, 0, 0] } });
    }
    for (const d of doors) {
      for (const e of [-gate, 0, gate]) out.push({ is: 'box', at: [d + e, deck, k * z], size: [0.09, m.doors.height + 0.15, 0.12], look: 'marco' });
      out.push({ is: 'box', at: [d, deck + m.doors.height + 0.07, k * z], size: [gate * 2 + 0.09, 0.1, 0.12], look: 'marco', open: true });
      for (const e of [-1, 1]) out.push({ is: 'box', at: [d + (e * gate) / 2, deck + 0.06, k * z], size: [m.doors.leaf - 0.06, m.doors.height, 0.03], look: 'vidrio' });
    }
  }
  // Marcos del techo: dos columnas, una viga y un puntal hacia cada alero.
  const frames = spread(from * 2 + 2, m.frames);
  const col = deckW * 0.56;
  for (const a of frames) {
    for (const k of [-1, 1]) {
      out.push({ is: 'bar', path: [[a, deck, k * col], [a, eave + 0.05, k * col]], r: 0.09, sides: 8, look: 'negro', solid: true });
      out.push({ is: 'bar', path: [[a, eave - 0.6, k * col], [a, eave - 0.02, k * (w - 0.22)]], r: 0.045, look: 'negro' });
    }
    out.push({ is: 'box', at: [a, eave - 0.08, 0], size: [0.14, 0.18, w * 2 - 0.4], look: 'negro', open: true });
  }
  for (const k of [-1, 1]) out.push({ is: 'box', at: [0, eave - 0.02, k * col], size: [l * 2 - 2, 0.16, 0.12], look: 'negro', open: true });
  // Techo con su faldón y sus linternas.
  out.push({ is: 'roof', rect: [-l, -w, l, w], y: eave + 0.16, rise: m.rise, thickness: 0.1, along: 'x', kind: 'gable', hip: [w * 0.9, w * 0.9], top: 'rojo', side: 'rojoOscuro', bottom: 'forro', open: true });
  for (const k of [-1, 1]) {
    out.push({ is: 'box', at: [0, eave - 0.08, k * w], size: [l * 2, 0.28, 0.1], look: 'rojoOscuro', open: true });
    out.push({ is: 'box', at: [k * l, eave - 0.08, 0], size: [0.1, 0.28, w * 2], look: 'rojoOscuro', open: true });
  }
  const [vl, vw, vh, vr] = m.vents.size;
  for (const a of spread(l * 2 - 4, m.vents.every)) {
    out.push({ is: 'box', at: [a, eave + 0.8, 0], size: [vl - 0.8, vh, vw - 0.6], look: 'rejilla', open: true });
    out.push({ is: 'roof', rect: [a - vl / 2, -vw / 2, a + vl / 2, vw / 2], y: eave + 0.8 + vh, rise: vr, thickness: 0.06, along: 'x', kind: 'gable', hip: [0.8, 0.8], top: 'rojo', side: 'rojoOscuro', bottom: 'forro', open: true });
  }
  out.push({ is: 'box', at: [0, eave - 0.18, 0], size: [1.3, 0.09, 0.16], look: 'lampara', open: true });
  for (const a of spread(l * 2 - 4, m.lamps.every)) if (Math.abs(a) > 1) out.push({ is: 'box', at: [a, eave - 0.18, 0], size: [1.3, 0.09, 0.16], look: 'lampara', open: true });
  // Las puntas: reja a los lados del paso, y rampa con sus pasamanos o reja entera.
  const half = m.ramp.width / 2;
  const rail = (path: Vec3[]): Part => ({ is: 'rail', path, height: m.ramp.rail, post: { every: 2, size: [0.07, 0.07], look: 'negro' }, lines: { at: [0.35, 0.68], r: 0.02, look: 'tubo' }, cap: { r: 0.03, look: 'tubo' } });
  for (const [k, on] of [[-1, (s.ramps ?? 1) > 0], [1, s.ramps === 2]] as const) {
    const { length, tip } = (k < 0 && s.ramp) || { length: m.ramp.length, tip: 0 };
    const [a, b] = [k * deckL, k * (deckL + length)];
    if (!on && s.steps === k) {
      const run = m.steps.count * m.steps.tread;
      out.push({ is: 'stairs', from: [a + k * run, 0, 0], to: [a, deck, 0], width: half * 2, steps: m.steps.count, tread: { look: 'anden', thickness: 0.06, nosing: 0.02 }, solid: 'zocalo' });
      for (const e of [-1, 1]) {
        const cheek: Point[] = [[0, -m.sink], [k * (run + 0.1), -m.sink], [k * (run + 0.1), 0.24], [0, deck]];
        out.push({ is: 'plate', at: [a, 0, e * (half + 0.08) + 0.08], outline: k > 0 ? cheek : cheek.reverse(), thickness: 0.16, face: 'zocalo', back: 'zocalo', edge: 'zocalo', solid: true });
        out.push(rail([[a + k * run, 0.2, e * (half + 0.08)], [a, deck, e * (half + 0.08)]]));
        out.push(rail([[k * from, deck, e * half], [k * from, deck, e * z]]));
      }
      continue;
    }
    if (!on) {
      out.push(rail([[k * from, deck, -z], [k * from, deck, z]]));
      continue;
    }
    const grade = (k * (tip + 0.05 - deck)) / length;
    const flat = deck - grade * a;
    out.push({ is: 'slab', ring: [{ rect: [Math.min(a, b), -half, Math.max(a, b), half] }], y: [flat - 0.2, flat], slope: [grade, 0], top: 'anden', side: 'zocalo', bottom: 'zocalo', floor: true });
    out.push({ is: 'box', at: [k * (deckL - m.gate.inset), deck, 0], size: m.gate.size, look: 'marco' });
    if (s.awning === k) {
      const { rise, over, every } = m.awning;
      const [end, near, wide, y] = [b - k * 0.3, k * l, half + over, deck + m.awning.eave];
      const [from, long] = [Math.min(end, near), Math.abs(end - near)];
      out.push({ is: 'roof', rect: [from, -wide, from + long, wide], y, rise, thickness: 0.04, along: 'x', kind: 'gable', top: 'azul', side: 'azul', bottom: 'azul', open: true });
      out.push({ is: 'plate', at: [end, 0, 0], turn: k * 90, outline: [[-wide, y - 0.3], [wide, y - 0.3], [wide, y], [0, y + rise], [-wide, y]], thickness: 0, face: 'azul', back: 'azul', edge: 'azul', open: true });
      const legs = Math.max(2, Math.round(long / every) + 1);
      for (const e of [-1, 1]) {
        out.push({ is: 'box', at: [from + long / 2, y - 0.3, e * wide], size: [long, 0.32, 0.03], look: 'azul', open: true });
        for (let n = 0; n < legs; n++) {
          const x = from + 0.1 + ((long - 0.2) * n) / (legs - 1);
          out.push({ is: 'bar', path: [[x, Math.min(tip, 0) - 0.1, e * (wide - 0.05)], [x, y, e * (wide - 0.05)]], r: 0.04, sides: 6, look: 'tubo', solid: true });
        }
      }
    }
    for (const e of [-1, 1]) {
      out.push(rail([[b, tip + 0.05, e * half], [a, deck, e * half]]));
      out.push(rail([[k * from, deck, e * half], [k * from, deck, e * z]]));
    }
  }
  return out;
}

function lights(f: StopsFile, s: Stop): PlaceLight[] {
  const [c, d] = [Math.cos((s.turn * Math.PI) / 180), Math.sin((s.turn * Math.PI) / 180)];
  return spread(s.size[0] - 4, f.model.lamps.every).map((a) => ({ x: s.at[0] + c * a, z: s.at[1] + d * a, lift: 0, h: f.model.eave - 0.3, out: 0, power: f.model.lamps.power, led: true }));
}

/** Los contornos en el mundo de lo que ocupa una parada (el techo y sus rampas), para que ahí no queden casas, postes ni árboles. */
function footprints(f: StopsFile, s: Stop): Point[][] {
  const { ramp, over } = f.model;
  const [c, d] = [Math.cos((s.turn * Math.PI) / 180), Math.sin((s.turn * Math.PI) / 180)];
  const [l, w, r] = [s.size[0] / 2, s.size[1] / 2, ramp.width / 2 + ramp.clear];
  const box = (a: number, b: number, half: number): Point[] =>
    ([[a, -half], [b, -half], [b, half], [a, half]] as Point[]).map(([x, z]) => [s.at[0] + c * x - d * z, s.at[1] + d * x + c * z]);
  const end = l - over[0] + ramp.clear;
  const out = [box(-l, l, w)];
  if ((s.ramps ?? 1) > 0) out.push(box(-end - (s.ramp?.length ?? ramp.length), -l, r));
  if (s.ramps === 2) out.push(box(l, end + ramp.length, r));
  const { count, tread } = f.model.steps;
  if (s.steps) out.push(box(s.steps * l, s.steps * (end + count * tread), r));
  return out;
}

/** El archivo de pabellón de una parada. */
export function stopFile(f: StopsFile, id: string): PavilionFile {
  const s = f.stops.find((q) => q.id === id);
  if (!s) throw new Error(`${f.name}: no hay una parada "${id}"`);
  return {
    name: `${f.name}: ${id}`,
    sources: f.sources,
    origin: s.at,
    clear: [...footprints(f, s), ...s.clear],
    near: f.near,
    wall: f.wall,
    finishes: f.finishes,
    looks: f.looks,
    buildings: [{ id, at: s.at, turn: s.turn, base: 'ground', parts: parts(f, s) }],
    lights: lights(f, s),
  };
}
