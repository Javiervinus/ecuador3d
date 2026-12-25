import surfaces from '../../../config/grounds/surfaces.json';

/**
 * Suelo propio de una zona (config/grounds/<zona>.json): plataformas, gradas, rampas, jardineras y orillas
 * con su altura, donde la malla del relieve (un punto cada 10 m) no alcanza. Todo en el marco local del
 * mundo (x este, z sur, en m) y con alturas del mundo (el río está en `waterLevel`).
 */

export type Point = [number, number];

/** De qué está hecho un piso, un muro o un borde (config/grounds/surfaces.json). */
export type SurfaceName = keyof typeof surfaces.list;

/** Altura que cambia en línea recta entre dos puntos: una rampa, un talud, una escalera. */
export interface Slope {
  from: Point;
  to: Point;
  h0: number;
  h1: number;
}

export interface GroundLevel {
  id: string;
  kind: 'platform' | 'garden' | 'planter' | 'ramp' | 'steps' | 'bank' | 'slope' | 'pier' | 'road' | 'water';
  /** Contorno; los vecinos comparten vértices y no se pisan. */
  polygon: Point[];
  holes?: Point[][];
  /** Altura pareja, la que cambia a lo largo de una línea, o la de cada vértice (el contorno y después cada hueco). */
  height: number | Slope | number[][];
  /** Una escalera: cuántas contrahuellas reparten el desnivel. */
  steps?: number;
  /** Built without a photo that confirms it. */
  candidate?: boolean;
  surface: SurfaceName;
  /** Dirección propia de su dibujo, si no es la de la zona. */
  heading?: number;
  /** Centro de su dibujo, cuando es de rayos y anillos. */
  center?: Point;
  /** Ladera quebrada: cuánto sube y baja su cara (m). Sus bordes no se mueven. */
  rugged?: number;
  /** De qué es el muro que baja desde sus bordes. */
  wall?: SurfaceName;
  /** Bordillo de su contorno: ancho y cuánto sobresale (una jardinera, el brocal de una pileta). */
  rim?: { width: number; height: number; surface: SurfaceName };
  /** `water`: hasta dónde llega el agua; `height` es el fondo. */
  water?: number;
}

export interface GroundZoneFile {
  /** Hacia dónde corre el dibujo de los pisos (rad, atan2(z, x)): la dirección del paseo. */
  heading: number;
  /** Ni tiendas ni letreros de barrio en la zona ni a menos de tantos metros de ella. */
  quiet?: number;
  levels: GroundLevel[];
  bridges: GroundBridge[];
  /** Río que falta en los datos delante de la zona: ahí el relieve baja al lecho y hay agua. */
  river?: Point[][];
  rails: { id: string; type: string; height: number; line: number[][] }[];
  /** Huellas de los datos que se quitan aunque su centro caiga fuera de los niveles (lo que daba al río). */
  clear?: Point[][];
  /** Donde el relieve de los datos se empareja: a qué alto (m), y en cuántos metros alrededor vuelve al suyo (la cancha de un estadio). */
  even?: { ring: Point[]; height: number; margin: number }[];
  /** No da al río ni lo rodea un paseo: los puentes, muelles y postes de los datos que pasan cerca se quedan. */
  inland?: boolean;
  /** Su borde está a la altura de la vereda (relieve más `pavement.json → raise.height`): ella llega levantada hasta él. */
  flush?: boolean;
  /** Donde no cruzan los cables de la calle, aunque el suelo sea el de los datos. */
  wireless?: Point[][];
  /** Donde no va ningún poste de luz de los datos: la zona pone los suyos. */
  lampless?: Point[][];
  /** Donde la calle no lleva postes con cables, ni de los datos ni por regla, aunque siga siendo calle. */
  poleless?: Point[][];
  /** Casas de los datos que se quedan, apoyadas en este suelo: un punto de adentro, la altura de su base y, si solo espera al edificio de verdad (sin tiendas), 1. Las demás salen. */
  seats?: number[][];
}

/** Un puente o pasarela de la zona: su eje (x, y del tablero, z) y su forma. */
export interface GroundBridge {
  id: string;
  osm?: string;
  form: string;
  width: number;
  rail: string;
  axis: number[][];
}

/** ¿Está el punto dentro del anillo? */
export function inRing(ring: readonly Point[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
