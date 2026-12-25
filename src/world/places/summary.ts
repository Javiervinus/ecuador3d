import type { SignFace } from '../../render/signAtlas';
import type { OwnBridges, Place, PlaceLight } from '../placeKit';
import type { Outline } from './footing';

/** Un árbol: dónde va y cuánto sobre el suelo, su alto, el radio de su copa y su color (sRGB). */
export type TreeGift = readonly [x: number, z: number, lift: number, height: number, radius: number, r: number, g: number, b: number];

/** Una palmera: dónde va y cuánto sobre el suelo, su alto y, si no se apoya en el suelo que tiene debajo, el contorno en cuyo medio se apoya. */
export type PalmGift = readonly [x: number, z: number, lift: number, height: number, on?: Outline];

/** Un auto estacionado: su centro, hacia dónde mira y cuánto sobre el suelo. */
export type CarGift = readonly [x: number, z: number, angle: number, lift: number];

/** Un asiento: dónde, hacia dónde mira quien se sienta y a cuánto del piso. */
export type SeatGift = readonly [x: number, z: number, face: number, seat: number];

/** Lo que un lugar le da a la ciudad para que lo ponga ella, en su marco local (world/places/gifts.ts). */
export interface PlaceGifts {
  trees: TreeGift[];
  palms: PalmGift[];
  cars: CarGift[];
  seats: SeatGift[];
}

/**
 * Lo que hace falta saber de un lugar antes de que llegue su archivo: qué pide a la ciudad, qué le da y hasta dónde llega.
 * Se calcula al armar el juego, corriendo el propio lugar sin dibujarlo (world/places/summarize.ts), y es lo único de cada
 * lugar que se baja para entrar.
 */
export interface PlaceSummary extends PlaceGifts {
  place: Place;
  /** Su archivo entero, si se arma al abrir (`PlaceType.landmark`). */
  file?: unknown;
  /** Hasta dónde llegan los pedazos en que se parte (m desde su origen). */
  radius: number;
  /** Su macizo más alto (m). */
  height: number;
  /** Hasta dónde llega todo lo que se pisa y con lo que se choca (m desde su origen). */
  extent: number;
  signs: SignFace[];
  lights: PlaceLight[];
  clear: number[][][];
  bridges?: OwnBridges;
}
