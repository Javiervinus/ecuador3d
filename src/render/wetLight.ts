import * as THREE from 'three/webgpu';
import config from '../../config/pavement.json';
import { type Node, shared, tsl } from './tsl';

const { lamps, horizon } = config.rain;

/**
 * Lo que el suelo mojado refleja sin dibujar nada otra vez (lo escribe world/wetStreets.ts), en un solo
 * arreglo de cuatro en cuatro valores: dos por farol (dónde está su luz y su intensidad; su color) y
 * después, de a dos rumbos, la fachada que más cielo tapa en cada uno (altura del borde y a cuántos metros).
 */
const values = Array.from({ length: lamps.most * 2 + horizon.bearings / 2 }, () => new THREE.Vector4());
const list: Node = tsl.uniformArray(values, 'vec4').setGroup(tsl.renderGroup);

export const wetLight = {
  /** Cuántos faroles hay en la lista. */
  uLamps: shared(0, 'int'),
  setLamp(k: number, x: number, y: number, z: number, power: number): void {
    values[k * 2].set(x, y, z, power);
  },
  setTint(k: number, r: number, g: number, b: number): void {
    values[k * 2 + 1].set(r, g, b, 0);
  },
  setWall(bearing: number, top: number, away: number): void {
    const pair = values[lamps.most * 2 + (bearing >> 1)];
    if (bearing & 1) pair.set(pair.x, pair.y, top, away);
    else pair.set(top, away, pair.z, pair.w);
  },
};

/** Luz de un farol: posición (xyz) e intensidad (w). */
export const lampAt = (k: Node): Node => list.element(k.mul(2));
export const lampTint = (k: Node): Node => list.element(k.mul(2).add(1)).rgb;

/** Con números de coma flotante: los enteros se dividen distinto en cada lenguaje de shader. */
const wall = (bearing: Node): Node => {
  const pair = tsl.floor(bearing.div(2)).toVar();
  const two = list.element(tsl.int(pair).add(lamps.most * 2)).toVar();
  return tsl.select(bearing.sub(pair.mul(2)).lessThan(0.5), two.xy, two.zw);
};

/** La fachada en un rumbo (vueltas, desde +x hacia +z): altura de su borde y a cuántos metros de la cámara. */
export const wallAt = (turn: Node): Node => {
  const at = tsl.fract(turn).mul(horizon.bearings).toVar();
  const first = tsl.min(tsl.floor(at), horizon.bearings - 1).toVar();
  const second = tsl.select(first.lessThan(horizon.bearings - 1.5), first.add(1), 0);
  return tsl.mix(wall(first), wall(second.toVar()), at.sub(first));
};

/**
 * Las fachadas alrededor de un rumbo y cuánto pesa cada una (juntas, 1), para lo que dispersa el reflejo: del peso
 * entero en su rumbo a nada a `horizon.wide` rumbos, así que ninguna entra ni sale de golpe.
 */
export const wallsAround = (turn: Node): { wall: Node; weight: Node }[] => {
  const { bearings, wide } = horizon;
  const at = tsl.fract(turn).mul(bearings).toVar();
  const first = tsl.floor(at).toVar();
  return Array.from({ length: wide * 2 }, (_, k) => {
    const near = first.add(k - wide + 1).toVar();
    const bearing = near.sub(tsl.floor(near.div(bearings)).mul(bearings)).toVar();
    return { wall: wall(bearing).toVar(), weight: near.sub(at).abs().div(wide).oneMinus().div(wide) };
  });
};
