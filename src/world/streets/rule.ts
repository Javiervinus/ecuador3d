import type config from '../../../config/streets-fit.json';

/**
 * Dónde va el borde de una calzada cuando las fachadas no dejan vereda. OSM no trae casi nunca el ancho real
 * y los anchos por clase a veces llegan hasta la pared: aquí se angosta lo dibujado, nunca los edificios.
 * Lo usa pipeline/streets/fit_streets.ts una sola vez para toda la ciudad; el juego solo lee el resultado (fit.ts).
 */
export type FitConfig = typeof config;

/** Una calle en un punto de su eje: circulación, estacionamiento y vereda a cada lado (m; 0 izquierda, 1 derecha). */
export interface Section {
  travel: [number, number];
  park: [number, number];
  walk: [number, number];
}

export interface StreetClass {
  priority: number;
  lanes: number;
  oneway: boolean;
}

/** Lo menos que puede medir la circulación de una calle (m). */
export function narrowest(cfg: FitConfig, c: StreetClass, width: number, tight = false): number {
  const lane = (cfg.lane as Record<string, number>)[c.priority] ?? 3;
  const least = c.lanes > 0 ? c.lanes * lane : c.oneway ? cfg.unmarked.one : tight ? cfg.unmarked.tight : cfg.unmarked.two;
  return Math.min(width, least);
}

/** Hasta dónde llega la pared de cada lado; uno sin pared cerca puede recibir la calzada, pero solo un poco. */
function roomOf(cfg: FitConfig, full: Section, front: readonly [number, number]): [number, number] {
  const { target } = cfg.sidewalk;
  return [0, 1].map((s) => {
    const curb = full.travel[s] + full.park[s];
    return front[s] - curb >= target + cfg.shift ? curb + target + cfg.shift : front[s];
  }) as [number, number];
}

/** De qué lados hay carril de estacionamiento. */
export type Kept = readonly [boolean, boolean];

/** Lo que mide la circulación si caben los estacionamientos de esos lados; si no caben, null. Entre carros parqueados se pasa cediéndose el paso. */
function fits(cfg: FitConfig, c: StreetClass, full: Section, room: readonly [number, number], keep: Kept): number | null {
  const width = full.travel[0] + full.travel[1];
  const parked = (keep[0] ? full.park[0] : 0) + (keep[1] ? full.park[1] : 0);
  for (const least of cfg.keepParked && (keep[0] || keep[1]) ? [narrowest(cfg, c, width), narrowest(cfg, c, width, true)] : [narrowest(cfg, c, width)]) {
    if ((room[0] + room[1] - least - parked) / 2 >= cfg.sidewalk.min) return least;
  }
  return null;
}

/**
 * De qué lados se queda el estacionamiento a lo largo de una vía (una muestra cada `step` m). Donde solo cabe uno
 * es siempre el mismo: elegido muestra por muestra, el lado iba y venía, y entre un cambio y otro no quedaba
 * largo para un auto. Se busca el reparto con más metros de carril abierto; cada cambio cuesta `keep.turn` m.
 */
export function keptSides(cfg: FitConfig, c: StreetClass, full: Section, fronts: readonly (readonly [number, number])[]): Kept[] {
  const has = [full.park[0] > 0, full.park[1] > 0];
  const states: Kept[] = ([[true, true], [true, false], [false, true], [false, false]] as Kept[]).filter((k) => (!k[0] || has[0]) && (!k[1] || has[1]));
  if (states.length === 1) return fronts.map(() => states[0]);
  const closed = (k: Kept): number => Number(has[0] && !k[0]) + Number(has[1] && !k[1]);
  let cost = states.map(() => 0);
  const from: number[][] = [];
  for (const front of fronts) {
    const room = roomOf(cfg, full, front);
    const spare = [0, 1].map((s) => room[s] - full.travel[s] - full.park[s]);
    const back: number[] = [];
    cost = states.map((k, to) => {
      let best = 0;
      const step = states.map((o, a) => cost[a] + cfg.keep.turn * (Number(o[0] !== k[0]) + Number(o[1] !== k[1])));
      for (let a = 1; a < step.length; a++) if (step[a] < step[best]) best = a;
      back[to] = best;
      // Entre los dos lados, mejor el que tiene más lugar.
      const tight = k[0] !== k[1] && spare[k[0] ? 0 : 1] < spare[k[0] ? 1 : 0] ? cfg.keep.roomier : 0;
      return step[best] + closed(k) * cfg.step + tight + ((k[0] || k[1]) && fits(cfg, c, full, room, k) === null ? 1e6 : 0);
    });
    from.push(back);
  }
  let state = cost.indexOf(Math.min(...cost));
  const out: Kept[] = [];
  for (let k = fronts.length - 1; k >= 0; k--) {
    out.push(states[state]);
    state = from[k][state];
  }
  return out.reverse();
}

/**
 * Reparte el ancho entre fachadas (`front`, del eje a la primera pared a cada lado; Infinity si no hay):
 * primero se angostan los carriles, después se corre la calzada hacia el lado que tiene espacio y solo si
 * no alcanza se quitan los carriles de estacionamiento (`keep` dice cuáles quedan). La vereda se deja en
 * `target` y baja hasta `min`.
 */
export function fitSection(cfg: FitConfig, c: StreetClass, full: Section, front: readonly [number, number], keep: Kept): Section {
  const { target, min } = cfg.sidewalk;
  const width = full.travel[0] + full.travel[1];
  const middle = (full.travel[1] - full.travel[0]) / 2;
  const whole = keep[0] === full.park[0] > 0 && keep[1] === full.park[1] > 0;
  if (whole && [0, 1].every((s) => front[s] - full.travel[s] - full.park[s] >= target)) return full;
  const room = roomOf(cfg, full, front);
  const park: [number, number] = [keep[0] ? full.park[0] : 0, keep[1] ? full.park[1] : 0];
  let least = fits(cfg, c, full, room, keep) ?? narrowest(cfg, c, width);
  let walk = Math.min(target, (room[0] + room[1] - least - park[0] - park[1]) / 2);
  if (walk < min) {
    // Un callejón entre casas: dos carros pasan cediéndose el paso.
    least = narrowest(cfg, c, width, true);
    walk = Math.max(0, Math.min(min, (room[0] + room[1] - least) / 2));
  }
  const travel = Math.max(least, Math.min(width, room[0] + room[1] - 2 * walk - park[0] - park[1]));
  // Lo más cerca posible de donde estaba el centro.
  const high = room[1] - walk - park[1] - travel / 2;
  const low = -(room[0] - walk - park[0] - travel / 2);
  const best = low > high ? (low + high) / 2 : Math.min(high, Math.max(low, middle));
  // El eje queda siempre dentro de la calzada.
  const centre = Math.min(travel / 2, Math.max(-travel / 2, best));
  return { travel: [travel / 2 - centre, travel / 2 + centre], park, walk: full.walk };
}

/**
 * Cierra el estacionamiento solo frente a la pared que lo estorba. Entre dos muestras las medidas van en línea
 * recta: alcanza con que, hasta donde llega lo que se midió en cada una (`keep.hold`, parte del camino a la de al
 * lado), el carril a medio cerrar deje pasar la vereda. Antes se tomaba la pared más cercana de tres muestras
 * seguidas, y un solo saliente cerraba más de 20 m de carril.
 */
export function clearWalls(cfg: FitConfig, sections: readonly Section[], fronts: readonly (readonly [number, number])[]): void {
  const n = sections.length;
  const { hold } = cfg.keep;
  for (const side of [0, 1]) {
    const slack = sections.map((s, k) => {
      const wide = Math.max(s.travel[side], ...[k - 1, k + 1].filter((q) => q >= 0 && q < n).map((q) => s.travel[side] + (sections[q].travel[side] - s.travel[side]) * hold));
      return Math.max(0, fronts[k][side] - wide - cfg.sidewalk.min);
    });
    sections.forEach((s, k) => (s.park[side] = Math.min(s.park[side], slack[k])));
    for (let k = 0; k < n; k++) for (const q of [k - 1, k + 1]) {
      if (q < 0 || q >= n) continue;
      sections[q].park[side] = Math.min(sections[q].park[side], Math.max(0, slack[k] - sections[k].park[side] * (1 - hold)) / hold);
    }
    for (let k = 1; k < n; k++) sections[k].park[side] = Math.min(sections[k].park[side], sections[k - 1].park[side] + cfg.slope.park * cfg.step);
    for (let k = n - 2; k >= 0; k--) sections[k].park[side] = Math.min(sections[k].park[side], sections[k + 1].park[side] + cfg.slope.park * cfg.step);
  }
}
