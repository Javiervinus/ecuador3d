import * as THREE from 'three/webgpu';
import type { MonumentBase } from './monumentParts';

/**
 * Hemiciclo de La Rotonda (config/game.json → monuments.list, tipo `hemicycle`). Lo que se ve llega ya hecho
 * (config/rotonda.json, world/bronzes.ts) y su piso con las gradas de afuera es del suelo de la zona
 * (config/grounds/zones/malecon.json); acá, contra qué se choca, por dónde se camina y los árboles de los lados.
 * Marco local: origen en el centro de la columnata, a nivel de la plataforma; +x, a la ciudad; +z, al norte.
 */
export interface Hemicycle extends MonumentBase {
  solids: {
    /** Centro (x, z), medio largo en x, medio ancho en z, de qué altura a cuál y si se pisa (1) o solo ataja (0). Lo que no está en el eje va también espejado. */
    boxes: number[][];
    /** Anillos del lado del río: radios, medio arco (grados), de qué altura a cuál y si se pisa. */
    rings: number[][];
    /** Columnas: cuántas, cada cuántos grados, radio de la curva, el suyo, de qué altura a cuál. */
    columns: number[];
  };
  /** Árboles de las jardineras de los lados: x, z, alto, radio. */
  trees: { color: string; list: number[][] };
}

/** Lo que el hemiciclo necesita de Monuments (world/monuments.ts); alturas del mundo. */
export interface HemicycleKit {
  /** Altura de la plataforma. */
  base: number;
  terrain(x: number, z: number): number;
  box(x: number, z: number, halfU: number, halfV: number, angle: number, top: number, floor: boolean, bottom: number): void;
  circle(x: number, z: number, r: number, top: number, floor: boolean, bottom: number): void;
  ring(inner: number, outer: number, angle: number, halfArc: number, top: number, floor: boolean, bottom: number): void;
  tree(x: number, z: number, y: number, height: number, radius: number, color: THREE.Color): void;
}

export function buildHemicycle({ solids, trees }: Hemicycle, kit: HemicycleKit): void {
  const { base } = kit;
  const rad = THREE.MathUtils.degToRad;
  for (const [x, z, halfX, halfZ, from, to, stand] of solids.boxes) {
    for (const side of z ? [-1, 1] : [1]) kit.box(x, side * z, halfX, halfZ, 0, base + to, !!stand, base + from);
  }
  for (const [inner, outer, half, from, to, stand] of solids.rings) kit.ring(inner, outer, Math.PI, rad(half), base + to, !!stand, base + from);
  const [count, step, radius, r, from, to] = solids.columns;
  for (let k = 0; k < count; k++) {
    const a = Math.PI + rad((k - (count - 1) / 2) * step);
    kit.circle(Math.cos(a) * radius, Math.sin(a) * radius, r, base + to, false, base + from);
  }
  const green = new THREE.Color(trees.color);
  for (const [x, z, height, crown] of trees.list) kit.tree(x, z, kit.terrain(x, z), height, crown, green);
}
