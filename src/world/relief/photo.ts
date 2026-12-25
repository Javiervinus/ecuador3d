import * as THREE from 'three/webgpu';
import type { Vec3 } from '../rings';
import { RELIEF_REACH } from '../../formats/relief';

/** Una parte de la foto que sale del muro o se hunde (config/facades/<zona>.json, medida sobre la foto). */
export interface PhotoPiece {
  kind: string;
  /** x0, y0, x1, y1: metros desde el borde izquierdo de la fachada y sobre la vereda. */
  rect: number[];
  /** Metros hacia afuera; negativo, hacia adentro. */
  depth: number;
}

/** Una fachada con foto en el mundo. */
export interface PhotoWall {
  a: { x: number; z: number };
  b: { x: number; z: number };
  /** Altura de la vereda en el mundo. */
  ground: number;
  bottom: number;
  top: number;
  uv: number[];
  relief: PhotoPiece[];
  /** Azar de sus ventanas encendidas. */
  seed: number;
}

/** Vidrio (se enciende de noche y brilla) o muro: cuarto valor de aPhoto. */
const SOLID = 0;
/** Cuánto entra en la foto el borde que se estira por los costados de una pieza (m). */
const EDGE = 0.03;
/** Lo que queda de muro entre un balcón hundido y el borde de la fachada (m): ahí empieza el edificio vecino. */
const PIER = 0.2;
const SUNK = new Set(['window', 'loggia']);

/**
 * La foto repartida en volumen: el paño del muro con los huecos de lo hundido, el fondo y los costados de
 * cada hueco, y una caja por cada pieza que sale. Todo nace en el plano del muro y crece al acercarse
 * (aRelief, como en los edificios sin foto).
 */
export function buildPhotoWalls(walls: PhotoWall[], offset: number): THREE.BufferGeometry {
  const position: number[] = [];
  const relief: number[] = [];
  const photo: number[] = [];
  const index: number[] = [];

  for (const w of walls) {
    const length = Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);
    const [tx, tz] = [(w.b.x - w.a.x) / length, (w.b.z - w.a.z) / length];
    // Hacia la calle: `b` está a la derecha de quien mira.
    const [nx, nz] = [-tz, tx];
    const [u0, v0, u1, v1] = w.uv;
    /** x, y en la fachada; d hacia afuera; (px, py) = de qué parte de la foto sale su color. */
    const vertex = (x: number, y: number, d: number, px: number, py: number, sky: number, glass: number): number => {
      const along = (x / length) * 2 - 1;
      // Tan salida del muro como larga a los lados: en una esquina dos fachadas se tocan.
      const s = x + along * offset;
      position.push(w.a.x + tx * s + nx * offset, w.ground + y, w.a.z + tz * s + nz * offset);
      relief.push(...[nx * d, 0, nz * d].map((m) => Math.round((m / RELIEF_REACH) * 0x7fff)), Math.round(sky * 0x7fff));
      photo.push(u0 + (u1 - u0) * (px / length), v0 + (v1 - v0) * ((py - w.bottom) / (w.top - w.bottom)), glass, 0);
      return position.length / 3 - 1;
    };
    type Corner = [number, number, number, number, number, number];
    const quad = (corners: Corner[], out: Vec3, glass = SOLID): void => {
      const at = ([x, y, d]: Corner): Vec3 => [tx * x + nx * d, y, tz * x + nz * d];
      const [p, q, r] = [at(corners[0]), at(corners[1]), at(corners[2])];
      const e = [0, 1, 2].map((k) => q[k] - p[k]);
      const f = [0, 1, 2].map((k) => r[k] - p[k]);
      const facing = (e[1] * f[2] - e[2] * f[1]) * out[0] + (e[2] * f[0] - e[0] * f[2]) * out[1] + (e[0] * f[1] - e[1] * f[0]) * out[2];
      const i = corners.map((c) => vertex(...c, glass));
      index.push(...(facing >= 0 ? [i[0], i[1], i[2], i[0], i[2], i[3]] : [i[0], i[2], i[1], i[0], i[3], i[2]]));
    };
    const street: Vec3 = [nx, 0, nz];
    const face = (x0: number, y0: number, x1: number, y1: number, d: number, sky: number, glass = SOLID): void =>
      quad([[x0, y0, d, x0, y0, sky], [x1, y0, d, x1, y0, sky], [x1, y1, d, x1, y1, sky], [x0, y1, d, x0, y1, sky]], street, glass);

    const clip = ({ rect, depth }: PhotoPiece): number[] => {
      const pier = depth < 0 ? PIER : 0;
      return [Math.max(pier, rect[0]), Math.max(w.bottom, rect[1]), Math.min(length - pier, rect[2]), Math.min(w.top, rect[3])];
    };
    const sunk = w.relief.filter((p) => p.depth < 0).map((p) => ({ ...p, rect: clip(p) }));
    const proud = w.relief.filter((p) => p.depth > 0).map((p) => ({ ...p, rect: clip(p) }));

    // El paño, por franjas entre los bordes de los huecos.
    const levels = [...new Set([w.bottom, w.top, ...sunk.flatMap((p) => [p.rect[1], p.rect[3]])])].sort((a, b) => a - b);
    for (let k = 0; k + 1 < levels.length; k++) {
      const [y0, y1] = [levels[k], levels[k + 1]];
      const mid = (y0 + y1) / 2;
      let x = 0;
      for (const p of sunk.filter((q) => q.rect[1] < mid && q.rect[3] > mid).sort((a, b) => a.rect[0] - b.rect[0])) {
        if (p.rect[0] > x + 1e-3) face(x, y0, p.rect[0], y1, 0, 1);
        x = Math.max(x, p.rect[2]);
      }
      if (x < length - 1e-3) face(x, y0, length, y1, 0, 1);
    }

    // El canto del paño, hasta el muro del edificio: sin él se ve el cielo entre la foto y el portal.
    const back = -offset - 0.02;
    for (const [y, from, up] of [[w.bottom, w.bottom + EDGE, -1], [w.top, w.top - EDGE, 1]] as const) {
      quad([[0, y, back, 0, from, 0.7], [length, y, back, length, from, 0.7], [length, y, 0, length, from, 0.9], [0, y, 0, 0, from, 0.9]], [0, up, 0]);
    }
    for (const [x, from, sign] of [[0, EDGE, -1], [length, length - EDGE, 1]] as const) {
      quad([[x, w.bottom, back, from, w.bottom, 0.8], [x, w.bottom, 0, from, w.bottom, 0.9], [x, w.top, 0, from, w.top, 0.9], [x, w.top, back, from, w.top, 0.8]], [tx * sign, 0, tz * sign]);
    }

    /** Los cuatro costados entre dos profundidades; `inward` = las paredes de un hueco. */
    const sides = ([x0, y0, x1, y1]: number[], d0: number, d1: number, inward: boolean, skyBack: number): void => {
      // El color sale del filo: de afuera del hueco si es un hueco, de adentro de la pieza si sale.
      const e = inward ? -EDGE : EDGE;
      const s = inward ? -1 : 1;
      const px = (x: number): number => Math.min(length, Math.max(0, x));
      const py = (y: number): number => Math.min(w.top, Math.max(w.bottom, y));
      const side = (x: number, from: number, sign: number): void =>
        quad([[x, y0, d0, px(from), y0, skyBack], [x, y0, d1, px(from), y0, 0.9], [x, y1, d1, px(from), y1, 0.9], [x, y1, d0, px(from), y1, skyBack]], [tx * sign, 0, tz * sign]);
      side(x0, x0 + e, -s);
      side(x1, x1 - e, s);
      const lid = (y: number, from: number, sign: number, sky: number): void =>
        quad([[x0, y, d0, x0, py(from), skyBack * sky], [x1, y, d0, x1, py(from), skyBack * sky], [x1, y, d1, x1, py(from), sky], [x0, y, d1, x0, py(from), sky]], [0, sign, 0]);
      lid(y0, y0 + e, -s, inward ? 1 : 0.5);
      lid(y1, y1 - e, s, inward ? 0.6 : 1);
    };
    sunk.forEach((p, k) => {
      const deep = p.kind === 'loggia';
      // Entre 0,01 y 1: el azar con el que la ventana se enciende de noche.
      const glass = 0.01 + ((w.seed * 0.137 + k * 0.6180339) % 1) * 0.98;
      face(p.rect[0], p.rect[1], p.rect[2], p.rect[3], p.depth, deep ? 0.6 : 0.85, SUNK.has(p.kind) ? glass : SOLID);
      sides(p.rect, p.depth, 0, true, deep ? 0.45 : 0.7);
    });
    for (const p of proud) {
      const [x0, y0, x1, y1] = p.rect;
      const under = sunk.find((q) => (x0 + x1) / 2 > q.rect[0] && (x0 + x1) / 2 < q.rect[2] && (y0 + y1) / 2 > q.rect[1] && (y0 + y1) / 2 < q.rect[3]);
      face(x0, y0, x1, y1, p.depth, 1);
      sides(p.rect, under ? under.depth : 0, p.depth, false, 0.75);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('aRelief', new THREE.BufferAttribute(new Int16Array(relief), 4, true));
  geometry.setAttribute('aPhoto', new THREE.BufferAttribute(new Float32Array(photo), 4));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  geometry.boundingSphere!.radius += 2;
  return geometry;
}
