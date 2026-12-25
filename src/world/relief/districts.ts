import alborada from '../../../config/fronts/alborada.json';
import colinas from '../../../config/fronts/colinas.json';
import suburbio from '../../../config/fronts/suburbio.json';
import { download } from '../../core/retry';
import type { DistrictsConfig, WorldManifest } from '../../core/types';
import type { AC_AT, OPENING, SKIRT } from '../../formats/relief';
import type { IronStyle } from './ironwork';
import { type Rgb, edgeDistance, insideRing, lerp, palette, rand, signedArea } from '../rings';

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
  /** Pintura de este barrio, si no es la general (ver DistrictSetup.paint). */
  paint?: DistrictSetup['paint'];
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
  /** Solo en una casa de config/fronts/: sus muros medidos, primero el de la puerta, en vez de lo que toca al azar. */
  faces?: Face[];
  /** Peso de cada estilo de edificio de varios pisos (config/game.json → buildings.relief.styles). */
  blocks: Weighted;
}

/** Un barrio en el marco local, con el estilo que le toca. */
export interface District {
  /** Nombre de su entrada en la config: varias zonas pueden compartirlo. */
  name: string;
  style: string;
  rings: number[][];
  bbox: [number, number, number, number];
  /** Zona de fondo: también cubre ríos y campo, y no toma edificios de las demás al mezclar los límites. */
  background: boolean;
  /** Zona medida de pocas cuadras: sus edificios no toman el estilo de la vecina al mezclar los límites (los de afuera sí pueden tomar el suyo). */
  firm: boolean;
}

/** Una casa que se reconoce (config/fronts/<barrio>.json): dónde está y qué cambia del estilo de su barrio. */
export interface Front {
  ring: number[];
  style: DistrictStyle;
}

/** Lo que recibe el worker. */
export interface DistrictSetup {
  /** Casas con su propia fachada, medida en fotos de la calle. */
  fronts: Front[];
  styles: Record<string, DistrictStyle>;
  /** De la zona más chica a la más grande. */
  areas: District[];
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

export interface DistrictPick {
  id: string;
  style: DistrictStyle;
  /** Color de los muros de este edificio, en bytes de luz lineal. */
  wall: Rgb;
  /** Qué tan gastado está este edificio (0 a 1): el mismo desgaste que ya aclaró `wall`. */
  wear: number;
  /** De qué color de `style.walls` salió. */
  tone: number;
  /** Zona de la que salió (índice en `areas`); -1 = ninguna cerca. */
  area: number;
}

/** Busca el barrio de cada edificio. La misma cuenta sirve para el tramo de cerca y el horizonte. */
export type FindDistrict = (x: number, z: number, seed: number) => DistrictPick;

/** Una zona de zones.json (paso `places`): anillos x, z seguidos, en el marco local. */
export interface Zone {
  name: string;
  kind: string;
  bbox: [number, number, number, number];
  rings: number[][];
}

/** Zona de una entrada: por su nombre y, si hay varias que se llaman igual, su tipo o un punto [x, z] (la más chica que lo contiene). */
type ZoneRef = string | { name: string; kind?: string; at?: [number, number] };

/** Una entrada de `areas` en config/districts.json: qué zonas usan qué estilo y si se midió ahí o se supuso. */
export interface DistrictArea {
  name: string;
  style: string;
  basis: 'measured' | 'assumed';
  why?: string;
  /** Ver District.background. */
  background?: boolean;
  /** Ver District.firm. */
  firm?: boolean;
  zones?: ZoneRef[];
  /** Límites hechos a mano donde OSM no tiene, en el marco de zones.json, con su fuente. */
  polygons?: { ring: number[]; source: string }[];
}

/** Azar de cada decisión de un edificio (sin repetir los de compose.ts, salvo el desgaste: es el mismo). */
const SALT = { wear: 56, angle: 901, distance: 902, color: 903, lightness: 904, warmth: 905 } as const;

/** Lado (m) de las celdas con que se busca la zona de un punto. */
const CELL = 250;

const within = (rings: number[][], x: number, z: number): boolean => rings.some((ring) => insideRing(ring, x, z));
const area = (rings: number[][]): number => rings.reduce((sum, ring) => sum + Math.abs(signedArea(ring)), 0);

function boxOf(rings: number[][]): District['bbox'] {
  const box: District['bbox'] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k += 2) {
      box[0] = Math.min(box[0], ring[k]);
      box[1] = Math.min(box[1], ring[k + 1]);
      box[2] = Math.max(box[2], ring[k]);
      box[3] = Math.max(box[3], ring[k + 1]);
    }
  }
  return box;
}

/** Las casas de cada barrio que se reconocen: su archivo dice el estilo que siguen y qué cambia cada una. */
const FRONTS: { style: string; /** Lo que cambia de toda casa con `faces`. */ measured?: object; houses: { ring: number[]; set: object }[] }[] = [suburbio, alborada, colinas];

/** Las entradas de la config, con el tipo que un JSON no puede dar. */
export const districtAreas = (config: DistrictsConfig): DistrictArea[] => config.areas as DistrictArea[];

/** Las zonas a las que se refiere una entrada: una parroquia y un barrio con el mismo nombre valen los dos. */
export function zonesOf(ref: ZoneRef, zones: Zone[]): Zone[] {
  const { name, kind, at } = typeof ref === 'string' ? { name: ref, kind: undefined, at: undefined } : ref;
  const found = zones.filter((z) => z.name === name && (!kind || z.kind === kind) && (!at || within(z.rings, at[0], at[1])));
  return at ? found.sort((a, b) => area(a.rings) - area(b.rings)).slice(0, 1) : found;
}

/**
 * Lo que recibe el worker, armado en el hilo principal con config/districts.json y las zonas de
 * zones.json. Una zona que no está en los datos se salta: otra ciudad usa solo `fallback`.
 */
export function districtSetup(config: DistrictsConfig, zones: Zone[]): DistrictSetup {
  const areas = districtAreas(config).flatMap(({ name, style, background = false, firm = false, zones: refs = [], polygons = [] }) =>
    [...refs.flatMap((ref) => zonesOf(ref, zones).map((z) => z.rings)), ...polygons.map((p) => [p.ring])].map(
      (rings): District => ({ name, style, rings, bbox: boxOf(rings), background, firm }),
    ),
  );
  const { blend, reach, fallback, wall, paint } = config;
  const styles = config.styles as unknown as Record<string, DistrictStyle>;
  const size = new Map(areas.map((a) => [a, area(a.rings)]));
  areas.sort((a, b) => (size.get(a) ?? 0) - (size.get(b) ?? 0));
  const fronts = FRONTS.flatMap(({ style, measured = {}, houses }) => houses.map(({ ring, set }): Front => ({ ring, style: over(over(styles[style], 'faces' in set ? measured : {}), set) })));
  return { styles, areas, fronts, fallback, blend, reach, wall, paint };
}

/** Baja las zonas del mundo (paso `places`) y arma los barrios; sin ellas, toda la ciudad usa `fallback`. */
export async function loadDistricts(config: DistrictsConfig, manifestUrl: string, manifest: WorldManifest): Promise<DistrictSetup> {
  if (!manifest.places) return districtSetup(config, []);
  try {
    const res = await download(new URL(manifest.places.zones, manifestUrl));
    return districtSetup(config, ((await res.json()) as { zones: Zone[] }).zones);
  } catch (err) {
    console.warn('[districts] sin límites de barrios:', manifest.places.zones, err);
    return districtSetup(config, []);
  }
}

/** `base` con lo que trae `top` encima; las listas y lo que no es un objeto se cambian enteros, y los pesos (`rail`, `roof`, `side`) también. */
function over<T extends object>(base: T, top: object): T {
  const out = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(top)) {
    const old = out[key];
    const nested = ['balcony', 'window', 'dressing'].includes(key) && value && typeof value === 'object' && old && typeof old === 'object';
    out[key] = nested ? { ...old, ...value } : value;
  }
  return out as T;
}

/** Pesos acumulados, en el orden de la config. */
function cumulative(weights: number[]): number[] {
  let sum = 0;
  return weights.map((w) => (sum += w));
}

/** Índice de la opción que toca con un azar de 0 a 1. */
function drawn(sums: number[], r: number): number {
  const at = r * sums[sums.length - 1];
  const k = sums.findIndex((sum) => at < sum);
  return k < 0 ? sums.length - 1 : k;
}

/** Listas ya sumadas: los estilos no cambian y se consultan varias veces por edificio. */
const lists = new WeakMap<object, { keys: string[]; sums: number[] }>();

/** Una opción de una lista con pesos, según un azar de 0 a 1: siempre en el orden de la config. */
export function weighted<T extends string>(list: Weighted<T>, r: number): T {
  let entry = lists.get(list);
  if (!entry) {
    entry = { keys: Object.keys(list), sums: cumulative(Object.values<number | undefined>(list).map((w) => w ?? 0)) };
    lists.set(list, entry);
  }
  return entry.keys[drawn(entry.sums, r)] as T;
}

/**
 * Zona de un punto: la más chica que lo contiene o, si no hay, la más cercana a menos de `reach` m.
 * Cada celda guarda, la primera vez que se pide, las zonas que la tocan: solo se prueba el borde de
 * las que la cruzan.
 */
function areaFinder(areas: District[], reach: number): (x: number, z: number) => number {
  const cells = new Map<string, { candidates: number[]; whole: number }>();
  const distance = (rings: number[][], x: number, z: number): number => Math.min(...rings.map((ring) => edgeDistance(ring, x, z)));

  const cellAt = (i: number, j: number): { candidates: number[]; whole: number } => {
    const x = (i + 0.5) * CELL;
    const z = (j + 0.5) * CELL;
    const half = CELL / 2;
    const candidates: number[] = [];
    for (let k = 0; k < areas.length; k++) {
      const { bbox, rings } = areas[k];
      if (x + half < bbox[0] || x - half > bbox[2] || z + half < bbox[1] || z - half > bbox[3]) continue;
      // Si el borde no llega a la celda, está entera adentro (y nada más grande cuenta) o entera afuera.
      if (distance(rings, x, z) <= half * Math.SQRT2) candidates.push(k);
      else if (within(rings, x, z)) return { candidates, whole: k };
    }
    return { candidates, whole: -1 };
  };

  return (x, z) => {
    const i = Math.floor(x / CELL);
    const j = Math.floor(z / CELL);
    const key = `${i},${j}`;
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = cellAt(i, j)));
    for (const k of cell.candidates) if (within(areas[k].rings, x, z)) return k;
    if (cell.whole >= 0) return cell.whole;
    let best = -1;
    let near = reach;
    for (let k = 0; k < areas.length; k++) {
      const { bbox, rings } = areas[k];
      if (Math.max(bbox[0] - x, x - bbox[2], bbox[1] - z, z - bbox[3]) >= near) continue;
      const d = distance(rings, x, z);
      if (d < near) {
        near = d;
        best = k;
      }
    }
    return best;
  };
}

const channels = (hex: string): number[] => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));

/** El mismo color, pintado hace unos años: menos vivo y un poco más claro. */
function sunned(list: WeightedColor[], keep: number, paint: DistrictSetup['paint']): WeightedColor[] {
  const veil = channels(paint.veil);
  return list.map((entry) => {
    const rgb = channels(entry.color);
    const grey = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
    const color = rgb.map((v, k) => Math.round(lerp(lerp(grey, v, keep), Math.max(veil[k], v), paint.lift)));
    return { ...entry, color: `#${color.map((v) => Math.min(255, v).toString(16).padStart(2, '0')).join('')}` };
  });
}

/** Colores de un estilo listos para usar: en luz lineal y con sus pesos sumados. */
const paintOf = (style: DistrictStyle): { style: DistrictStyle; colors: Rgb[]; sums: number[] } => ({
  style,
  colors: palette(style.walls.map((w) => w.color)),
  sums: cumulative(style.walls.map((w) => w.weight)),
});

/**
 * Busca el barrio de cada edificio, con su semilla: el punto se corre al azar hasta `blend` metros
 * antes de buscar su zona, así que cerca de un límite se mezclan casas de los dos lados.
 */
export function districtFinder(setup: DistrictSetup): FindDistrict {
  const { areas, blend, wall: tint } = setup;
  const aged = (style: DistrictStyle): DistrictStyle => {
    const paint = style.paint ?? setup.paint;
    return {
      ...style,
      walls: sunned(style.walls, paint.walls, paint),
      trims: sunned(style.trims, paint.trims, paint),
      plinths: sunned(style.plinths, paint.trims, paint),
      faces: style.faces?.map((f) => ({ ...f, pieces: f.pieces?.map((p) => ({ ...p, color: sunned([{ color: p.color, weight: 1 }], paint.walls, paint)[0].color })) })),
    };
  };
  const paints = new Map(Object.entries(setup.styles).map(([id, style]) => [id, paintOf(aged(style))]));
  const fronts = setup.fronts.map(({ ring, style }) => ({ ring, box: boxOf([ring]), paint: paintOf(aged(style)) }));
  const areaAt = areaFinder(areas, setup.reach);
  const firm = areas.flatMap((a, k) => (a.firm ? [k] : []));
  const [dust] = palette([tint.dust]);

  return (x, z, seed) => {
    const angle = rand(seed, SALT.angle) * 2 * Math.PI;
    const shift = blend * Math.sqrt(rand(seed, SALT.distance));
    let at = areaAt(x + shift * Math.cos(angle), z + shift * Math.sin(angle));
    if (at >= 0 && areas[at].background) at = areaAt(x, z);
    const own = firm.find((k) => {
      const { bbox, rings } = areas[k];
      return x > bbox[0] && z > bbox[1] && x < bbox[2] && z < bbox[3] && within(rings, x, z);
    });
    if (own !== undefined) at = own;
    const id = at < 0 ? setup.fallback : areas[at].style;
    const front = fronts.find(({ ring, box }) => x > box[0] && z > box[1] && x < box[2] && z < box[3] && insideRing(ring, x, z));
    const paint = front?.paint ?? paints.get(id);
    if (!paint) throw new Error(`config/districts.json: no existe el estilo "${id}"`);

    const tone = drawn(paint.sums, rand(seed, SALT.color));
    const wear = lerp(paint.style.wear[0], paint.style.wear[1], rand(seed, SALT.wear));
    const light = 1 + tint.lightness * (2 * rand(seed, SALT.lightness) - 1);
    const warm = tint.warmth * (2 * rand(seed, SALT.warmth) - 1);
    const byte = (channel: number, gain: number): number =>
      Math.round(Math.min(255, lerp(paint.colors[tone][channel] * light * gain, dust[channel], tint.fade * wear)));
    return { id, style: paint.style, wall: [byte(0, 1 + warm), byte(1, 1), byte(2, 1 - warm)], wear, tone, area: at };
  };
}
