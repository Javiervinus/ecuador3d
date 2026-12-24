import type pavement from '../../../config/pavement.json';

/**
 * El parterre angosto de una avenida (m): entre qué anchos se cuida (`least`, `most`), hasta cuál se ensancha (`full`) y cuánto
 * como mucho (`grow`), y desde qué largo cuenta. A 1,25 m por texel, uno de menos de `full` saldría festoneado y en pedazos.
 * `walk`: hasta dónde llega el cemento desde cada bordillo, por suelo (GROUND): entero, o el puro bordillo.
 * `island`: el de cualquier ancho, hasta `over`: qué clases de calle, qué parte de una pieza de suelo tiene que serlo para que lo
 * sea toda, con sus puntas, y su bordillo. `half`: el que los datos dan como vereda de la izquierda: hasta qué ancho, qué parte
 * de la calle tiene que tener enfrente la otra calzada y desde cuánto de ella se decide.
 */
export type MedianConfig = (typeof pavement)['streets']['median'];

/** Lo que lleva uno que ya mide `full`: casi nada, solo para saber que es un parterre. */
const NONE = 1e-3;
/** Hasta dónde se busca la otra calzada y, si cae fuera del tramo, a cuánto por la misma calle se copia su medida (m). */
const REACH = { over: 5.6, along: 24 };
/** Cuánto menos que `least` (m) puede medir un pedazo si a los dos lados, a `along` texeles o menos, el parterre sigue. */
const WEAK = { short: 0.35, along: 3 };
/** El borde corrido hacia adentro de cada calzada (m): desde aquí la raya amarilla lo sigue, y va entera a `near`. */
const INSIDE = { far: 2.4, near: 0.8 };

export interface StripFields {
  /** Distancia al borde de la calzada de carros más cercana. */
  curb: Float32Array;
  /** De qué calle es cada texel, hacia dónde va ahí y a qué distancia de su eje cae, con signo. */
  owner: Float32Array;
  bearing: Float32Array;
  across: Float32Array;
}

/**
 * Los parterres angostos entre dos calzadas de una mano (`single`): cuánto corre el borde (m) en cada texel para que en la
 * mezcla quede siempre una franja entera. Cada calzada mide su distancia en línea recta, así que el borde sigue derecho.
 */
export function narrowMedians({ curb, owner, bearing, across }: StripFields, single: boolean[], cfg: MedianConfig, side: number, t: number): Float32Array {
  const move = new Float32Array(curb.length);
  const over = Math.ceil(REACH.over / t);
  /** Texeles cuya otra calzada cae en el tramo de al lado. */
  const blind: number[] = [];
  const weak: number[] = [];
  // Casi siempre es el mismo tramo de calle que en el texel anterior.
  let [heading, sin, cos] = [0, 0, 1];
  for (let p = 0; p < curb.length; p++) {
    if (curb[p] < -INSIDE.far || curb[p] >= cfg.most || owner[p] < 0 || !single[owner[p]]) continue;
    const out = across[p] < 0 ? -1 : 1;
    if (bearing[p] !== heading) [heading, sin, cos] = [bearing[p], Math.sin(bearing[p]), Math.cos(bearing[p])];
    const nx = -sin * out;
    const nz = cos * out;
    const col = p % side;
    const row = (p - col) / side;
    for (let k = 1; k <= over; k++) {
      const i = Math.round(col + nx * k);
      const j = Math.round(row + nz * k);
      if (i < 0 || j < 0 || i >= side || j >= side) {
        blind.push(p);
        break;
      }
      const q = j * side + i;
      if (owner[q] < 0 || owner[q] === owner[p]) continue;
      const wide = curb[p] + curb[q] + ((i - col) * nx + (j - row) * nz) * t;
      if (!single[owner[q]] || wide < cfg.least - WEAK.short || wide >= cfg.most) break;
      const facing = (nx * -Math.sin(bearing[q]) + nz * Math.cos(bearing[q])) * (across[q] < 0 ? -1 : 1);
      if (facing >= -0.95) break;
      if (wide < cfg.least) weak.push(p);
      else move[p] = Math.max(NONE, Math.min(cfg.grow, cfg.full - wide) / 2);
      break;
    }
  }
  const measured = move.slice();
  for (const p of weak) {
    const next = [1, -1].map((way) => {
      for (let k = 1; k <= WEAK.along; k++) {
        const i = Math.round((p % side) + Math.cos(bearing[p]) * k * way);
        const j = Math.round(Math.floor(p / side) + Math.sin(bearing[p]) * k * way);
        const found = i < 0 || j < 0 || i >= side || j >= side ? 0 : measured[j * side + i];
        if (found) return found;
      }
      return 0;
    });
    if (next[0] && next[1]) move[p] = Math.max(next[0], next[1]);
  }
  for (const p of blind) {
    const [ex, ez] = [Math.cos(bearing[p]), Math.sin(bearing[p])];
    const col = p % side;
    const row = (p - col) / side;
    for (let k = 1; k * t <= REACH.along && !move[p]; k++) {
      for (const way of [k, -k]) {
        const [i, j] = [Math.round(col + ex * way), Math.round(row + ez * way)];
        if (i < 0 || j < 0 || i >= side || j >= side) continue;
        const q = j * side + i;
        if (owner[q] === owner[p] && (across[q] < 0) === (across[p] < 0) && Math.abs(curb[q] - curb[p]) < t) move[p] ||= measured[q];
      }
    }
  }
  keepLong(move, side, cfg.length / t);
  return move;
}

/**
 * El suelo entre las dos calzadas de una avenida (`divided`: de una mano y sin vereda a su izquierda): 1 en cada texel que, hacia
 * su izquierda, tiene enfrente la otra, aunque por el medio vaya un sendero (`path`). Un acceso o una rampa no tiene ninguna, y su
 * orilla se queda como está.
 */
export function betweenHalves({ curb, owner, bearing, across }: StripFields, divided: boolean[], path: boolean[], cfg: MedianConfig, side: number, t: number): Uint8Array {
  const found = new Uint8Array(curb.length);
  if (!divided.includes(true)) return found;
  const over = Math.ceil(cfg.island.over / t);
  /** Texeles cuya otra calzada cae en el tramo de al lado: valen lo que otro de la misma calle o, si no hay, que sí. */
  const blind: number[] = [];
  let [heading, sin, cos] = [0, 0, 1];
  for (let p = 0; p < curb.length; p++) {
    if (curb[p] <= 0 || owner[p] < 0 || across[p] >= 0 || !divided[owner[p]]) continue;
    if (bearing[p] !== heading) [heading, sin, cos] = [bearing[p], Math.sin(bearing[p]), Math.cos(bearing[p])];
    const col = p % side;
    const row = (p - col) / side;
    for (let k = 1; k <= over; k++) {
      const i = Math.round(col + sin * k);
      const j = Math.round(row - cos * k);
      if (i < 0 || j < 0 || i >= side || j >= side) {
        blind.push(p);
        break;
      }
      const q = j * side + i;
      if (owner[q] < 0 || owner[q] === owner[p] || path[owner[q]]) continue;
      if (!divided[owner[q]] || across[q] >= 0 || Math.cos(bearing[q] - bearing[p]) >= -0.9) break;
      found[p] = 1;
      // Lo que hay hasta allá, que puede ser del sendero.
      for (let r = 1; r < k; r++) {
        const between = Math.round(row - cos * r) * side + Math.round(col + sin * r);
        if (curb[between] > 0) found[between] = 1;
      }
      break;
    }
  }
  const unseen = new Set(blind);
  /** Lo que vale el texel de la misma orilla que está `way` más allá por la calle (−1 = no está, o tampoco se sabe). */
  const alongside = (p: number, way: number): number => {
    const i = Math.round((p % side) + Math.cos(bearing[p]) * way);
    const j = Math.round(Math.floor(p / side) + Math.sin(bearing[p]) * way);
    const q = j * side + i;
    if (i < 0 || j < 0 || i >= side || j >= side || unseen.has(q)) return -1;
    return owner[q] === owner[p] && across[q] < 0 && Math.abs(curb[q] - curb[p]) < t ? found[q] : -1;
  };
  for (const p of blind) {
    let same = -1;
    for (let k = 1; same < 0 && k * t <= REACH.along; k++) same = Math.max(alongside(p, k), alongside(p, -k));
    found[p] = same < 0 ? 1 : same;
  }
  return found;
}

/**
 * Qué calles de una mano (`single`) son media avenida aunque los datos le den una vereda a su izquierda: esa vereda es el
 * parterre, porque a `near` m o menos de su bordillo ya está la otra calzada, que va al revés, en casi todo su largo.
 */
export function halfAvenues({ curb, owner, bearing, across }: StripFields, single: boolean[], cfg: MedianConfig, side: number, t: number): boolean[] {
  const seen = single.map(() => [0, 0]);
  const { near, share, least } = cfg.half;
  const over = Math.ceil(near / t);
  for (let p = 0; p < curb.length; p++) {
    if (curb[p] <= 0 || curb[p] >= t || owner[p] < 0 || across[p] >= 0 || !single[owner[p]]) continue;
    const [sin, cos] = [Math.sin(bearing[p]), Math.cos(bearing[p])];
    const col = p % side;
    const row = (p - col) / side;
    for (let k = 1; k <= over + 1; k++) {
      const i = Math.round(col + sin * k);
      const j = Math.round(row - cos * k);
      if (i < 0 || j < 0 || i >= side || j >= side) break;
      const q = j * side + i;
      const met = owner[q] >= 0 && owner[q] !== owner[p] && curb[q] < 0;
      if (!met && k <= over) continue;
      seen[owner[p]][1]++;
      if (met && single[owner[q]] && across[q] < 0 && Math.cos(bearing[q] - bearing[p]) < -0.9) seen[owner[p]][0]++;
      break;
    }
  }
  return seen.map(([yes, all]) => all * t >= least && yes >= all * share);
}

/** Cuánto se corre de su eje lo que pinta la calzada a `curb` m del borde viejo: así su raya no queda bajo el parterre. */
export const shiftAt = (curb: number, move: number): number => move * Math.min(1, Math.max(0, (curb + INSIDE.far) / (INSIDE.far - INSIDE.near)));

/** Deja solo las franjas que miden `length` texeles o más de punta a punta. */
function keepLong(move: Float32Array, side: number, length: number): void {
  const seen = new Uint8Array(move.length);
  for (let seed = 0; seed < move.length; seed++) {
    if (!move[seed] || seen[seed]) continue;
    const piece = [seed];
    seen[seed] = 1;
    let [i0, i1, j0, j1] = [side, 0, side, 0];
    for (const p of piece) {
      const i = p % side;
      const j = (p - i) / side;
      [i0, i1, j0, j1] = [Math.min(i0, i), Math.max(i1, i), Math.min(j0, j), Math.max(j1, j)];
      for (let b = Math.max(0, j - 1); b <= Math.min(side - 1, j + 1); b++) {
        for (let a = Math.max(0, i - 1); a <= Math.min(side - 1, i + 1); a++) {
          const q = b * side + a;
          if (!move[q] || seen[q]) continue;
          seen[q] = 1;
          piece.push(q);
        }
      }
    }
    // La que toca la orilla del tramo sigue en el de al lado.
    const whole = i0 > 0 && j0 > 0 && i1 < side - 1 && j1 < side - 1;
    if (whole && Math.hypot(i1 - i0, j1 - j0) < length) for (const p of piece) move[p] = 0;
  }
}
