import type districtsConfig from '../../config/districts.json';
import type gameConfig from '../../config/game.json';
import type pedestriansConfig from '../../config/pedestrians.json';
import type aerialwaysConfig from '../../config/aerialways.json';
import type treesConfig from '../../config/trees.json';
import type waterConfig from '../../config/water.json';
import type carConfig from '../../config/car.json';
import type trafficConfig from '../../config/traffic.json';
import type overheadWiresConfig from '../../config/overhead-wires.json';
import type buildingsConfig from '../../config/buildings.json';
import type bridgesConfig from '../../config/bridges.json';
import type renderConfig from '../../config/render.json';
import type monumentsConfig from '../../config/monuments.json';

/** La config del juego: lo general (config/game.json) y un archivo por tema. */
export type GameConfig = typeof gameConfig & {
  monuments: typeof monumentsConfig;
  render: typeof renderConfig;
  bridges: typeof bridgesConfig;
  buildings: typeof buildingsConfig;
  overheadWires: typeof overheadWiresConfig;
  traffic: typeof trafficConfig;
  vehicles: typeof carConfig;
  water: typeof waterConfig;
  trees: typeof treesConfig;
  aerialways: typeof aerialwaysConfig;
  pedestrians: typeof pedestriansConfig;
};

/** Estilo de los edificios por barrio (config/districts.json): se arma con src/world/relief/districts.ts. */
export type DistrictsConfig = typeof districtsConfig;

/**
 * Silueta de algo que hay en un local (config/buildings.json → facade.shops.interiors.shapes): medio ancho de abajo
 * hacia arriba (1 = todo el ancho). `accent` es lo que va de otro color (la etiqueta, la pantalla, la
 * cara); los `hole`, el hueco del medio. `sharp` = sin suavizar entre una fila y otra.
 */
export interface ShopShape {
  body: number[];
  hole?: number[];
  accent?: number[];
  accentHole?: number[];
  sharp?: boolean;
}

/** Franja de una pared de un local, o un plano adentro (mueble, colgantes): una cuadrícula de cosas. */
export interface ShopBand {
  /** Desde y hasta qué altura (m). */
  y: number[];
  /** Ancho y alto de una celda (m); ancho 0 = una sola a todo lo ancho. */
  cell: number[];
  /** Parte de la celda que ocupa cada cosa: lo más, y cuánto menos puede ser. */
  width: number[];
  height: number[];
  shapes: string[];
  palette: string;
  /** Parte de las celdas con algo. */
  fill?: number;
  /** 1 = cuelga de arriba. */
  hang?: number;
  /** Brillo respecto de lo que alumbra el local (más de 1 = tiene luz propia). */
  glow?: number;
  accent?: string;
  accentGlow?: number;
  /** Cuántas celdas seguidas llevan el mismo color, y en qué parte manda el color propio del local. */
  run?: number;
  own?: number;
  /** Fondo (sin él se ve lo que hay detrás). */
  back?: string;
  backAlpha?: number;
  /** Repisa o barra de cada fila (m), su color, y un montante cada tantas celdas. */
  shelf?: number;
  edge?: string;
  frame?: number;
  /** Sombra de la repisa de arriba. */
  shade?: number;
  /** Pared: 1 = también en las de los costados. */
  sides?: number;
  /** Plano: distancia al frente (m), parte del ancho que ocupa (o dónde empieza algo de `size` m). */
  z?: number;
  across?: number[];
  size?: number;
  /** Fondo de su cara de arriba (m) y en qué parte de los locales está. */
  top?: number;
  chance?: number;
}

/** Un tipo de local por dentro (config/buildings.json → facade.shops.interiors.layouts). */
export interface ShopLayout {
  /** Dos colores de pared: cada local, algo entre los dos. */
  walls: string[];
  floor: string;
  /** Brillo de los tubos del techo y luz general. */
  tubes: number;
  light: number;
  depth: number;
  /** Parte de los locales con la cortina abajo aunque sea su hora. */
  shut: number;
  /** Vitrina: cada cuántos metros va un montante, y su color. */
  mullion: number;
  frame: string;
  wall: ShopBand[];
  layers: ShopBand[];
}

/** Personaje jugable (config/game.json → characters.roster). */
export type CharacterConfig = GameConfig['characters']['roster']['human'];
export type Abilities = CharacterConfig['abilities'];
export type Movement = CharacterConfig['movement'];

/** Vehículo (config/car.json). */
export type VehicleConfig = GameConfig['vehicles']['car'];

/** Estados de animación de un personaje; cada modelo dice qué clip usa en cada uno. */
export type AvatarState = 'idle' | 'walk' | 'run' | 'jump' | 'climb' | 'glide' | 'swim' | 'swimIdle' | 'drive';

/** Ropa procedural pintada sobre el cuerpo en pose de reposo (ver src/player/outfit.ts). */
export interface OutfitConfig {
  material: string;
  hem: number;
  hemShade: number;
  grain: number;
  grainScale: number;
  pieces: {
    name: string;
    color: string;
    yMin: number;
    yMax: number;
    xMax: number;
    collarRadius: number;
    collarDrop: number;
    roughness: number;
    normal: number;
    /** Holgura: cuánto se separa la tela del cuerpo (m del modelo), a lo largo de la normal. */
    inflate: number;
  }[];
}

/** Modelo 3D de un personaje (config/assets.json). */
export interface ModelConfig {
  publicUrl: string;
  credit: string;
  yawOffsetDeg: number;
  /** Clip de cada estado; los que falten usan el estado de respaldo (ver avatar.ts). */
  animations: Partial<Record<AvatarState, string>>;
  animationSpeed: Partial<Record<AvatarState, number>>;
  /** Velocidad (m/s) a la que el clip va a ritmo normal: se acelera o frena con la real (pies sin patinar). */
  strideSpeed?: Partial<Record<AvatarState, number>>;
  /** Tope del ritmo de los clips con `strideSpeed` (con ×8 o ×16 las piernas se verían caricaturescas). */
  maxStrideRate?: number;
  loopOnce: string[];
  /** Por encima de esta velocidad (m/s) se usa la animación de correr. */
  runThreshold: number;
  /** Inclinación del cuerpo en ciertos estados (acostado bajo el ala delta). */
  poses: Partial<Record<AvatarState, { pitchDeg: number; rise: number }>>;
  /** Malla con la que se mide la estatura (sin peinado); por defecto, todo el modelo. */
  statureNode?: string;
  /** Hueso de la cabeza: se oculta en primera persona cuando el cuerpo queda a la vista (manejando). */
  headBone?: string;
  /** Color que multiplica la textura de ciertos materiales (p. ej. el pelo, que viene en gris). */
  tints?: Record<string, string>;
  outfit?: OutfitConfig;
}

export interface Landmark {
  name: string;
  lat: number;
  lon: number;
  /** Punto al que se llega (caminable: fuera del agua y de los edificios). */
  x: number;
  z: number;
  /** Centro del lugar (el marcador); falta en manifests viejos. */
  cx?: number;
  cz?: number;
}

/**
 * Una línea de teleférico del paso `aerial` (contrato con pipeline/world/aerial.py). `points`, en
 * orden: tipo (0 torre, 1 centro de estación, 2 boca por donde el cable entra a la estación), x,
 * z, suelo (fondo del río si la torre está en el agua), cable y techo, en m del mundo; el techo
 * de una torre es la punta de su estructura y el de una estación, el de su edificio.
 */
export interface AerialLine {
  name: string | null;
  /** `aerialway` de OSM (gondola, cable_car). */
  kind: string;
  gauge: number;
  catenary: number;
  /** Plazas por cabina y minutos de viaje, si OSM los trae. */
  occupancy: number | null;
  duration: number | null;
  points: [number, number, number, number, number, number][];
  /**
   * Tipo (0 terminal, 1 parada, 2 técnica), punto de su centro, techo de su edificio (null si no
   * tiene) y sus bocas: punto, normal de la fachada hacia afuera (x, z) y cuánto cabe a cada lado
   * de la boca en esa fachada (0 si la estación es abierta).
   */
  stations: {
    name: string | null;
    type: number;
    point: number;
    top: number | null;
    portals: [number, number, number, number][];
  }[];
}

/**
 * Calles para el mapa del HUD: la red del tráfico ya cargada (traffic.bin, ver
 * src/world/traffic.ts), ejes de cada tramo en m del marco local, su clase y sus banderas.
 */
export interface RoadNetwork {
  readonly edges: number;
  /** Primer punto de cada tramo (tramos + 1). */
  readonly start: Uint32Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  /** Índice de la clase de OSM en `info.classes`. */
  readonly kind: Uint8Array;
  readonly flags: Uint8Array;
  readonly info: { readonly classes: string[]; readonly flags: { readonly bridge: number } };
}

/** Contrato con pipeline/build_world.py (public/world/manifest.json). */
export interface WorldManifest {
  version: number;
  id: string;
  name: string;
  generatedAt: string;
  proj4: string;
  origin: { easting: number; northing: number; lon: number; lat: number };
  bbox: { west: number; south: number; east: number; north: number };
  chunks: { size: number; nx: number; nz: number; xmin: number; zmin: number };
  heightmap: {
    url: string;
    /** Publicado, viaja reescrito para pesar menos (src/core/packed.ts). */
    packed?: true;
    /** 16 bits, diferencias a lo largo de cada fila y gzip (ver el paso `terrain`). */
    format: 'u16-rowdelta-gzip';
    /** Metros por unidad y altura del 0: altura = offset + valor · scale. */
    scale: number;
    offset: number;
    width: number;
    height: number;
    spacing: number;
    xmin: number;
    zmin: number;
  };
  /** Publicado, `streets/fit.bin` va en dos archivos de su carpeta: lo que hace falta para entrar, y lo demás. */
  fit?: { first: string; rest: string };
  /** Publicado, las texturas que viajan en dos archivos (core/splitTexture.ts). */
  split?: string[];
  waterLevel: number;
  water: { url: string; polygons: number };
  buildings: {
    url: string;
    count: number;
    chunks: [number, number, number][];
    heightSources: Record<string, number>;
  };
  /** Resumen del paso `roofs` (los techos van en la lista "r" de cada chunk de edificios). */
  roofs?: { pitched: number; hip: number; buildings: number };
  /**
   * Paso `shops`: locales comerciales en las plantas bajas (listas "s" y "sn" de cada chunk de
   * edificios, ver buildingFormat.ts). `kinds` = nombre de cada tipo de local, en el orden de sus
   * índices; `named` negocios con letrero en `buildings` edificios y `generic` edificios más con
   * locales genéricos (zonas y calles comerciales).
   */
  shops?: { kinds: string[]; named: number; buildings: number; generic: number };
  imagery: { attribution: string };
  /** Foto satelital de todo el mundo en el marco local (terreno lejano y minimapa). */
  overview: { url: string; width: number; height: number };
  /** Árboles por chunk: `stride` floats por árbol (x, y, z, alto, radio, r, g, b). */
  /** `chunks`: columna, fila, árboles del mapa de copas (los de `count`) y, en los parques, los que solo vio la foto, al final del archivo. */
  trees?: { url: string; stride: number; count: number; chunks: [i: number, j: number, count: number, photo?: number][] };
  /**
   * Calles por chunk (ejes con ancho, material, carriles y cruces), más parques y canchas
   * (listas "p" y "f", ver src/world/groundFormat.ts); `materials` = nombre de cada índice.
   */
  roads?: {
    url: string;
    count: number;
    areas: number;
    parks?: number;
    pitches?: number;
    materials: string[];
    chunks: [number, number, number][];
  };
  /**
   * Lo que el mapa del HUD (src/ui/mapLayers.ts) necesita de toda la ciudad y no está entero en
   * otro archivo (paso `roads`): los parques, anillos [x, z, …] en m enteros del marco local.
   */
  map?: { url: string; parks: number };
  /**
   * Oclusión ambiental por chunk (paso `ao`, ver src/world/skyOcclusion.ts): imágenes de
   * `texels`² a `resolution` m por píxel; `chunks` = los que tienen imagen.
   */
  ao?: { url: string; resolution: number; texels: number; heightUnit: number; chunks: [number, number][] };
  /**
   * Postes de alumbrado (paso `roads`): `stride` bytes por poste (ver src/world/streetLamps.ts),
   * posición en `unit` m, altura de la luz en `heightUnit` m y banderas (LED, apagado).
   */
  lamps?: {
    url: string;
    packed?: true;
    count: number;
    stride: number;
    unit: number;
    heightUnit: number;
    flags: { led: number; dead: number };
  };
  /**
   * Puentes y muelles (paso `bridges`, ver src/world/bridges.ts): ejes con su altura y postes
   * sobre los tableros; `groundFlag` marca los de tableros a ras del suelo (muelles), que
   * alumbran también el suelo.
   */
  bridges?: { url: string; count: number; lamps: number; groundFlag?: number };
  /**
   * Horizonte lejano (paso `skyline`): los edificios altos de toda la ciudad en grupos de
   * `group`×`group` chunks, con el chunk y el nivel de cada uno (ver Buildings).
   */
  skyline?: {
    url: string;
    group: number;
    minHeight: number;
    tallHeight: number;
    count: number;
    groups: [number, number, number][];
  };
  /**
   * Red de calles para el tráfico (paso `traffic`, ver src/world/traffic.ts): tramos entre
   * cruces con sus carriles en cada sentido, velocidad, clase (índice en `classes`) y banderas.
   */
  traffic?: {
    url: string;
    packed?: true;
    edges: number;
    nodes: number;
    points: number;
    unit: number;
    laneWidth: number;
    classes: string[];
    flags: { bridge: number; roundabout: number };
  };
  /**
   * Autos estacionados (paso `roads`, ver src/world/parkedCars.ts): `stride` bytes por auto,
   * agrupados por chunk (`chunks` = i, j, primero, cuántos): x y z dentro del chunk (uint16, el
   * chunk entero en 65535 pasos), rumbo (uint8, vuelta completa) y semilla (uint8).
   */
  parking?: { url: string; packed?: true; count: number; stride: number; chunks: [number, number, number, number][] };
  /** Red peatonal (paso `walks`): veredas y senderos entre cruces, con el estacionamiento a cada lado. */
  walks?: {
    url: string;
    packed?: true;
    edges: number;
    nodes: number;
    points: number;
    unit: number;
    /** Metros por unidad de los anchos y recortes de cada tramo. */
    widthUnit: number;
    classes: string[];
    flags: { bridge: number; steps: number };
  };
  /**
   * Teleféricos (paso `aerial`, ver src/world/aerialways.ts), con la separación de los dos
   * cables (`gauge`, m) y el parámetro de su catenaria (`catenary`, m: flecha = L² / 8·catenary).
   */
  aerialways?: { lines: AerialLine[] };
  /**
   * Índice del buscador (paso `search`, formato en src/ui/searchEngine.ts): calles con sus cruces,
   * negocios y lugares de Overture, y barrios, parroquias y cantones, con su punto de llegada.
   */
  search?: { url: string; streets: number; crossings: number; places: number; areas: number };
  landmarks: Landmark[];
  /**
   * Paso `places`: límites de barrios, parroquias y cantones (zones.json) y, por id de lugar de
   * config/places.json, dónde está su ficha ([cx, cz] del marcador y [x, z] de llegada, fuera del
   * agua y de los edificios) y su foto (bajada de Wikimedia Commons, con su crédito).
   */
  places?: {
    zones: string;
    anchors: Record<string, [number, number, number, number]>;
    /** Foto de cada ficha y su miniatura cuadrada (la lista de lugares de la pausa). */
    photos: Record<string, { url: string; thumb?: string; artist: string; license: string; source: string }>;
  };
  spawn: Landmark | null;
  assets: Record<string, { url: string; credit: string }>;
  geocoder: { url: string; attribution: string; minIntervalMs: number };
  attributions: string[];
}
