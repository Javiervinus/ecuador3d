import config from '../../config/vehicles.json';

/**
 * Qué vehículos abundan en cada parte de la ciudad (config/vehicles.json → zones; es un supuesto, no una
 * medida). Cada zona multiplica el peso de algunos tipos cerca de su centro y se funde con el resto.
 */
export class ZoneMix {
  private readonly weights: Float32Array;

  constructor(private readonly names: readonly string[]) {
    this.weights = new Float32Array(names.length);
  }

  /** Multiplicador de cada tipo en (x, z). El arreglo se reusa en la próxima llamada. */
  at(x: number, z: number): Float32Array {
    this.weights.fill(1);
    for (const zone of config.zones.areas) {
      const t = Math.min(Math.max((Math.hypot(x - zone.center[0], z - zone.center[1]) - zone.radius) / zone.fade, 0), 1);
      const share = 1 - t * t * (3 - 2 * t);
      if (share <= 0) continue;
      const mix = zone.mix as unknown as Record<string, number>;
      this.names.forEach((name, k) => {
        if (name in mix) this.weights[k] *= 1 + (mix[name] - 1) * share;
      });
    }
    return this.weights;
  }

  /** Los colores que un tipo lleva cerca de (x, z), si ahí van todos parecidos: las tricimotos de un gremio. */
  paint(kind: number, x: number, z: number): readonly string[] | null {
    for (const { center, radius, paint } of config.zones.areas as { center: number[]; radius: number; paint?: Record<string, string[]> }[]) {
      const own = paint?.[this.names[kind]];
      if (own && Math.hypot(x - center[0], z - center[1]) < radius) return own;
    }
    return null;
  }
}
