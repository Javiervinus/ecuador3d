import type { Heightmap } from './heightmap';

/** Un lago con su propio nivel, tal como viene en water.json (paso `settle`, config → terrain.levels.lakes). */
export interface LakeFile {
  /** Cuál de los polígonos del agua es. */
  polygon: number;
  /** Altura de su agua (m). */
  level: number;
  /** Hasta dónde se dibuja: las celdas del relieve que tocan su lecho. Polígonos de anillos [x, z, …]. */
  outline: number[][][];
}

/** Par-impar sobre todos los anillos: adentro del contorno y fuera de sus huecos. */
function inside(rings: readonly number[][], x: number, z: number): boolean {
  let odd = false;
  for (const ring of rings) {
    for (let k = 0, p = ring.length - 2; k < ring.length; p = k, k += 2) {
      if (ring[p + 1] > z !== ring[k + 1] > z && x < ring[p] + ((ring[k] - ring[p]) * (z - ring[p + 1])) / (ring[k + 1] - ring[p + 1])) odd = !odd;
    }
  }
  return odd;
}

/** Los lagos que no están al nivel del río: los de las lomas y los de las urbanizaciones. */
export class Lakes {
  private readonly parts: { level: number; rings: number[][]; x0: number; x1: number; z0: number; z1: number }[];

  constructor(readonly list: readonly LakeFile[]) {
    this.parts = list.flatMap(({ level, outline }) =>
      outline.map((rings) => {
        const xs = rings[0].filter((_, k) => k % 2 === 0);
        const zs = rings[0].filter((_, k) => k % 2 === 1);
        return { level, rings, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
      }),
    );
  }

  /** El nivel del lago en un punto, o −Infinity donde no hay ninguno. */
  at(x: number, z: number): number {
    let level = -Infinity;
    for (const p of this.parts) if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1 && p.level > level && inside(p.rings, x, z)) level = p.level;
    return level;
  }

  /** Las alturas del relieve (una cada `every`) que tocan un lago, orilla incluida, con su nivel. */
  nodes(hm: Heightmap, every: number, visit: (column: number, row: number, level: number) => void): void {
    const step = hm.spacing * every;
    const reach = hm.spacing / 2;
    for (const p of this.parts) {
      for (let r = Math.max(Math.ceil((p.z0 - hm.zmin) / step), 0); hm.zmin + r * step <= p.z1; r++) {
        for (let c = Math.max(Math.ceil((p.x0 - hm.xmin) / step), 0); hm.xmin + c * step <= p.x1; c++) {
          const [x, z] = [hm.xmin + c * step, hm.zmin + r * step];
          // La orilla cae justo en el borde del contorno: se mira en las cuatro celdas que la rodean.
          if ([-reach, reach].some((dx) => [-reach, reach].some((dz) => inside(p.rings, x + dx, z + dz)))) visit(c, r, p.level);
        }
      }
    }
  }
}
