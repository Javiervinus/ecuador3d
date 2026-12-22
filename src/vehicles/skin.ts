import type { Vec3 } from './meshBuilder';
import type { ShellSize } from './shell';

/**
 * Dibujo de cada carrocería (config/vehicles.json → skin): ventanas, faros, parrilla, juntas de las puertas,
 * placa… en metros sobre sus vistas de costado, frente, atrás y arriba. Lo pinta `npm run vehicles` en un solo
 * archivo comprimido; todos los niveles de detalle leen el mismo: un carro no cambia de cara al alejarse.
 *
 * Canales: r = vidrio, g = pieza sin pintura (plástico, cromo, placa), b = luz; a = tono (en la pintura, la
 * sombra de una junta; en el vidrio, lo que se ve adentro; en una pieza, su gris; en una luz, su brillo, y por
 * debajo de `AMBER`, que es la direccional).
 */
export type Ink = 'glass' | 'part' | 'lamp' | 'paint';

/** Tono bajo el cual una luz es direccional (el material hace el paso entre 0,28 y 0,36). */
export const AMBER = 0.32;

export interface Stroke {
  ink: Ink;
  tone: number;
  /** Polígono o línea [[a, b], …]: a = a lo largo (costado y arriba) o al costado (frente y atrás). */
  poly?: number[][];
  line?: number[][];
  width?: number;
  /** Elipse [a, b, radio a, radio b]. */
  oval?: number[];
  round?: number;
  /** También del otro lado (a → −a). */
  both?: boolean;
  /** Solo dentro de lo ya pintado como vidrio (asientos, volante, conductor). */
  inside?: boolean;
}

export type View = 'side' | 'front' | 'rear' | 'top';
export type Skin = Partial<Record<View, Stroke[]>>;
export const VIEWS: View[] = ['side', 'front', 'rear', 'top'];

/** Rectángulo de una vista en la capa: origen (px), píxeles por metro y dónde empieza en metros. */
export interface Chart {
  x: number;
  y: number;
  scale: number;
  a: number;
  b: number;
  w: number;
  h: number;
}

const PAD = 0.04;
const GAP = 4;

export function layout(size: ShellSize, px: number): Chart[] {
  const [L, W, H] = [size.length + 2 * PAD, size.width + 2 * PAD, size.height + 2 * PAD];
  const side = Math.min(px / L, (px * 0.45) / H);
  const sideRows = Math.ceil(H * side) + GAP;
  const wide = (px / 2 - GAP) / W;
  const face = Math.min(wide, ((px - sideRows) * 0.78) / H);
  const faceRows = Math.ceil(H * face) + GAP;
  const top = Math.min((px - sideRows - faceRows) / W, px / L);
  const chart = (x: number, y: number, scale: number, a: number, b: number, w: number, h: number): Chart => ({ x, y, scale, a, b, w, h });
  return [
    chart(0, 0, side, -L / 2, H - PAD, L, H),
    chart(0, sideRows, face, -W / 2, H - PAD, W, H),
    chart(px / 2, sideRows, face, -W / 2, H - PAD, W, H),
    chart(0, sideRows + faceRows, top, -L / 2, W / 2, L, W),
  ];
}

/** Pasa de un punto de la carrocería a su lugar en el dibujo. */
export function texelOf(size: ShellSize, layer: number, px: number): (chart: number, p: Vec3) => readonly [number, number, number] {
  const charts = layout(size, px);
  return (k, p) => {
    const c = charts[k];
    const a = k === 0 || k === 3 ? p[0] : p[2];
    const b = k === 3 ? p[2] : p[1];
    return [(c.x + (a - c.a) * c.scale) / px, (c.y + (c.b - b) * c.scale) / px, layer];
  };
}
