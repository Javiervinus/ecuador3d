import * as THREE from 'three/webgpu';
import { type PlaceKit, type PlaceType, complete, needIn } from './placeKit';

/**
 * Hemiciclo de La Rotonda (config/sites/rotonda.json). Lo que se ve llega ya hecho
 * (config/rotonda.json, world/bronzes.ts) y su piso con las gradas de afuera es del suelo de la zona
 * (config/grounds/zones/malecon.json); acá, contra qué se choca, por dónde se camina y los árboles de los lados.
 * Marco local: origen en el centro de la columnata, a nivel de la plataforma; +x, a la ciudad; +z, al norte.
 */
export interface HemicycleFile {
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

function build({ solids, trees }: HemicycleFile, kit: PlaceKit): void {
  // La plataforma va al nivel del suelo de su zona; las alturas del archivo, desde ella.
  const base = kit.terrain(0, 0);
  kit.root.position.y = base;
  const rad = THREE.MathUtils.degToRad;
  for (const [x, z, halfX, halfZ, from, to, stand] of solids.boxes) {
    for (const side of z ? [-1, 1] : [1]) kit.box(x, side * z, halfX, halfZ, 0, base + to, !!stand, base + from);
  }
  for (const [inner, outer, half, from, to, stand] of solids.rings) kit.ring(0, 0, inner, outer, Math.PI, rad(half), base + to, !!stand, base + from);
  const [count, step, radius, r, from, to] = solids.columns;
  for (let k = 0; k < count; k++) {
    const a = Math.PI + rad((k - (count - 1) / 2) * step);
    kit.circle(Math.cos(a) * radius, Math.sin(a) * radius, r, base + to, false, base + from);
  }
  const green = new THREE.Color(trees.color);
  for (const [x, z, height, crown] of trees.list) kit.tree(x, z, kit.terrain(x, z), height, crown, green);
}

function check(f: HemicycleFile, where: string): void {
  complete(f, ['solids', 'trees'], where);
  const need = needIn(where);
  need(f.solids.boxes.every((box) => box.length >= 6), 'cada caja: [x, z, medio largo, medio ancho, desde, hasta, se pisa]');
  need(f.solids.rings.every((ring) => ring.length >= 5), 'cada anillo: [radio de adentro, de afuera, medio arco, desde, hasta, se pisa]');
  need(f.solids.columns.length === 6, '"columns" es [cuántas, cada cuántos grados, radio de la curva, el suyo, desde, hasta]');
  need(f.trees.list.every((tree) => tree.length === 4), 'cada árbol: [x, z, alto, copa]');
}

export const HEMICYCLE: PlaceType<HemicycleFile> = {
  check,
  signs: () => [],
  lights: () => [],
  clear: () => [],
  landmark: true,
  *build(f, kit) {
    build(f, kit);
    yield;
  },
};
