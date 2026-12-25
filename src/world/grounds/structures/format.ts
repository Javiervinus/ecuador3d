import kit from '../../../../config/grounds/structures/kit.json';
import type { Point } from '../format';

/**
 * Lo que se levanta sobre los suelos propios (world/grounds/): barandas, puentes, cubiertas, faroles y
 * mobiliario. Las formas están en config/grounds/structures/kit.json; dónde va cada una, en el archivo de su
 * zona (las barandas y los ejes de los puentes vienen en config/grounds/zones/).
 */

/** Un punto del mundo: x este, y arriba, z sur (m). */
export type Vec = readonly [number, number, number];

export type LookName = keyof typeof kit.looks;

/** Un tubo o cable a una altura fija a lo largo de la baranda. */
interface RailLine {
  y: number;
  r: number;
  look?: LookName;
}

export interface RailStyle {
  look: LookName;
  height: number;
  /** Postes: cada cuánto, y redondos (`r`) o de platina (`w` a lo largo × `d`). `pair`: dos platinas con luz entre ellas. */
  post: { every: number; r?: number; w?: number; d?: number; pair?: number; top?: number; look?: LookName };
  lines: RailLine[];
  /** Diagonales en V con un parante al medio, entre dos alturas. */
  lattice?: { from: number; to: number; r: number };
  /** Barrotes verticales de sección cuadrada; con `short`, uno de cada dos llega solo hasta ahí. */
  pickets?: { every: number; size: number; from: number; to: number; short?: number };
  /** Paños de barras horizontales con un grupo de verticales al medio (Puerto Santa Ana). */
  panels?: { bar: number; heights: number[]; middle: number; uprights: number };
  /** Un poste ancho de otro color cada tantos. */
  plate?: { every: number; w: number; d: number; height: number; look: LookName };
  /** Bordillo corrido debajo. */
  curb?: { width: number; height: number; look: LookName };
  /** Pedestales de mampostería; con `lamp`, un farol encima. */
  pedestal?: { every: number; size: number; height: number; look: LookName; cap: number; lamp?: LampName; lampEvery?: number };
  /** Balaustres torneados entre los pedestales. */
  balusters?: { every: number; r: number; from: number; to: number; look: LookName; rail: number };
}

export type RailName = keyof typeof kit.rails;
export type LampName = keyof typeof kit.lamps;
export type BridgeLook = keyof typeof kit.bridges;
export type RoofName = keyof typeof kit.roofs;
export type PieceName = keyof typeof kit.pieces;

export interface BridgeStyle {
  deck: LookName;
  /** Espesor del piso y cuánto vuela sobre las vigas. */
  thickness: number;
  overhang: number;
  /** Vigas a lo largo, una a cada lado: ancho, alto y cuánto se meten del borde. */
  beam?: { width: number; height: number; inset: number; look: LookName };
  /** Viguetas atravesadas. */
  joist?: { every: number; width: number; height: number; look: LookName };
  /** Remate a lo largo del borde del piso. */
  edge?: { width: number; height: number; look: LookName };
  /** Lo que lo sostiene. */
  support?:
    | { type: 'v'; every: number; r: number; spread: number; look: LookName; foot: { size: number; look: LookName } }
    | { type: 'piles'; every: number; r: number; inset: number; look: LookName; cap?: { width: number; height: number; look: LookName } }
    | { type: 'skirt'; look: LookName; band?: { every: number; width: number; look: LookName } };
  /** Mástiles cónicos en los dos bordes, con aletas inclinadas entre ellos y tensores. */
  masts?: {
    every: number;
    height: number;
    r0: number;
    r1: number;
    out: number;
    look: LookName;
    vane: { length: number; height: number; look: LookName };
    fin: { height: number; width: number; lean: number; look: LookName };
    stay: { r: number; at: number; look: LookName };
    /** Caja de luz en el mástil, hacia el piso. */
    lamp: { height: number; size: number; look: LookName; power: number };
  };
  /** Dados de piedra en las cuatro puntas. */
  block?: { size: number; height: number; look: LookName };
  /** Murete a cada lado, con la baranda encima. */
  parapet?: { height: number; width: number; look: LookName };
}

/** Una luz para el alumbrado: dónde está, el suelo bajo ella y su potencia. */
export interface Light {
  x: number;
  z: number;
  y: number;
  h: number;
  arm: number;
  power: number;
  led: boolean;
  /** Desde qué alto se reparte su luz, si no es el suyo: el mapa de luz mide desde el relieve, no desde una terraza. */
  spread?: number;
  /** Lo que un reflector alumbra lejos de su torre: solo el suelo, sin punto brillante. */
  aimed?: boolean;
}

export interface LampStyle {
  /** Alto de la luz sobre el suelo, y su potencia (1 = un poste de la calle). */
  light: { height: number; power: number; led: boolean; /** Brazo: cuánto sale del poste. */ reach?: number; /** Desde qué alto reparte su luz (m), si su óptica abre más el charco. */ spread?: number; /** Sin punto brillante: en fila bajo un toldo se juntarían en una sola mancha. */ aimed?: boolean };
  /** Diámetro con que estorba el paso; 0 = cuelga, y se pasa por debajo. */
  solid: number;
}

export interface RoofStyle {
  /** Forma: losa plana, bóveda (curva a lo ancho), a un agua, a dos aguas, abanico o paraguas. */
  shape: 'flat' | 'vault' | 'awning' | 'gable' | 'pergola' | 'round';
  look: LookName;
  /** De qué se ve por debajo, si no es igual que por encima. */
  under?: LookName;
  frame: LookName;
  post?: { r: number; every: number; look: LookName; inset: number };
  /** Un quiosco cerrado bajo el techo: cuánto se mete del alero y sus cortinas metálicas. */
  body?: {
    inset: number;
    look: LookName;
    shutter: LookName;
    from: number;
    to: number;
    /** Una fila de puestos: cada cuántos metros empieza otro, con su cortina adelante y atrás. */
    every?: number;
    /** Lo que cuelga en el lado alto de unos puestos: en cuántos (0…1), columnas, filas y sus colores. */
    goods?: { share: number; grid: [number, number]; looks: LookName[] };
  };
  thickness: number;
  /** Cuánto sube el centro (bóveda) o un lado (a un agua). */
  rise: number;
  rib: { every: number; width: number; height: number };
}

/** Una fila de faroles o de mobiliario a lo largo de una línea. */
export interface Run {
  what: string;
  /** La vía de OSM de donde sale la línea. */
  way?: number;
  line: Point[];
  every: number;
  /** Solo de aquí a allá de la línea (m desde su comienzo). */
  span?: [from: number, to: number];
  /** Corrido hacia la derecha de la línea (m). */
  side?: number;
  /** Una de cada tantas va del otro lado; con 2, alternadas. `every` cuenta los dos lados. */
  alternate?: number;
  /** Las que tropiezan con un árbol, una cancha, un cruce u otro farol: cuánto se corren por la línea (m), o null si no caben. */
  dodge?: Record<string, number | null>;
  /** Giro sobre la dirección de la línea (grados). */
  turn?: number;
  /** En una fila apretada de faroles, uno de cada tantos alumbra el suelo; todos se ven encendidos. */
  lit?: number;
}

export interface StructuresFile {
  /** Cada puente de la zona, por su id: con qué forma y qué se le corrige. */
  bridges: Record<string, { style: BridgeLook; rail: RailName | null; /** Ancho, si la foto dice otro que el plano. */ width?: number; round?: number; sink?: number; flat?: [number, number][] }>;
  /** Miradores de tablón pegados a un puente, a su altura. */
  terraces?: { id: string; bridge: string; style: BridgeLook; rail: RailName; polygon: Point[] }[];
  /** Barandas del plano que van de otro tipo que el que él dice. */
  retype?: Record<string, RailName>;
  /** Barandas que el plano no trae: orillas altas y escaleras. */
  rails: { id: string; type: RailName; line: Point[] }[];
  /** Aberturas en las barandas: punto y ancho (m). */
  openings: { at: Point; width: number; only?: string }[];
  roofs: { id: string; style: RoofName; polygon: Point[]; base: number; height: number; candidate?: boolean }[];
  runs: Run[];
  /** Piezas sueltas: qué, dónde y hacia dónde miran (grados, 0 = este, 90 = sur). */
  spots: { what: string; at: Point; turn?: number; /** Alto sobre el suelo: lo que flota. */ lift?: number }[];
  /** Tribunas de estadio, con sus medidas, y las torres de luz de las canchas. */
  stands?: StandSite[];
  floodlights?: FloodlightSite[];
  /** Lo que los reflectores de esas torres tiran a su cancha: dónde cae, desde qué alto se reparte y su potencia. */
  beams?: { at: Point; h: number; power: number }[];
  /** Cercas de malla: su línea, con las aberturas ya quitadas. */
  fences?: { style: FenceName; line: Point[] }[];
  /** Conchas acústicas, edificios de techo abovedado y bancas en abanico. */
  shells?: ShellSite[];
  domes?: DomeSite[];
  fans?: FanSite[];
  /** Pistas pintadas sobre el suelo y plantas flotantes de una laguna. */
  tracks?: TrackSite[];
  podiums?: PodiumSite[];
  /** Naves y casas de techo a dos o a cuatro aguas. */
  sheds?: ShedSite[];
  /** Velas de tela tensada que dan sombra. */
  sails?: SailSite[];
  rafts?: RaftSite[];
  /** Anillos de color pintados en el piso de un juego infantil. */
  mats?: MatSite[];
  /** Parqueaderos: filas de puestos pintados, cada una con su línea del lado del carril y hacia qué lado entran (1 = derecha). */
  bays?: { line: [Point, Point]; every: number; depth: number; side: 1 | -1 }[];
  /** Autos de esos puestos: x, z, rumbo (grados, 0 = este, 90 = sur) y semilla (tipo y color). */
  cars?: [number, number, number, number][];
  /** Portales y muros hechos de volúmenes rectos. */
  blocks?: BlockSite[];
  /** Estadios enteros: de lejos, un volumen simple; el detalle se arma al acercarse. */
  stadiums?: StadiumSite[];
}

/** Una línea del plano de un estadio (m, en su marco): sus vértices, o un tramo de óvalo entre dos ángulos. */
export type StadiumCurve = { line: Point[] } | { /** Medio ancho, medio largo y qué tan cuadradas son sus esquinas (2 = elipse). */ ring: [number, number, number]; arc?: [number, number]; at?: Point };

type Mirror = 'u' | 'v' | 'both';

/** Una gradería entre dos líneas: alto de la primera y de la última fila sobre la cancha. */
export interface StadiumTier {
  front: StadiumCurve;
  back: StadiumCurve;
  y: [number, number];
  rows: number;
  looks: Record<'tread' | 'riser' | 'front' | 'side', LookName>;
  /** Filas de otro color: de la primera a antes de la última. */
  bands?: { rows: [number, number]; look: LookName }[];
  aisles?: { every: number; width?: number; look: LookName };
  /** Peldaños delante de la primera fila: desde qué alto, y en una de cada cuántas escaleras. */
  stairs?: { y: number; slope?: number; every: number; first?: number };
  /** Si vuela: grosor de su losa. Si no, baja hasta el suelo. */
  lip?: number;
  /** Antepecho en la primera fila. */
  rail?: { height: number; look: LookName };
  /** Da la vuelta entera: sin costados. */
  closed?: boolean;
  mirror?: Mirror;
  /** Letras pintadas en las filas: `at` = fracción del frente; `stroke`, `gap` y `wide` en altos de letra. `marksMirror`: las del lado de enfrente. */
  marks?: StadiumMark[];
  marksMirror?: StadiumMark[];
}

export interface StadiumMark {
  text: string;
  at: number;
  rows: [number, number];
  stroke: number;
  gap: number;
  wide?: number;
  look: LookName;
}

/** Un estadio en su marco: `u` hacia `turn` (grados, 0 = este, 90 = sur), `v` a 90° más, la cancha en el centro y las alturas sobre ella. */
export interface StadiumSite {
  id: string;
  at: Point;
  turn: number;
  /** Largo de cada pedazo de las curvas (m). */
  piece: number;
  tiers: StadiumTier[];
  /** Pisos con antepecho entre dos líneas: palcos hacia la cancha o la fachada hacia afuera. `y[0]` null = desde el suelo. */
  levels?: {
    front: StadiumCurve;
    back: StadiumCurve;
    y: [number | null, number];
    floors: number[];
    /** Alto del antepecho y grosor de la losa. */
    band: number;
    slab: number;
    looks: { bands: LookName[]; slab: LookName; back: LookName; end?: LookName };
    columns?: { every: number; out: number; size: [number, number]; look: LookName };
    mirror?: Mirror;
  }[];
  /** Techos entre dos líneas, con el alto de su cara de arriba en cada una. */
  roofs?: {
    front: StadiumCurve;
    back: StadiumCurve;
    y: [number, number];
    thick: number | [number, number];
    looks: Record<'top' | 'under' | 'edge', LookName>;
    ribs?: { every: number; size: [number, number]; look: LookName; below?: boolean }[];
    lamps?: { every: number; size: number; inset: number; look: LookName };
    mirror?: Mirror;
  }[];
  /** Muros: con `y[0]` null salen del suelo, y con `rise` su alto se cuenta desde ahí. */
  walls?: { line: StadiumCurve; y: [number | null, number]; thick: number; look: LookName; rise?: boolean; mirror?: Mirror }[];
  /** Volúmenes de contorno convexo. */
  solids?: { ring: Point[]; y: [number | null, number]; look: LookName; top?: LookName; mirror?: Mirror }[];
  /** Celosías de barras paradas; `lean`: dónde terminan arriba. */
  lattices?: { line: StadiumCurve; lean?: StadiumCurve; y: [number, number]; every: number; rows?: number; size: number; look: LookName; mirror?: Mirror }[];
  /** Pistas pintadas en el suelo, cada una sobre la anterior; `width` puede cambiar de punta a punta, en partes iguales. */
  ribbons?: { line: StadiumCurve; width: number | number[]; look: LookName }[];
  /** Luces para el alumbrado de noche. */
  lights?: { line: StadiumCurve; every: number; h: number; power: number; /** Sin punto brillante: lo que las torres tiran a la cancha. */ aimed?: boolean; mirror?: Mirror }[];
}

export type FenceName = keyof typeof kit.fences;

/** Una cerca de malla: postes, tubos a lo largo y el paño. */
export interface FenceStyle {
  height: number;
  post: { every: number; r: number };
  bars: number[];
  bar: number;
  look: LookName;
  /** Alto del pie y de la punta del paño. */
  mesh: [number, number];
  /** Listones parados delante del paño, de altos que se turnan. */
  pickets?: { every: number; width: number; depth: number; foot: number; heights: number[]; look: LookName };
}

export interface BlockSite {
  id: string;
  at: Point;
  /** Hacia dónde corre `s` (grados, 0 = este, 90 = sur); `t` queda a 90° más. */
  turn: number;
  /** Cada volumen: s0, s1, y0, y1, t0, t1. */
  boxes: { box: [number, number, number, number, number, number]; look: LookName; /** Enchapado: largo y alto de cada losa, y sus tonos. */ clad?: { size: [number, number]; looks: LookName[] } }[];
  /** Piezas de color pegadas a la cara de adelante: contorno convexo en (s, y) y cara en t. */
  tiles?: { ring: Point[]; t: number; look: LookName }[];
  /** Letras de bulto (config/grounds/letters.json): `at` = centro en s, pie en y, cara en t. `mirror`: se lee con `s` hacia la izquierda. */
  signs?: { text: string; at: [number, number, number]; size: number; stroke: number; depth: number; gap: number; look: LookName; mirror?: boolean }[];
}

/** Una concha acústica (m): centro de la boca, hacia dónde mira (grados), alto de la tarima y cuánto baja el suelo de adelante. */
export interface ShellSite {
  id: string;
  at: Point;
  turn: number;
  width: number;
  length: number;
  height: number;
  deck: number;
  foot: number;
  /** Grosor del cascarón y hasta qué alto trepa el verde. */
  lip: number;
  green: number;
  /** Puertas del muro de la tarima, a lo ancho. */
  doors: number[];
  /** Puntas de los dos muros que abren hacia el público: el de `s` positivo y el otro. */
  wings: [Point, Point];
  looks: Record<'outer' | 'inner' | 'leaf' | 'deck' | 'wall' | 'door', LookName>;
}

export interface DomeSite {
  id: string;
  /** Contorno convexo. */
  ring: Point[];
  eave: number;
  rise: number;
  looks: Record<'wall' | 'band' | 'roof', LookName>;
}

/** Un edificio bajo con techo de terraza, portal de columnas y escaleras a la calle; alturas del mundo (m). */
export interface PodiumSite {
  id: string;
  ring: Point[];
  floor: number;
  top: number;
  /** Alto del borde de la losa, cuánto baja la base bajo el piso y radio de los pilotes donde el suelo queda más abajo. */
  slab: number;
  foot: number;
  piles: number;
  /** Fondo del portal. */
  arcade: number;
  /** `foot`: alto de su zócalo, del color de las gradas. */
  column: { every: number; r: number; inset: number; foot?: number };
  /** Cada cuánto va un parante en las vitrinas. */
  mullion: number;
  rail?: RailName;
  /** Faroles de la terraza. */
  lamps?: { what: string; at: Point[] };
  /** Muebles de la terraza, por pieza: x, z y giro (grados). */
  pieces?: Partial<Record<PieceName, [number, number, number][]>>;
  /** Luz tibia bajo los toldos, sin farol: dónde, a qué alto sobre la terraza y su potencia. */
  glows?: { at: Point; h: number; power: number }[];
  stairs: { at: Point; turn: number; width: number; rise: number; tread: number }[];
  looks: Record<'floor' | 'walk' | 'slab' | 'edge' | 'wall' | 'base' | 'column' | 'stairs', LookName>;
}

/** Una nave o casa (m): centro, hacia dónde corre su cumbrera (grados), largo y ancho; alturas sobre su piso. */
export interface ShedSite {
  id: string;
  at: Point;
  turn: number;
  size: [number, number];
  eave: number;
  ridge: number;
  /** Alto del piso si no es el del suelo, y cuánto se levanta sobre él. */
  floor?: number;
  plinth?: number;
  /** Cuánto se meten las puntas de la cumbrera: techo a cuatro aguas. */
  hip?: number;
  /** Cuánto vuela el alero. */
  over: number;
  /** Franja de abajo de otro color. */
  base?: { height: number; look: LookName };
  /** Linterna sobre la cumbrera: su ancho y cuánto sube. */
  monitor?: { wide: number; rise: number };
  looks: { wall: LookName; roof: LookName; edge: LookName; dark?: LookName };
  /** Puertas, ventanas y vanos: pared (`start` y `end`, las de las puntas; `left`, la de `t` negativo), centro, ancho y altos; `count` cada `every`. */
  holes?: { on: 'start' | 'end' | 'left' | 'right'; at: number; wide: number; y: [number, number]; count?: number; every?: number; look: LookName; frame?: LookName; grid?: [number, number] }[];
  /** Portales a lo largo: de dónde a dónde, fondo, alto del techo junto a la pared y al borde, y sus gradas. */
  porches?: { on: 'left' | 'right'; span: [number, number]; depth: number; y: [number, number]; every: number; steps?: number; look: LookName; floor: LookName }[];
}

/** Una vela tensada: sus cuatro puntas con su alto sobre el piso y cuánto se meten sus bordes (0-1). */
export interface SailSite {
  id: string;
  /** `mast`: cuánto pasa el mástil de esa punta; `lean`: cuánto se echa hacia afuera hasta ella. */
  corners: { at: Point; height: number; mast?: number; lean?: number }[];
  pull: number;
  /** Alto del piso si no es el del suelo (una terraza). */
  floor?: number;
  looks: { top: LookName; under: LookName };
  /** `core`: el alma del mástil, de otro color y más angosta que su frente. */
  mast: { look: LookName; size: [number, number]; lean: number; core?: LookName };
  /** Cables finos de la punta del mástil de una esquina a un punto, `y` m sobre el piso. */
  cables?: { from: number; to: Point; y: number }[];
}

export interface TrackSite {
  id: string;
  line: Point[];
  width: number;
  look: LookName;
}

export interface MatSite {
  at: Point;
  /** Radio de adentro (0 = disco) y de afuera. */
  r: [number, number];
  /** Los tonos se turnan en `parts` gajos. */
  parts: number;
  looks: LookName[];
}

export interface RaftSite {
  id: string;
  /** Alto del agua. */
  y: number;
  /** Cada mancha: x, z y radio. */
  discs: [number, number, number][];
  looks: LookName[];
}

export interface FanSite {
  id: string;
  /** Centro de las filas y sus dos lados (grados). */
  at: Point;
  from: number;
  to: number;
  aisle: number;
  rows: { from: number; to: number; every: number; aisles: number[]; look: LookName }[];
}

/** Una tribuna. Medidas en m: `s` a lo largo de la primera fila desde `front[0]`, `t` hacia atrás, alturas sobre el suelo. */
export interface StandSite {
  id: string;
  /** La primera fila, de punta a punta. */
  front: [Point, Point];
  /** De qué lado de esa línea sube la tribuna. */
  back: 'left' | 'right';
  row: { depth: number; rise: number; first: number };
  /** Tramos de gradería: hasta dónde llega el muro de atrás (`depth`) y su alto. */
  blocks: { from: number; to: number; rows: number; depth: number; height: number }[];
  /** Volúmenes de hormigón detrás o al lado, de contorno convexo. */
  solids?: { ring: Point[]; height: number }[];
  /** Bocas de entrada desde la pista: su centro. */
  doors?: number[];
  /** Paños oscuros de la fachada; con `slats`, lamas verticales cada tantos metros. */
  panels?: { from: number; to: number; low: number; high: number; slats?: number }[];
  roof?: {
    from: number;
    to: number;
    front: number;
    back: number;
    /** Alto de la cara de abajo y de la de arriba, en el borde de la cancha y en el de atrás. */
    under: [number, number];
    over: [number, number];
    /** Separación entre marcos, cuánto se meten los de las puntas y cuáles van dobles. */
    bay: number;
    edge: number;
    double?: number[];
    /** Patas de cada marco: de (t, alto) al techo en t. */
    legs: [number, number, number][];
    /** Mástil sobre el techo: del pie `t` a la punta (t, alto). */
    mast: [number, number, number];
  };
}

export interface FloodlightSite {
  at: Point;
  /** Hacia dónde alumbra. */
  toward: Point;
  height: number;
  /** Potencia con que alumbra de noche (1 = un poste de la calle); sin ella está apagada. */
  light?: number;
}

/** Lo que comparten todos los estadios (config/grounds/stands.json). */
export interface StandsStyle {
  looks: Record<'tread' | 'riser' | 'wall' | 'back' | 'aisle' | 'dark' | 'slat' | 'roof' | 'roofBack' | 'fascia' | 'under' | 'truss' | 'leg' | 'mast', LookName>;
  /** Cuánto se entierran los muros. */
  foot: number;
  wall: number;
  aisle: { every: number; width: number };
  /** Lo más alto que se sube de un paso (m). */
  step: number;
  /** Estadio entero: huella de los peldaños que bajan a la pista; y pendiente y contrahuella de los que salen de otra gradería. */
  tread: number;
  steep: number;
  /** Peldaños por fila en las escaleras de las graderías. */
  parts: number;
  stepOver: number;
  /** A menos de tantos metros de su borde un estadio se ve con todo su detalle, y desde cuántos se empieza a armar. */
  near: number;
  reach: number;
  /** Hasta dónde se ve su volumen simple. */
  far: number;
  /** Boca: ancho, alto y fondo. */
  door: [number, number, number];
  truss: { every: number; size: number; drop: number; taper: number };
  /** Sección de las patas y de los mástiles (con la separación de su tirante). */
  leg: [number, number];
  mast: [number, number, number];
  floodlight: { look: LookName; lamp: LookName; lit: LookName; r: [number, number]; /** Columnas, filas y separación. */ grid: [number, number, number] };
}
