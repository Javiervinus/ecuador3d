import type { GameConfig } from '../core/types';
import type { AC_AT, IronStyle, OPENING, SKIRT } from './relief';

/** Lo que trae la carpeta de cada barrio (config/districts/<barrio>/). Lo junta world/districtFiles.ts. */

/**
 * Cómo se construye en cada barrio: partes de los edificios (0 a 1) y medidas en metros, contadas en
 * fotos de la calle (config/districts/<barrio>/style.json → style). Un rango es [bajo, alto]; una lista con pesos, qué tan
 * seguido sale cada opción.
 */
export type Range = [number, number];
export type Weighted<T extends string = string> = Partial<Record<T, number>>;
export interface WeightedColor {
  color: string;
  weight: number;
  /** Familia con que se contó en las fotos ("crema o beige"). */
  family?: string;
}

/** Un vano medido en una foto: de dónde a dónde va, desde la punta izquierda del muro visto de frente y desde el piso de su planta (m). */
export interface FaceOpening {
  kind: keyof typeof OPENING;
  u: Range;
  v: Range;
  guard?: boolean;
  ac?: keyof typeof AC_AT;
  /** Balcón que sale (m) o que se hunde (negativo), si lleva baranda en vez de pretil, y su ancho si no es el de la crujía. */
  balcony?: number;
  rail?: boolean;
  span?: number;
}

/** Algo pegado a la fachada: una caja que sale de `d[0]` a `d[1]` m, un paño pintado que deja libres los vanos, una reja plana o una mancha de borde irregular. Las alturas, desde la vereda. */
export interface FacePiece {
  kind?: 'box' | 'paint' | 'iron' | 'patch' | 'drip';
  u: Range;
  v: Range;
  d?: Range;
  color: string;
  iron?: IronStyle;
}

/** Un muro de una casa que se reconoce, vano por vano. Los que no se midieron quedan como los de un patio. */
export interface Face {
  /** Hacia dónde mira (grados, 0 = este, 90 = sur). */
  turn: number;
  /** Crujías iguales en que se parte el muro: cada vano cabe entero en una. Si falta, se buscan las que corren menos los vanos. */
  bays?: number;
  /** Los vanos de cada planta, de abajo hacia arriba. */
  rows: FaceOpening[][];
  /** Alto del zócalo (puede ser toda la planta baja), del antepecho del techo y cuánto vuela el piso de arriba (m). */
  skirt?: number;
  parapet?: number;
  jut?: number;
  pieces?: FacePiece[];
}

export interface DistrictStyle {
  /** Cómo se llama en las tablas de `npm run check:districts`. */
  name: string;
  /** Alto de un piso. */
  storey: Range;
  /** Parte de las huellas anchas y bajas que son varias casas pegadas (los datos las traen como una sola). */
  rows: number;
  /** Colores de los muros, de los remates (y qué parte los lleva) y del zócalo pintado. */
  walls: WeightedColor[];
  trims: WeightedColor[];
  trimmed: number;
  plinth: number;
  plinths: WeightedColor[];
  /** Parte de los zócalos que va del color de los remates, si no es la general (`buildings.relief.plinthMatch`). */
  plinthMatch?: number;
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
  /** Rejas: qué parte de los edificios las lleva, en qué pisos y en qué parte de las ventanas de esos pisos. */
  guards: { probability: number; where: Weighted<'ground' | 'all' | 'upper'>; share: Range };
  /** Casas con marco de otro color en las ventanas y pilastras entre crujías. */
  frame?: number;
  pilaster?: number;
  /** Pintura de este barrio, si no es la general (ver CityRules.paint). */
  paint?: CityRules['paint'];
  /** Alerito sobre cada ventana, losa corrida, aires por ventana y toldos. */
  eyebrow: number;
  ledge: number;
  ac: number;
  awning: number;
  /** Portal con columnas y vuelo sin columnas, para los edificios de al menos `minHeight` m. */
  arcade: { probability: number; minHeight: number; height: Range; bay: Range };
  overhang: number;
  /** Azoteas: parte con un techo de zinc sobre postes, y parte a medio construir (columnas en espera). */
  terrace: number;
  unfinished: number;
  /**
   * Barrio de ladera: las casas entran a la altura de su calle, y de las que están cuesta arriba (`from`: cuánto sube
   * su terreno, m) una parte queda sobre un muro de contención con gradas. `extra`: lo que el muro sube sobre el terreno
   * de atrás; `height`: entre qué alturas queda; `stone`: parte de piedra a la vista (el resto, hormigón).
   */
  raised?: { share: number; from: number; extra: Range; height: Range; stone: number };
  /** Pisos a medio hacer: parte de las casas de dos pisos con el de arriba sin terminar y parte de las de uno con otro encima, y peso de cada estado. */
  half?: { upper: number; added: number; walls: number; frame: number; columns: number };
  /** Parte de las calles comerciales con locales sin nombre en toda la planta baja (los negocios con nombre siempre están). */
  shops?: number;
  /** `false`: sin los negocios con letrero que traen los datos (la casa se vio, y ahí no hay ninguno). */
  named?: boolean;
  /** Fuera de una calle comercial de los datos: parte de las casas al ras de la vereda con locales sin nombre abajo. */
  stores?: number;
  /** Metros de la planta baja con locales de lado a lado, si no son los generales (`ground.shop`): en una casa baja, más quitan el piso de arriba. */
  shopHeight?: number;
  /** Planta baja sin negocios en los datos: parte con garaje. */
  garage: number;
  /** Planta baja sin negocios en los datos: parte cerrada con cortinas metálicas, una por crujía y sin letrero. */
  shutters?: number;
  /** Frente del lote: muro, reja, muro con reja o abierto (jardín o parqueo) si la casa está retirada; el resto, al ras. */
  front: { wall: number; fence: number; both: number; open: number; height: Range; setback: Range; /** Portones: parte con entrada de carro y parte de plancha maciza, si no son los generales. */ gate?: { cars: number; solid: number }; /** De qué es el muro, si no va siempre enlucido y pintado. */ finish?: Weighted<'plaster' | 'block' | 'cement'> };
  /**
   * Porche enrejado de una casa que llega a la vereda: muro bajo (`low`, m) con reja hasta el dintel y, detrás, el cuarto
   * abierto (`depth`, m). `share`: parte de las crujías que lo llevan, fuera de la puerta y el garaje; las demás, ventana.
   * El muro bajo es el zócalo de la casa (`plinth`, `dressing.skirt`). Una casa retirada no lo usa: para ella está `front.both`.
   */
  porch?: { probability: number; share: Range; low: Range; depth: Range; bay: Range };
  /** Color de las rejas de ventanas, puertas, porches y cercas, si no es el de toda la ciudad. */
  metals?: WeightedColor[];
  /** Lo que viste los muros de una casa: dibujo de sus rejas y cercas, material del zócalo, y parte de las casas que lleva cada cosa. */
  dressing: {
    iron: Weighted<IronStyle>;
    fence: Weighted<IronStyle>;
    skirt: Weighted<keyof typeof SKIRT>;
    arch: number;
    meters: number;
    pipe: number;
    spouts: number;
    celosia: number;
    vent: number;
    number: number;
    patch: number;
    wire: number;
    lamp: number;
    /** Farol de hierro colgado del muro, que alumbra la calle. */
    lantern?: number;
  };
  /** Solo en una casa de fronts.json: sus muros medidos, primero el de la puerta, en vez de lo que toca al azar. */
  faces?: Face[];
  /** Peso de cada estilo de edificio de varios pisos (config/buildings.json → relief.styles). */
  blocks: Weighted;
}

/** Zona de una entrada: por su nombre y, si hay varias que se llaman igual, su tipo o un punto [x, z] (la más chica que lo contiene). */
export type ZoneRef = string | { name: string; kind?: string; at?: [number, number] };

/** Una entrada de `areas`: qué zonas usan qué estilo y si se midió ahí o se supuso. El estilo es el de su carpeta. */
export interface DistrictArea {
  name: string;
  style: string;
  basis: 'measured' | 'assumed';
  why?: string;
  /** Zona de fondo: también cubre ríos y campo, y no toma edificios de las demás al mezclar los límites. */
  background?: boolean;
  /** Zona medida de pocas cuadras: sus edificios no toman el estilo de la vecina al mezclar los límites (los de afuera sí pueden tomar el suyo). */
  firm?: boolean;
  zones?: ZoneRef[];
  /** Límites hechos a mano donde OSM no tiene, en el marco de zones.json, con su fuente. */
  polygons?: { ring: number[]; source: string }[];
}

/** Lo que vale para toda la ciudad (config/districts.json). */
export interface CityRules {
  /** Estilo donde no llega ninguna zona, si no hay una cerca. */
  fallback: string;
  /** Cuánto puede correrse (m) el punto con que un edificio busca su barrio: así el límite no es una raya. */
  blend: number;
  /** Hasta dónde (m) se busca la zona más cercana cuando ninguna contiene el punto. */
  reach: number;
  /** Variación de cada edificio sobre su color y cuánto lo lleva hacia `dust` el desgaste completo. */
  wall: { lightness: number; warmth: number; fade: number; dust: string };
  /**
   * Pintura asoleada: parte de la viveza que queda en muros, remates y zócalos, y cuánto se aclaran hacia `veil`.
   * El color medido en una foto ya trae sombra y contraste; puesto tal cual sale más oscuro y más vivo que en la calle.
   */
  paint: { walls: number; trims: number; lift: number; veil: string };
}

/** Los estilos y las zonas de todos los barrios, juntos. */
export interface DistrictsConfig extends CityRules {
  styles: Record<string, DistrictStyle>;
  areas: DistrictArea[];
}

/** Calles con sus carriles de estacionamiento en adoquín hexagonal: de qué clase a qué clase, si la calzada es de asfalto aunque el dato diga otra cosa y si va sin líneas de carril. */
export interface Pavers {
  priority: number[];
  asphalt?: boolean;
  plain?: boolean;
}

/** El estado de las calles de un barrio. `slabs`: aunque el dato diga asfalto, la calzada es de losas de hormigón con sus juntas. */
export interface StreetLook {
  wear: number;
  walkTiles: number;
  zebra: number;
  grid: number;
  stone?: boolean;
  paved?: boolean;
  slabs?: boolean;
  pavers?: Pavers;
}

/** Qué parte de los sitios de una vereda lleva cada cosa. */
export type ClutterShares = Record<'tree' | 'bags' | 'bin' | 'pot', number>;

/** Los cables de un barrio. `secondary`: los de baja tensión, si no son los de siempre. */
export type WireShares = GameConfig['overheadWires']['districts']['default'] & { secondary?: number };

/** style.json: lo único que un barrio necesita. Sin una de las tablas del medio, vale la de toda la ciudad. */
export interface StyleFile {
  areas: Omit<DistrictArea, 'style'>[];
  streets?: StreetLook;
  clutter?: ClutterShares;
  wires?: WireShares;
  /** Parte de las esquinas con un puesto, y de los postes con carteles. */
  vendors?: number;
  posters?: number;
  style: DistrictStyle;
}

/** fronts.json: las casas que se reconocen, el estilo que siguen y qué cambia cada una. */
export interface FrontsFile {
  style: string;
  /** Lo que cambia de toda casa con `faces`. */
  measured?: object;
  houses: { ring: number[]; set: object }[];
}

/** El borde de un parterre: los tramos de bordillo pintado y las franjas de grava, con sus medias lunas blancas. */
export interface VergeFile {
  beds?: { ring: number[]; white: { centre: number; period: number; depth: number } }[];
  paint?: { ring: number[] }[];
}
