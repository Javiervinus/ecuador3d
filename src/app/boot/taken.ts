import overheadWiresConfig from '../../../config/overhead-wires.json';
import type { AvenueWalls } from '../../world/avenueWalls';
import type { Bridges } from '../../world/bridges';
import type { Grounds } from '../../world/grounds/grounds';
import type { Heightmap } from '../../world/heightmap';
import type { Monuments } from '../../world/monuments';

interface Parts {
  heightmap: Heightmap;
  bridges: Bridges | null;
  monuments: Monuments;
  grounds: Grounds;
  avenueWalls: AvenueWalls;
}

/** Hasta esta altura sobre el suelo, lo que hay debajo de un puente está ocupado (m). */
const UNDER_BRIDGE = 8;

/** Qué sitios ocupa algo hecho a mano: ahí no va nada de lo que se reparte por las calles. */
export class Taken {
  constructor(private readonly parts: Parts) {}

  /** Hay un puente encima. */
  readonly bridged = (x: number, z: number): boolean => this.under(x, z, this.parts.heightmap.sample(x, z) + UNDER_BRIDGE);

  /** Un lugar modelado (con su propio mobiliario) o un puente. */
  readonly modeled = (x: number, z: number): boolean => this.place(x, z) || this.bridged(x, z);

  /** Donde un árbol de alto `top` se metería en algo. */
  readonly treeless = (x: number, z: number, top: number): boolean => this.under(x, z, top) || this.place(x, z) || this.parts.avenueWalls.on(x, z);

  /** Donde no van postes. */
  readonly poleless = (x: number, z: number): boolean => this.parts.grounds.poleless(x, z) || this.parts.avenueWalls.wireless(x, z);

  /** Donde no cruza ningún cable. */
  readonly wireless = (x: number, z: number): boolean =>
    this.parts.grounds.wireless(x, z) || this.parts.avenueWalls.wireless(x, z) || overheadWiresConfig.bare.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r);

  private under(x: number, z: number, top: number): boolean {
    const { bridges } = this.parts;
    return bridges ? bridges.deckAt(x, z, top) > -Infinity : false;
  }

  private place(x: number, z: number): boolean {
    const { monuments, grounds } = this.parts;
    return monuments.occupied(x, z) || monuments.cleared(x, z) || grounds.taken(x, z);
  }
}
