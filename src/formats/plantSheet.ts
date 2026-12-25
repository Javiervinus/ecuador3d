/** La hoja de dibujos de las plantas (config/plants.json → sheet): qué lleva cada cuadro y cómo se pinta (world/grounds/plants/sheet.ts). */

type Range = [number, number];
/** La forma de una hoja (sus curvas están en world/grounds/plants/sheet.ts). */
export type Outline = 'leaf' | 'round' | 'spoon' | 'lance' | 'strap' | 'stem';

/** Una hoja: medidas en partes del alto de su dibujo. */
export interface LeafLook {
  length: Range;
  /** Medio ancho, en largos de la hoja. */
  width: Range;
  outline: Outline;
  /** Cuánto cambia el tono de una hoja a otra. */
  spread: number;
  tilt: number;
  vein?: number;
  /** Nervios laterales: cuántos y cuánto se notan. */
  ribs?: [number, number];
  /** Comba a lo largo. */
  bend?: number;
}

export interface Twigs extends LeafLook {
  paint: 'spray';
  twigs: number;
  reach: Range;
  step: number;
  curl: number;
  forks: number;
  angle: Range;
  missing: number;
  /** Hoja compuesta: folíolos por lado sobre un raquis de `rachis` de largo. */
  compound?: { pairs: number; rachis: Range };
}
export interface Rosettes extends LeafLook {
  paint: 'rosettes';
  count: number;
  leaves: number;
  place: number;
}
export interface Clump extends LeafLook {
  paint: 'clump';
  leaves: number;
  reach: number;
  lobes: { count: number; depth: number }[];
}
export interface Frond extends LeafLook {
  paint: 'frond';
  leaflets: number;
  /** Ángulo del folíolo con el raquis, en la base y en la punta (rad). */
  angle: Range;
  /** Parte del largo sin folíolos (el pecíolo). */
  bare: number;
  ragged: number;
}
export interface Fan extends LeafLook {
  paint: 'fan';
  rays: number;
  open: number;
  /** Hasta dónde van unidos los segmentos. */
  joined: number;
}
export interface Blade extends LeafLook {
  paint: 'blade';
  edge?: number;
  bars?: [number, number];
}
export interface Tuft extends LeafLook {
  paint: 'tuft';
  leaves: number;
  open: number;
}
export interface Mat extends LeafLook {
  paint: 'mat';
  leaves: number;
  flowers: number;
  flower: Range;
}
export interface Blossom {
  paint: 'blossom';
  flowers: number;
  petals: number;
  size: Range;
  reach: number;
  spread: number;
}
export interface Umbel {
  paint: 'umbel';
  rays: number;
  spread: number;
}
export interface Spike extends LeafLook {
  paint: 'spike';
  bracts: number;
}

export interface SheetCell {
  /** Lugar en octavos de la hoja: x, y, ancho, alto. */
  at: [number, number, number, number];
  look: Twigs | Rosettes | Clump | Frond | Fan | Blade | Tuft | Mat | Blossom | Umbel | Spike;
}

export interface SheetConfig {
  size: number;
  cut: number;
  seed: number;
  cells: Record<string, SheetCell>;
}

export interface SheetLevel {
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}
