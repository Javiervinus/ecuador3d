import type * as THREE from 'three/webgpu';
import type { SignFace, SignRect } from '../render/signAtlas';
import type { Batch, MonumentBase } from './monumentParts';
import type { Finish } from '../render/monumentMaterial';
import type { LotKit } from './streetLots';
import { type StopsFile, stopFile } from './busStops';
import type { Point } from './pavilionFormat';
import type { FootingSamples, Outline } from './places/footing';
import type { Live } from './places/live';

/**
 * Un lugar modelado: en config/game.json → monuments.list va solo su tipo, dónde está su marco local
 * (lat/lon del origen y rumbo del eje x), cuánto lo alumbran los reflectores y el nombre de su archivo
 * (en config/sites/ o, si es una calle, en config/streets/), que trae todo lo demás.
 */
export interface Place extends MonumentBase {
  file: string;
}

/**
 * Techo inclinado de un macizo (marco local del lugar): así se camina por sus aguas y no por una
 * losa invisible a la altura de la cumbrera.
 */
export interface LocalRoof {
  /** A cuatro aguas (si no, a dos). */
  hip: boolean;
  /** Centro del techo (marco local). */
  x: number;
  z: number;
  /** Dirección de la cumbrera (atan2(z, x) del marco local). */
  angle: number;
  /** Medio ancho (de la cumbrera al alero) y medio largo (a lo largo de la cumbrera), en m. */
  halfWidth: number;
  halfLength: number;
  /** Cuánto sube por metro hacia la cumbrera. */
  slope: number;
  /** Altura del alero (del mundo). */
  edge: number;
}

/**
 * Lo que un pedazo de un lugar (o una cuadra de una calle, world/street.ts) necesita de Monuments
 * para entrar en la física y en el LOD. Todo en el marco local del lugar; las alturas son del
 * mundo.
 */
export interface PlaceSite {
  /** Macizo que se trepa y se camina encima (planta local, del pie `y0` al techo `top`), con su techo inclinado si lo tiene; con `open`, está en el aire y hasta esa altura se pasa por debajo. */
  block(outline: THREE.Vector3[], y0: number, top: number, roof?: LocalRoof, open?: number): void;
  /** Rectángulo de física: largo en el ángulo `angle` (atan2(z, x) local); `floor` = se puede pisar su tope; debajo de `bottom` se pasa. */
  box(x: number, z: number, halfU: number, halfV: number, angle: number, top: number, floor: boolean, bottom: number): void;
  /** Obstáculo o piso redondo de radio `r`. */
  circle(x: number, z: number, r: number, top: number, floor: boolean, bottom: number): void;
  /** Sector de anillo con centro (cx, cz): radios, hacia dónde mira y su medio arco (rad, marco local). */
  ring(cx: number, cz: number, inner: number, outer: number, angle: number, halfArc: number, top: number, floor: boolean, bottom: number): void;
  /** Un poste, un tronco o un macetero: los ajustes dejan atravesarlo. */
  post(x: number, z: number, r: number, top: number): void;
  /** Piso a `offset` sobre el terreno dentro del polígono (una vereda, una plaza). */
  ground(outline: THREE.Vector3[], offset: number): void;
  /** Detalle que solo se ve a menos de `distance` m del centro de este pedazo. `perched`: va encima de una planta (grounds/plants) y espera a que se vea. */
  near(o: THREE.Object3D, distance: number, perched?: boolean): void;
  /** Lo que solo se ve a más de `distance` m (la versión simple de lejos). */
  far(o: THREE.Object3D, distance: number): void;
}

/** Lo que un lugar necesita de Monuments (world/monuments.ts) para armarse. */
export interface PlaceKit extends PlaceSite {
  root: THREE.Group;
  /**
   * `stone`: el material de los monumentos (color por vértice, oclusión, dibujos, reflectores,
   * luz propia y letreros). `paint`: el mismo, pero una `InstancedMesh` con `instanceColor` tiñe
   * solo lo que se pintó (`Surface.paint`, ver monumentParts.ts): la pared de cada casa con su
   * color, sin teñir el techo ni las ventanas.
   */
  materials: { stone: THREE.Material; paint: THREE.Material };
  /** El material con otro acabado (vidrio, metal, calado), uno por acabado distinto. */
  finish(f: Finish): THREE.Material;
  /** Cuánto lo alumbran de noche los reflectores (config/game.json → la entrada del lugar). */
  flood: number;
  /** Altura del suelo en un punto del marco local. */
  terrain(x: number, z: number): number;
  /** El suelo más alto y el más bajo a menos de `radius` m del origen. */
  footing(radius: number, samples: FootingSamples): { top: number; bottom: number };
  /**
   * Un pedazo del lugar con su propia física y su propio LOD, con centro (x, z): una celda de
   * casas, un volumen de un mall, una hilera de parqueo. Así una consulta de la física no recorre
   * el lugar entero, y lo chico se esconde según la distancia a su pedazo, no al centro del lugar.
   */
  site(x: number, z: number): PlaceSite;
  /** Un árbol (pie a la altura `y` del mundo) para los árboles de la ciudad. */
  tree(x: number, z: number, y: number, height: number, radius: number, color: THREE.Color): void;
  /** Un asiento a `seat` m del piso, mirando hacia `face` (rad, atan2(z, x)). */
  seat(x: number, z: number, face: number, seat: number): void;
  /**
   * Una palmera (pie a la altura `y` del mundo) para las palmeras de la ciudad. `on`: si `y` no sale del suelo que tiene
   * debajo sino del medio de un contorno (`middle`, world/places/footing.ts), cuál.
   */
  palm(x: number, z: number, y: number, height: number, on?: Outline): void;
  /**
   * Un auto estacionado a nivel del suelo: centro, hacia dónde mira la trompa (atan2(z, x) local)
   * y cuánto queda sobre el terreno. Va a los autos de la ciudad (world/parkedCars.ts), que lo
   * asientan en el terreno: no sirve para los pisos de un parqueo en altura.
   */
  car(x: number, z: number, angle: number, lift: number): void;
  /** Para lo que se mueve o se prende en cada cuadro. Solo en los `landmark`: se junta mientras se abre el juego. */
  live: Live;
  /** Agujas que marcan la hora del juego sobre unas esferas iguales (cada una mira hacia el +z de su matriz): [ancho, largo] de cada una. */
  clock(faces: readonly THREE.Matrix4[], hands: { hour: number[]; minute: number[]; thickness: number; color: string }): void;
  /** Dónde está un letrero en el atlas de letreros (lo tiene que declarar `PlaceType.signs`). */
  signRect(s: SignFace): SignRect;
  /** Cuánto se separa la cara de un letrero de lo que tiene detrás (m). */
  signOffset: number;
  /**
   * Lo que un retiro o un carril de parqueo (world/streetLots.ts → buildRetiro, buildLane)
   * necesita para armarse en el pedazo `site`: sus pisos siguen el terreno en tramos de
   * `ground.step` m y sus vallas atajan con el grosor `ground.wall` (el mismo armado que el de las
   * calles: world/street.ts → lotKit).
   */
  lotKit(site: PlaceSite, batches: { stone: Batch; detail: Batch; rails: Batch }, ground: { step: number; wall: number }): LotKit;
}

/**
 * Una luz de un lugar para el alumbrado de la ciudad (world/streetLamps.ts): dónde está el pie
 * (marco local), cuánto sobre el terreno, a qué altura sobre el pie va la luminaria, hacia dónde
 * sale el brazo (atan2(z, x) local), su potencia (1 = un poste de la calle) y si es LED o sodio.
 * `foot`: dónde se mide el terreno, si el poste no está justo debajo de la luz.
 */
export interface PlaceLight {
  x: number;
  z: number;
  foot?: readonly [number, number];
  lift: number;
  h: number;
  out: number;
  power: number;
  led: boolean;
}

/** Lo que un lugar dibuja en vez de los puentes de los datos (metros del mundo). */
export interface OwnBridges {
  /** Un punto de cada puente peatonal que no se arma. */
  decks?: readonly Point[];
  /** El pie de cada poste de luz. */
  posts?: readonly number[][];
  /** Dónde quedan sin borde. */
  opens?: readonly Point[][];
  /** Un punto del eje de la pasarela que reemplaza entera: por la suya se cruza a pie. */
  crosses?: Point;
}

/**
 * Un tipo de lugar. Lo que se pide antes de armar (los letreros para
 * el atlas, las luces para el alumbrado y los despejes para los datos) sale de funciones puras de
 * su archivo; `build` arma el lugar.
 */
export interface PlaceType<F> {
  /** En qué carpeta de config/ están sus archivos (si no dice, `sites`). */
  folder?: PlaceFolder;
  /** Falla al cargar si el archivo trae algo que no cierra (los JSON no se revisan al compilar). */
  check(f: F, where: string): void;
  /** Los letreros del lugar (para el atlas compartido, render/signAtlas.ts). */
  signs(f: F): SignFace[];
  /** Sus luces para el alumbrado. */
  lights(f: F): PlaceLight[];
  /** Polígonos (marco local) donde no quedan edificios, árboles ni postes de los datos. */
  clear(f: F): number[][][];
  /** Lo que dibuja en vez de los puentes de los datos. */
  bridges?(f: F): OwnBridges;
  /** Se ve desde toda la ciudad: se arma entero al abrir y no se quita. */
  landmark?: true;
  /** Baja lo que solo hace falta para dibujarlo, si hay algo; se espera antes de armarlo por segunda vez. */
  load?(f: F): Promise<unknown> | null;
  /**
   * Arma el lugar de a pasos de pocos milisegundos. Se llama dos veces con el mismo resultado: al abrir el
   * juego, sin dibujar nada (`plan`, monumentParts.ts), de donde sale su física; y al acercarse, de donde sale
   * lo que se ve.
   */
  build(f: F, kit: PlaceKit): Generator<void>;
}

/** Para `check`: deja pasar lo que cumple y, si no, falla diciendo en qué archivo y qué le falta. */
export const needIn =
  (where: string) =>
  (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`${where}: ${what}`);
  };

/** Para `check`: falla si al archivo le falta alguna de sus partes, y dice cuál. */
export function complete<F extends object>(f: F, parts: readonly (keyof F & string)[], where: string): void {
  const missing = parts.filter((part) => f[part] === undefined);
  if (missing.length) throw new Error(`${where}: falta ${missing.join(', ')}`);
}

/** Las carpetas de config/ con archivos de lugares. */
export type PlaceFolder = 'sites' | 'streets';

const FILES = import.meta.glob(['../../config/sites/*.json', '../../config/streets/*.json'], { eager: true, import: 'default' });

/** Las paradas ya armadas de sus archivos (world/busStops.ts). */
const STOPS = new Map<string, unknown>();

/** El archivo de un lugar (por nombre, sin extensión); `paradas#una`, el de una sola parada. */
export function placeFile<F>(name: string, folder: PlaceFolder = 'sites'): F {
  const [file, stop] = name.split('#');
  const key = `../../config/${folder}/${file}.json`;
  if (!Object.hasOwn(FILES, key)) throw new Error(`No existe config/${folder}/${file}.json (monuments.list → file)`);
  if (stop === undefined) return FILES[key] as F;
  if (!STOPS.has(name)) STOPS.set(name, stopFile(FILES[key] as StopsFile, stop));
  return STOPS.get(name) as F;
}
