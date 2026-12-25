import type { Glow, MonumentBase } from './monumentParts';

export interface FerrisWheel extends MonumentBase {
  /** Altura del eje y radio de los aros sobre la plataforma (m). */
  hub: number;
  radius: number;
  /** Distancia entre los dos aros. */
  width: number;
  rim: { tube: number; inner: number; innerTube: number };
  truss: { count: number; radius: number };
  hubDisc: { radius: number; thickness: number };
  axle: { radius: number; overhang: number };
  spokes: { count: number; radius: number; twistDeg: number; hubOffset: number };
  crossbar: number;
  legs: { spread: number; depth: number; radius: number; brace: { at: number; radius: number } };
  /** `step`: cuánto sobresale del muelle que la sostiene. */
  deck: { length: number; width: number; thickness: number; step: number; freeboard: number };
  rpm: number;
  cabins: { count: number; size: number[]; corner: number; glass: number[]; lip: number; hanger: number[] };
  colors: { structure: string; cabin: string; glass: string; deck: string; hub: string };
  lights: {
    rim: number;
    spoke: number;
    radial: number;
    size: number;
    minPixels: number;
    maxPixels: number;
    farFalloff: number;
    core: number;
    glow: number;
    depthPull: number;
    intensity: number;
    speed: number;
    waves: number;
    palette: string[];
    /** Cuánto tiñen los LED de noche los aros y rayos donde van montados. */
    spill: number;
    cabinGlow: Glow;
    /**
     * LED del aro que se reflejan en el agua (una muestra pareja, ver reflectedLights) y su
     * intensidad, en las mismas unidades que la de un poste de alumbrado.
     */
    reflect: { count: number; power: number };
  };
}
