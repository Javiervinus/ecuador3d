import type { Rgb } from '../rings';

/**
 * Cómo se construye en cada barrio: partes de los edificios (0 a 1) y medidas en metros, contadas en
 * fotos de la calle (config/districts.json). Un rango es [bajo, alto]; una lista con pesos, qué tan
 * seguido sale cada opción.
 */
export type Range = [number, number];
export type Weighted<T extends string = string> = Partial<Record<T, number>>;
export interface WeightedColor {
  color: string;
  weight: number;
}

export interface DistrictStyle {
  /** Alto de un piso. */
  storey: Range;
  /** Colores de los muros, de los remates (y qué parte los lleva) y del zócalo pintado. */
  walls: WeightedColor[];
  trims: WeightedColor[];
  trimmed: number;
  plinth: number;
  plinths: WeightedColor[];
  /** Qué tan gastada está la pintura: 0 = recién pintada, 1 = muy gastada. */
  wear: Range;
  /** Acabado de la fachada y de los costados a la vista (claves de FINISH). */
  finish: Weighted;
  side: Weighted;
  /** Remate de una casa: antepecho, losa con alero, zinc a la vista o teja. */
  roof: Weighted<'parapet' | 'eave' | 'zinc' | 'tile'>;
  balcony: { none: number; out: number; sunk: number; share: Range; rail: Weighted<'solid' | 'bars' | 'balusters' | 'glass'> };
  window: {
    width: Range;
    height: Range;
    /** Parte del ancho de la fachada que son ventanas. */
    share: Range;
    kind: Weighted<'sliding' | 'fixed' | 'louvre' | 'wood'>;
  };
  /** Rejas: qué parte las lleva y en qué pisos. */
  guards: { probability: number; where: Weighted<'ground' | 'all' | 'upper'> };
  /** Alerito sobre cada ventana, losa corrida, aires por ventana y toldos. */
  eyebrow: number;
  ledge: number;
  ac: number;
  awning: number;
  /** Portal con columnas y vuelo sin columnas, para los edificios de al menos `minHeight` m. */
  arcade: { probability: number; minHeight: number; height: Range; bay: Range };
  overhang: number;
  /** Planta baja sin negocios en los datos: parte con garaje. */
  garage: number;
  /** Frente del lote: muro, reja o muro con reja, cuando la casa está retirada. */
  front: { wall: number; fence: number; both: number; height: Range; setback: Range };
  /** Peso de cada estilo de edificio de varios pisos (config/game.json → buildings.relief.styles). */
  blocks: Weighted;
}

/** Un barrio en el marco local, con el estilo que le toca. */
export interface District {
  style: string;
  rings: number[][];
  bbox: [number, number, number, number];
}

/** Lo que recibe el worker. */
export interface DistrictSetup {
  styles: Record<string, DistrictStyle>;
  /** De la zona más chica a la más grande. */
  areas: District[];
  /** Estilo donde no llega ninguna zona, si no hay una cerca. */
  fallback: string;
  /** Cuánto puede correrse (m) el punto con que un edificio busca su barrio: así el límite no es una raya. */
  blend: number;
}

export interface DistrictPick {
  id: string;
  style: DistrictStyle;
  /** Color de los muros de este edificio, en bytes de luz lineal. */
  wall: Rgb;
}

/** Busca el barrio de cada edificio. La misma cuenta sirve para el tramo de cerca y el horizonte. */
export type FindDistrict = (x: number, z: number, seed: number) => DistrictPick;
