import type config from '../../config/clutter.json';
import type { ClutterShares } from '../formats/districts';
import type { FindDistrict } from './relief/districts';
import { rand } from './rings';

export type ClutterConfig = typeof config & { districts: Record<string, ClutterShares> };

/** Lo que va en la vereda, y los bloques junto al carril de la Metrovía (streets/busLane.ts); el orden es el de los datos que arma el worker. */
export const CLUTTER = ['tree', 'bags', 'bin', 'pot', 'block'] as const;
/** Números por sitio: qué es, x, z, hacia los edificios (los bloques, a lo largo de la calle; rad, atan2(z, x)) y su azar (0 a 1). */
export const SPOT_STRIDE = 5;

/** Una calle, como la necesita `clutterSpots`: `side` −1 es la izquierda. */
export interface ClutterRoad {
  priority: number;
  xz: number[];
  s: number[];
  /** De su eje al bordillo y ancho de la vereda en `s`, de un lado (0 izquierda, 1 derecha). */
  edge(s: number, side: number): [curb: number, walk: number];
  /** Centro y medio largo de cada intersección, y pasos cebra. */
  boxes: number[];
  crossings: number[];
  seed: number;
}

/**
 * Dónde van los árboles de vereda, las fundas de basura, los tachos y las macetas de una calle. Los datos
 * no los traen: cuántos hay depende del barrio (`clutter` en su style.json) y el lugar sale de los datos de la
 * calle, así que siempre es el mismo. `free` descarta lo que cae en otra calzada o fuera del tramo.
 */
export function clutterSpots(road: ClutterRoad, cfg: ClutterConfig, find: FindDistrict, free: (x: number, z: number) => boolean, out: number[]): void {
  const { xz, s, seed } = road;
  if (road.priority < cfg.minPriority || road.priority > cfg.maxPriority) return;
  const shares = cfg.districts[find(xz[0], xz[1], seed).id];
  if (!shares) return;
  CLUTTER.forEach((name, kind) => {
    if (name === 'block') return;
    const rule = cfg.spots[name];
    const share = shares[name];
    for (let side = 0; side < 2; side++) {
      if (!share) continue;
      let k = 0;
      for (let c = Math.ceil(s[0] / rule.every); c * rule.every <= s[s.length - 1]; c++) {
        const r = (salt: number): number => rand(seed + c, 31 + kind * 8 + side * 4 + salt);
        if (r(0) >= share) continue;
        const at = Math.min(s[s.length - 1], (c + (r(1) - 0.5) * 0.5) * rule.every);
        if (at < s[0]) continue;
        const [curb, walk] = road.edge(at, side);
        if (walk < rule.minWalk) continue;
        let clear = true;
        for (let b = 0; b < road.boxes.length; b += 2) if (Math.abs(at - road.boxes[b]) < road.boxes[b + 1] + rule.corner) clear = false;
        for (const p of road.crossings) if (Math.abs(at - p) < rule.crossing) clear = false;
        if (!clear) continue;
        while (k + 2 < s.length && s[k + 1] < at) k++;
        const [ax, az, bx, bz] = [xz[k * 2], xz[k * 2 + 1], xz[k * 2 + 2], xz[k * 2 + 3]];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.01) continue;
        const [dx, dz] = [(bx - ax) / len, (bz - az) / len];
        // x = este, z = sur: a la derecha del sentido de la calle queda (−dz, dx).
        const way = side === 0 ? -1 : 1;
        const [nx, nz] = [-dz * way, dx * way];
        const along = Math.max(0, at - s[k]);
        // Las macetas arrancan al fondo de la vereda: buscan su pared en el hilo principal.
        const off = curb + (name === 'pot' ? walk - 0.3 : rule.inset);
        const x = ax + dx * along + nx * off;
        const z = az + dz * along + nz * off;
        if (free(x, z)) out.push(kind, x, z, Math.atan2(nz, nx), r(2));
      }
    }
  });
}
