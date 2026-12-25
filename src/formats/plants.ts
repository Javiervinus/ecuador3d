import type { SheetConfig } from '../world/grounds/plants/sheet';

/**
 * Las plantas de las zonas con suelo propio (config/plants.json): cada especie es una lista de partes
 * (copa con su madera, palma, mata, hojas largas, tallos, maceta) que arma `build.ts` dos veces, de cerca y
 * de lejos, con los mismos datos por vértice. Todas comparten la textura y el material.
 */

type Range = [number, number];
/** Color de lo oscuro, de lo claro y cuántas piezas lo llevan. */
export type Palette = [string, string, number?][];

interface Part<K extends string> {
  kind: K;
  /** Lo que cambia en la versión lejana; `null`: de lejos no está. */
  far?: object | null;
}

interface Leaves {
  cells: string[];
  cards: number;
  size: Range;
  place: Range;
  /** Cuánto miran hacia afuera de la copa, hacia arriba y al azar. */
  outward: number;
  up: number;
  tumble: number;
  /** Normal: parte de la copa entera frente a la de su masa. */
  whole: number;
  palette: Palette;
}

export interface TreePart extends Part<'tree'> {
  /** Alto del suelo al arranque de la copa y radio de la copa (m), que son su tamaño de fábrica. */
  stem: number;
  radius: number;
  crown: {
    layout: 'umbrella' | 'dome' | 'tiers' | 'column';
    clusters: number;
    size: Range;
    /** Alto de cada masa de hojas respecto a su ancho. */
    flat: number;
    height: number;
    tiers?: [number, number, number][];
    jitter: number;
    density: number;
  };
  wood: {
    radius: number;
    flare: number;
    flutes: number;
    fork: number;
    limbs: number;
    lean: number;
    trunks: number;
    sides: number;
    twigs: number;
    palette: Palette;
    /** El tronco sigue derecho hasta la punta y cada masa de hojas cuelga de él a su altura: una araucaria. */
    whorls?: boolean;
    /** Raíces que bajan de las ramas al suelo. */
    roots?: number;
  };
  leaves: Leaves;
  flowers?: Leaves;
}

export interface PalmPart extends Part<'palm'> {
  stem: number;
  radius: number;
  trunk: { profile: [number, number][]; sides: number; bend: number; ring: number; palette: Palette };
  shaft?: { radius: Range; length: number; palette: Palette };
  fronds: {
    cell: string;
    count: number;
    length: Range;
    /** Ángulo con la vertical de las de adentro y de las de afuera, y cuánto se doblan (grados). */
    rise: Range;
    droop: Range;
    segments: number;
    /** Ancho de lado a lado y planos de folíolos (grados sobre el raquis). */
    width: number;
    planes: number[];
    curl: number;
    roll: number;
    palette: Palette;
    /** Las dos más viejas, secas. */
    old?: Palette;
    /** De abanico: tamaño de la hoja al final del pecíolo. */
    fan?: { size: Range; cup: number; droop: number; tilt: number };
  };
  skirt?: { count: number; from: number; size: Range; palette: Palette };
  fruit?: { cell: string; count: number; size: number; drop: number; palette: Palette };
}

export interface MoundPart extends Part<'mound'> {
  cells: string[];
  cards: number;
  size: Range;
  center: [number, number, number];
  radius: [number, number, number];
  /** 2 = elipsoide; más alto, más caja (seto recortado). */
  box: number;
  up: number;
  tumble: number;
  palette: Palette;
  core?: Palette | null;
  /** Solo la mitad de arriba y con el dibujo parado (hierba) o acostado. */
  stand?: boolean;
  /** Tramo de seto: parejo a lo largo de x, sin puntas. */
  row?: boolean;
}

export interface BladesPart extends Part<'blades'> {
  cell: string;
  stems: number;
  spread: number;
  height: Range;
  lean: number;
  thick: number;
  leaves: number;
  /** En dos filas enfrentadas (palma viajera). */
  ranks?: number;
  along: Range;
  length: Range;
  width: Range;
  rise: Range;
  droop: Range;
  segments: number;
  fold: number;
  palette: Palette;
  stalk: Palette;
}

export interface StalksPart extends Part<'stalks'> {
  cell: string;
  count: number;
  spread: number;
  height: Range;
  lean: number;
  thick: number;
  size: Range;
  cards: number;
  palette: Palette;
  stalk: Palette;
  /** Cabeza parada sobre el tallo (una espiga) o abierta alrededor. */
  stand?: boolean;
}

export interface PotPart extends Part<'pot'> {
  profile: [number, number][];
  sides: number;
  soil: string;
  palette: Palette;
}

export type PlantPart = TreePart | PalmPart | MoundPart | BladesPart | StalksPart | PotPart;

export interface Species {
  name: string;
  /** Parte del radio de cerca en que se ve detallada, y del radio lejano en que desaparece. */
  near: number;
  range: number;
  variants?: number;
  /** Radio del tronco que no se atraviesa (m, a tamaño de fábrica) y su alto. */
  solid?: [number, number];
  /** Cuánto se corren sus masas de hojas y cuánto cambian de tono entre plantas. */
  shift?: number;
  tone?: number;
  /** `false`: de cerca no hace sombra (lo pegado al suelo). */
  shadow?: boolean;
  /** Cuánto se hunde el pie en la tierra (m). */
  sink?: number;
  parts: PlantPart[];
}

export interface PlantsConfig {
  sheet: SheetConfig & { anisotropy: number };
  species: Record<string, Species>;
  view: {
    /** Radio detallado, cada cuánto se rehace la lista, parte del radio en que se cambia una por otra. */
    near: number;
    refresh: number;
    blend: number;
    range: number;
    cell: number;
    /** Cuánto antes de verse se arma un cuadro lejano (m); se suelta al doble. */
    ahead: number;
    /** Tarjetas de hojas respecto a las de fábrica. */
    detail: number;
    farDetail: number;
    /** Más bajas que esto no dan sombra de lejos (m). */
    tall: number;
  };
  wind: { sway: number; speed: number };
  tufts: { species: string; surface: string[]; radius: number; perMeter: number; refresh: number; scale: Range }[];
  look: {
    roughness: number;
    woodRoughness: number;
    innerShade: number;
    innerSky: number;
    /** Luz del cielo de más en la hierba de los pies, para que a la sombra sea como el césped. */
    tuftSky: number;
    shine: number;
    clusterTone: number;
    leafTilt: number;
    edgeOn: Range;
    close: Range;
    grain: [number, number, number];
    grainDepth: number;
    /** Anillos del tronco de las palmas por metro y cuánto se notan. */
    rings: Range;
    /**
     * El bosquecito del Parque Seminario: su centro y su radio (m, desde dónde se funde y hasta dónde llega); los
     * claros por donde pasa el sol entre las copas, con su tamaño (m) y cuánto se abre cada uno (parte de su
     * casilla); y la luz que rebota bajo las copas (parte de la del sol).
     */
    grove: { at: [number, number]; radius: Range; size: number; open: Range; bounce: number };
    transmission: { sun: number; sky: number; back: number; glow: number; glowPower: number; tint: string };
  };
  profiles: Record<string, object>;
}

/** Una planta: x, z, giro (grados), ancho (dm), alto (dm, 0 = el que le toca por su ancho) y, en una jardinera alta, a cuánto del suelo (cm). */
export type PlantRow = [number, number, number, number, number, number?];
export interface PlantingFile {
  plants: Record<string, PlantRow[]>;
}

/** Datos por vértice, los mismos de cerca y de lejos (ver `Kit` en build.ts). */
export interface PlantArrays {
  /** De dónde nace y a dónde se encoge cada pieza. */
  position: Float32Array<ArrayBuffer>;
  /** Hasta el vértice, en partes de `REACH`, y cuánto sube con el alto del tallo. */
  offset: Int16Array<ArrayBuffer>;
  /** Cuatro grupos de cuatro: normal y luz; turno, vaivén, masa y clase; color oscuro y parte cercana; claro y alcance. */
  bytes: Uint8Array<ArrayBuffer>;
  uv: Uint16Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;
}

/** Lo más que se aleja un vértice del centro de su pieza (m). */
export const REACH = 8;
/** Clases de pieza (en 255): madera con su veta, algo liso y hoja. */
export const WOOD = 0;
export const SMOOTH = 128;
export const LEAF = 255;

/** Números por planta en la malla de cerca: x, y, z, giro, escala, metros de más del tallo, semilla, tono y corrimiento de las masas. */
export const PLANT = 9;

export interface PlantJob {
  config: PlantsConfig;
  /** Por especie: x, z, y, giro (rad), ancho y alto (m), uno tras otro. */
  plants: Record<string, Float32Array<ArrayBuffer>>;
}

export interface PlantSpeciesMade {
  id: string;
  /** Una malla detallada por variante, con sus plantas (`PLANT` números cada una). */
  variants: { near: PlantArrays; plants: Float32Array<ArrayBuffer> }[];
  /** Radio y alto a tamaño de fábrica. */
  radius: number;
  top: number;
}

export interface PlantCell {
  tall: boolean;
  /** Centro y radio de lo que ocupa. */
  sphere: [number, number, number, number];
  /** Hasta qué distancia (m) se dibuja cada tramo de los índices, del que se ve de más lejos al de más cerca. */
  steps: [number, number][];
}

/** Al worker, ya con todo hecho: arma el cuadro `bake` (su lugar en `PlantsMade.cells`). */
export interface CellRequest {
  bake: number;
}
export interface CellMade {
  cell: number;
  mesh: FarArrays;
}

/** Lo de un cuadro lejano, en la mitad de lugar: la posición, en partes de `span` desde el centro del cuadro, y la raíz del corrimiento en 8 bits. */
export interface FarArrays extends Pick<PlantArrays, 'bytes' | 'uv' | 'index'> {
  position: Int16Array<ArrayBuffer>;
  offset: Int8Array<ArrayBuffer>;
  span: number;
}

export interface PlantsMade {
  sheet: import('../world/grounds/plants/sheet').SheetLevel[];
  species: PlantSpeciesMade[];
  cells: PlantCell[];
}
