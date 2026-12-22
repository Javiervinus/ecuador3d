import type config from '../../../config/streets-fit.json';

/**
 * Dónde va el borde de una calzada cuando las fachadas no dejan vereda. OSM no trae casi nunca el ancho real
 * y los anchos por clase a veces llegan hasta la pared: aquí se angosta lo dibujado, nunca los edificios.
 * Lo usa pipeline/fit_streets.ts una sola vez para toda la ciudad; el juego solo lee el resultado (fit.ts).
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

/**
 * Reparte el ancho entre fachadas (`front`, del eje a la primera pared a cada lado; Infinity si no hay):
 * primero se angostan los carriles, después se corre la calzada hacia el lado que tiene espacio y solo si
 * no alcanza se quitan los carriles de estacionamiento. La vereda se deja en `target` y baja hasta `min`.
 */
export function fitSection(cfg: FitConfig, c: StreetClass, full: Section, front: readonly [number, number]): Section {
  const { target, min } = cfg.sidewalk;
  const width = full.travel[0] + full.travel[1];
  let least = narrowest(cfg, c, width);
  const middle = (full.travel[1] - full.travel[0]) / 2;
  const curb = [full.travel[0] + full.park[0], full.travel[1] + full.park[1]];
  // Un lado sin pared cerca puede recibir la calzada, pero solo un poco.
  const room = [0, 1].map((s) => (front[s] - curb[s] >= target + cfg.shift ? curb[s] + target + cfg.shift : front[s]));
  if (front[0] - curb[0] >= target && front[1] - curb[1] >= target) return full;
  const drops: [number, number][] = [full.park];
  if (full.park[0] && full.park[1]) drops.push(room[0] - curb[0] < room[1] - curb[1] ? [0, full.park[1]] : [full.park[0], 0]);
  if (full.park[0] || full.park[1]) drops.push([0, 0]);
  let walk = 0;
  let park = drops[drops.length - 1];
  for (const option of drops) {
    walk = Math.min(target, (room[0] + room[1] - least - option[0] - option[1]) / 2);
    if (walk < min) continue;
    park = option;
    break;
  }
  if (cfg.keepParked && !park[0] && !park[1] && (full.park[0] || full.park[1])) {
    // Antes de quitar los dos lados: quedan los carros de uno y se pasa cediéndose el paso.
    const thin = narrowest(cfg, c, width, true);
    const side = !full.park[1] || (full.park[0] && room[0] - curb[0] > room[1] - curb[1]) ? 0 : 1;
    const own = (room[0] + room[1] - thin - full.park[side]) / 2;
    if (own >= min) {
      least = thin;
      walk = Math.min(target, own);
      park = side ? [0, full.park[1]] : [full.park[0], 0];
    }
  }
  if (walk < min) {
    // Un callejón entre casas: dos carros pasan cediéndose el paso.
    least = narrowest(cfg, c, width, true);
    walk = Math.max(0, Math.min(min, (room[0] + room[1] - least) / 2));
  }
  const travel = Math.max(least, Math.min(width, room[0] + room[1] - 2 * walk - park[0] - park[1]));
  // Lo más cerca posible de donde estaba el centro.
  const high = room[1] - walk - park[1] - travel / 2;
  const low = -(room[0] - walk - park[0] - travel / 2);
  const centre = low > high ? (low + high) / 2 : Math.min(high, Math.max(low, middle));
  return { travel: [travel / 2 - centre, travel / 2 + centre], park, walk: full.walk };
}
