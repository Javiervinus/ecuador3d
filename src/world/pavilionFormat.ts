import type { Finish } from '../render/monumentMaterial';
import type { SignFace } from '../render/signAtlas';
import type { Glow } from './monumentParts';
import type { PlaceLight } from './placeKit';

/**
 * El archivo de un grupo de pabellones y edificios públicos bajos (tipo `pavilion`,
 * config/sites/<archivo>.json). Los sitios de cada edificio van en metros del mundo (x este, z sur), los
 * mismos del plano de niveles; dentro de un edificio, en su propio marco: x al rumbo `turn` (grados en
 * planta, 0 = este, 90 = sur), z a su derecha y las alturas desde su base.
 */
export interface PavilionFile {
  name: string;
  /** De dónde salió cada forma y color (foto, plano), con su fecha. */
  sources: string[];
  /** El punto del mundo donde está el lugar (el de su lat/lon en monuments.list, con rumbo 90). */
  origin: Point;
  /**
   * Contornos (metros del mundo) donde los edificios de los datos se van: basta con que caiga dentro el
   * centro del que se reemplaza. Sin él, los quita el suelo propio de la zona (config/grounds/zones → clear).
   */
  clear?: Point[][];
  /** Un punto (metros del mundo) sobre el eje de cada puente peatonal de los datos que este lugar dibuja mejor: el de los datos no se arma. */
  replaces?: Point[];
  /** El pie (x, z) de cada poste de luz de los puentes que este lugar dibuja a su modo, y si lo corre, su sitio nuevo: la luz sigue siendo la de los datos. */
  posts?: number[][];
  /** Contornos (metros del mundo) donde los puentes peatonales de los datos van sin borde: ahí empieza un piso de este lugar. */
  opens?: Point[][];
  /** Hasta dónde se ve lo chico (m, desde el centro de cada grupo de edificios). */
  near: number;
  /** Grosor de la física de barandas y hojas (m): más que lo que se avanza corriendo en un cuadro. */
  wall: number;
  finishes: Record<string, Finish>;
  looks: Record<string, Look>;
  openings?: Record<string, OpeningStyle>;
  /** Piezas con nombre que se repiten (`use`). */
  modules?: Record<string, Part[]>;
  /** Trazos de hierro forjado con nombre (`wire`). */
  motifs?: Record<string, Curve[]>;
  buildings: Building[];
  /** Luces para el alumbrado: el pie en metros del mundo. */
  lights?: PlaceLight[];
}

export type Point = [number, number];
export type Vec3 = [number, number, number];

/** Un material con nombre: color, dibujo del material de los monumentos, luz propia y acabado. */
export interface Look {
  color: string;
  pattern?: string;
  /** Por cuánto se achica el dibujo: 2 = la mitad de grande (en `blocks` al revés: cuánto mide cada pieza respecto de la de la config). */
  scale?: [number, number];
  tone?: number;
  glow?: Glow;
  /** Oclusión pareja de la pieza (1 = a la intemperie). */
  ao?: number;
  /** Una clave de `finishes` (vidrio, metal); sin él, el material mate de los monumentos. */
  finish?: string;
}

export interface Building {
  id: string;
  /** El id del plano de niveles (malecon.json → buildings) que reemplaza. */
  plan?: string;
  /** Lo que ninguna foto reciente confirma, en una línea. */
  candidate?: string;
  at: Point;
  turn: number;
  /** Altura de su base en el mundo (m), o la del suelo propio en su sitio. */
  base: number | 'ground';
  /** Se refleja en su eje z (dos edificios gemelos enfrentados). */
  mirror?: boolean;
  /** Retoques de los materiales solo en este edificio: nombre → otro nombre. */
  swap?: Record<string, string>;
  /** Cuánto lo alumban los reflectores respecto del lugar. */
  flood?: number;
  parts: Part[];
  solids?: Solid[];
}

/** Física suelta, en el marco del edificio: caja [x, z, medio largo, medio fondo, giro] o círculo [x, z, radio]. */
export interface Solid {
  box?: number[];
  circle?: number[];
  y: [number, number];
  floor?: boolean;
}

/**
 * Un contorno en planta: puntos, y arcos [cx, cz, radio, desde, hasta, tramos] en grados (0 = +x, 90 = +z).
 * Un texto al final nombra los lados que salen de ahí, para sus fachadas.
 */
export type RingItem = [number, number, string?] | { arc: number[]; on?: string } | { rect: number[]; on?: [string, string, string, string] };
export type Ring = RingItem[];

/** Un trazo en un plano (u, y): puntos, arcos [cu, cy, r, desde, hasta] y espirales [cu, cy, r0, r1, desde, hasta]. */
export type CurveItem = Point | { arc: number[] } | { spiral: number[] };
export type Curve = CurveItem[];

export interface OpeningStyle {
  /** Cuánto se hunde el vidrio (o la puerta) en el muro. */
  depth: number;
  fill: string;
  /** Lados del hueco; sin él, los del muro. */
  reveal?: string;
  /** Marco: [ancho, saliente] y parteluces [columnas, filas]. */
  frame?: { look: string; size: [number, number]; bars: [number, number] };
  /** Recuadro que sobresale del muro alrededor: [ancho, saliente]. */
  surround?: { look: string; size: [number, number]; sides?: string };
  /** Alféizar y dintel: [alto, saliente, vuelo a los lados]. */
  sill?: { look: string; size: Vec3 };
  lintel?: { look: string; size: Vec3 };
  /** Lamas horizontales inclinadas: cada cuánto. */
  louvers?: { look: string; every: number };
}

export interface OpeningRow {
  style: string;
  /** Alto del pie sobre la base del muro, y el alto del hueco. */
  y: number;
  h: number;
  /** Ancho de cada hueco (m); sin él, todo lo que deja `gap` entre ellos. */
  w?: number;
  gap?: number;
  count?: number;
  /** Lo que queda libre en las dos puntas (m). */
  margin?: number | [number, number];
  /** Centros a mano (m desde la izquierda, visto de afuera). */
  at?: number[];
}

interface Placed {
  /** Solo de cerca. */
  near?: boolean;
  /** Se puede atravesar (si no, lo macizo ataja). */
  open?: boolean;
  repeat?: Repeat;
}
export interface Repeat {
  count: number;
  step?: Vec3;
  /** Alrededor de un punto, tantos grados cada vez. */
  around?: Point;
  turn?: number;
}

/** Muros por el contorno, con sus fachadas y su tapa. */
export interface Mass extends Placed {
  is: 'mass';
  ring: Ring;
  y: [number, number];
  wall: string;
  top?: string;
  /** Lo que se ve de abajo cuando va en alto. */
  bottom?: string;
  /** Pretil: la tapa va más abajo que el muro, con su grosor. */
  parapet?: { drop: number; thickness: number };
  /** Cuánto se cierra el muro hacia arriba (m en todo su alto). */
  batter?: number;
  facades?: { on?: string; rows: OpeningRow[] }[];
  /** Piezas corridas pegadas al muro: [alto del pie, alto, saliente]. */
  bands?: { on?: string; look: string; size: Vec3 }[];
}

/** Losa horizontal o inclinada (`slope`: cuánto sube por metro en x y en z). */
export interface Slab extends Placed {
  is: 'slab';
  ring: Ring;
  y: [number, number];
  top: string;
  side?: string;
  bottom?: string;
  slope?: Point;
  hole?: number[];
  floor?: boolean;
}

export interface Box extends Placed {
  is: 'box';
  /** Centro en planta y altura del pie. */
  at: Vec3;
  size: Vec3;
  look: string;
  turn?: number;
  /** Inclinación (grados) hacia x y hacia z. */
  tilt?: Point;
  floor?: boolean;
}

/** Tubo (sides > 4), cuadrado o platina (`flat`: [ancho, alto]) por una línea de puntos. */
export interface Bar extends Placed {
  is: 'bar';
  path: Vec3[];
  r?: number;
  flat?: [number, number];
  sides?: number;
  look: string;
  solid?: boolean;
}

/** Hierro en un plano vertical en `at`, a lo largo de `turn`: trazos sueltos o motivos con nombre. */
export interface Wire extends Placed {
  is: 'wire';
  at: Vec3;
  turn?: number;
  /** Acostado (grados desde la vertical). */
  lean?: number;
  scale?: number;
  /** También su reflejo en u. */
  mirror?: boolean;
  lines?: Curve[];
  motif?: string;
  r: number;
  sides?: number;
  look: string;
}

export interface Rail extends Placed {
  is: 'rail';
  path: Vec3[];
  height: number;
  /** Postes: cada cuánto, [ancho a lo largo, fondo] y si son dos platinas con luz entre ellas. */
  post: { every: number; size: Point; pair?: number; look: string };
  /** Tubos corridos: alturas y radio. */
  lines: { at: number[]; r: number; look: string };
  cap?: { r: number; look: string };
  /** Cuánto se inclina hacia afuera (a la derecha del recorrido) arriba. */
  lean?: number;
}

export interface Stairs extends Placed {
  is: 'stairs';
  from: Vec3;
  to: Vec3;
  width: number;
  steps: number;
  tread: { look: string; thickness: number; nosing: number };
  /** Zancas a los lados: [grosor, alto]. */
  stringer?: { look: string; size: Point };
  /** Escalera maciza hasta el suelo. */
  solid?: string;
}

export interface Roof extends Placed {
  is: 'roof';
  /** [x0, z0, x1, z1] a la línea del alero. */
  rect: [number, number, number, number];
  y: number;
  rise: number;
  thickness: number;
  along: 'x' | 'z';
  /** `gable`, `vault` o la distancia del faldón en cada punta (cuatro aguas). */
  kind: 'gable' | 'vault';
  hip?: Point;
  segments?: number;
  top: string;
  side: string;
  bottom: string;
}

/** Chapa vertical con su silueta (u, y) y huecos, de grosor `thickness` hacia adentro (0: una sola cara, para lo calado). */
export interface Plate extends Placed {
  is: 'plate';
  at: Vec3;
  turn?: number;
  outline: Curve;
  holes?: Curve[];
  thickness: number;
  face: string;
  back?: string;
  edge: string;
  solid?: boolean;
}

/** Cuerpo de revolución: perfil [radio, alto], redondo o de `sides` caras planas. */
export interface Turned extends Placed {
  is: 'turned';
  at: Vec3;
  profile: Point[];
  sides: number;
  flat?: boolean;
  turn?: number;
  look: string;
  solid?: boolean;
  /** Solo un pedazo (grados). */
  sweep?: Point;
}

/** Lona o cascarón entre cuatro esquinas (a, b, c, d en ronda), con su flecha en cada dirección. */
export interface Sail extends Placed {
  is: 'sail';
  corners: [Vec3, Vec3, Vec3, Vec3];
  /** Flecha (m hacia arriba) de los lados a-b y de los lados b-c. */
  sag: Point;
  /** Cuánto se meten sus cuatro bordes hacia el centro (parte del ancho): una lona tensada entre sus puntas. */
  bow?: number;
  grid: [number, number];
  look: string;
  under?: string;
  frame?: { look: string; size: Point };
  ribs?: { look: string; r: number; count: [number, number] };
}

/** Letras con volumen: la cara, su borde y el canto. */
export interface Letters extends Placed {
  is: 'letters';
  text: string;
  font: string;
  height: number;
  depth: number;
  at: Vec3;
  turn?: number;
  /** Pegadas a un muro: sin la cara de atrás. */
  flush?: boolean;
  /** Separación entre letras (parte del alto). */
  spacing?: number;
  /** Pegadas por fuera a un cilindro [cx, cz, radio]: `at` es el centro del texto. */
  curve?: Vec3;
  face: string;
  side: string;
  /** Marco alrededor de la cara: ancho y cuánto se hunde la cara. */
  rim?: Point;
  /** La punta de la izquierda está en `at` (si no, el centro). */
  align?: 'left' | 'center';
}

export interface Sign extends Placed, SignFace {
  is: 'sign';
  at: Vec3;
  turn?: number;
  size: Point;
}

/** Maceta alargada con hojas de espada (lengua de suegra). */
export interface Blades extends Placed {
  is: 'blades';
  at: Vec3;
  turn?: number;
  size: Vec3;
  leaves: number;
  leaf: { height: Point; width: number };
  pot: string;
  soil: string;
  looks: string[];
}

/** Figura esculpida (config/sites/figures/<nombre>.json). */
export interface Figure extends Placed {
  is: 'figure';
  file: string;
  at: Vec3;
  turn?: number;
  scale: number;
  look: string;
}

/** Reloj que marca la hora del juego: sus agujas giran en world/monuments.ts. */
export interface Clock extends Placed {
  is: 'clock';
  at: Vec3;
  turn?: number;
  hour: Point;
  minute: Point;
  thickness: number;
  color: string;
}

export interface Use extends Placed {
  is: 'use';
  module: string;
  at: Vec3;
  turn?: number;
  mirror?: boolean;
  swap?: Record<string, string>;
}

export interface Group extends Placed {
  is: 'group';
  at: Vec3;
  turn?: number;
  tilt?: Point;
  mirror?: boolean;
  parts: Part[];
}

export type Part = Mass | Slab | Box | Bar | Wire | Rail | Stairs | Roof | Plate | Turned | Sail | Letters | Sign | Blades | Figure | Clock | Use | Group;
