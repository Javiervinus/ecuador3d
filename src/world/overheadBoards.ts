import * as THREE from 'three/webgpu';
import config from '../../config/boards.json';
import type { SignAtlasConfig } from '../render/signAtlas';
import type { Bridges } from './bridges';
import type { Heightmap } from './heightmap';
import { type Board, buildBoards } from './tunnels/signs';

/** Letreros verdes de tránsito que van juntos, de izquierda a derecha de quien los lee (config/boards.json). */
interface Row extends Pick<Board, 'at' | 'heading'> {
  boards: (Pick<Board, 'size' | 'lines'> & { right?: number })[];
  /** Metros entre uno y otro (si no, `space`). Con `right` en un letrero, ese va a esos metros a la derecha de `at`. */
  space?: number;
}
/** Colgados del costado del tablero más cercano a `at`. */
interface Hung extends Row {
  /** Metros de su borde de arriba sobre la calzada del tablero (si no, `top`). */
  top?: number;
}
/** En un pórtico de celosía sobre la calle. */
interface Gantry extends Row {
  /** Alto de su borde de abajo sobre la calzada en `at`, y a cuántos metros a la derecha de `at` va cada pata (ninguna: los lleva el pórtico de otra fila). */
  height: number;
  legs: number[];
}

/** Cada letrero de una fila con su centro, en metros a la derecha del de la fila. */
function spread({ boards, space = config.space }: Row): { size: number[]; lines: Board['lines']; right: number }[] {
  let left = -(boards.reduce((sum, b) => sum + b.size[0], 0) + space * (boards.length - 1)) / 2;
  return boards.map(({ size, lines, right }) => {
    const middle = right ?? left + size[0] / 2;
    left += size[0] + space;
    return { size, lines, right: middle };
  });
}

/** Los letreros verdes de los pasos a desnivel y los pórticos, en una malla. El que se queda sin su tablero no va. */
export function hangBoards(bridges: Pick<Bridges, 'sideAt' | 'deckAt' | 'addPost'>, atlas: SignAtlasConfig, heightmap: Heightmap): THREE.Mesh | null {
  const boards: Board[] = [];
  /** El punto a `right` m a la derecha de quien va hacia `heading`. */
  const beside = (x: number, z: number, heading: number, right: number): [number, number] => {
    const turn = THREE.MathUtils.degToRad(heading);
    return [x + Math.cos(turn) * right, z + Math.sin(turn) * right];
  };
  for (const row of config.hung as Hung[]) {
    const middle = bridges.sideAt(row.at[0], row.at[1], row.heading, config.gap, config.reach);
    for (const { size, lines, right } of spread(row)) {
      // Cada uno sigue la curva y la cuesta del tablero donde le toca.
      const side = middle && bridges.sideAt(...beside(middle.x, middle.z, middle.heading, right), middle.heading, config.gap, 3);
      if (!side) {
        console.warn(`[letreros] sin tablero: ${row.at.join(', ')}`);
        continue;
      }
      boards.push({ at: [side.x, side.z], heading: side.heading, height: 0, level: side.y + (row.top ?? config.top) - size[1], size, arm: 0, lines });
    }
  }
  for (const row of config.gantries as Gantry[]) {
    const [x, z] = row.at;
    const level = Math.max(heightmap.sample(x, z), bridges.deckAt(x, z, Infinity)) + row.height;
    const { deep } = config.style.truss;
    const last = Math.max(...row.legs);
    const [fx, fz] = beside(0, 0, row.heading - 90, 0.12 + deep / 2);
    const feet = row.legs.map((leg) => beside(x + fx, z + fz, row.heading, leg + (leg === last ? -1 : 1) * (deep / 2)));
    // La celosía va por la mitad del más alto, que es el que la lleva; las patas bajan hasta el suelo más hondo.
    const tallest = Math.max(...row.boards.map((b) => b.size[1]));
    const holder = row.legs.length ? row.boards.findIndex((b) => b.size[1] === tallest) : -1;
    const height = level - Math.min(...feet.map(([px, pz]) => heightmap.sample(px, pz)));
    spread(row).forEach(({ size, lines, right }, k) => {
      const truss = k === holder ? row.legs.map((leg) => leg - right) : undefined;
      boards.push({ at: beside(x, z, row.heading, right), heading: row.heading, height, level: level + (tallest - size[1]) / 2, size, arm: 0, lines, truss });
    });
    for (const [px, pz] of feet) bridges.addPost(px, pz, deep * 0.7, level + tallest);
  }
  const mesh = buildBoards(boards, config.style, atlas, heightmap);
  if (mesh) mesh.name = 'overhead-boards';
  return mesh;
}
