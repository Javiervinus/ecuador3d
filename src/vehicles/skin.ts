import * as THREE from 'three/webgpu';
import { sendTextureOnce } from '../render/sendOnce';
import type { Vec3 } from './meshBuilder';
import type { ShellSize } from './shell';

/**
 * Dibujo de cada carrocería (config/vehicles.json → skin): ventanas, faros, parrilla, juntas de las puertas,
 * placa… en metros sobre sus vistas de costado, frente, atrás y arriba. Se pinta una vez al cargar; todos los
 * niveles de detalle leen el mismo, así que un carro no cambia de cara al alejarse.
 *
 * Canales: r = vidrio, g = pieza sin pintura (plástico, cromo, placa), b = luz; a = tono (en la pintura, la
 * sombra de una junta; en el vidrio, lo que se ve adentro; en una pieza, su gris; en una luz, su brillo, y por
 * debajo de `AMBER`, que es la direccional).
 */
export type Ink = 'glass' | 'part' | 'lamp' | 'paint';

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
const VIEWS: View[] = ['side', 'front', 'rear', 'top'];

/** Rectángulo de una vista en la capa: origen (px), píxeles por metro y dónde empieza en metros. */
interface Chart {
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

function layout(size: ShellSize, px: number): Chart[] {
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

function trace(ctx: CanvasRenderingContext2D, points: number[][], round: number, closed: boolean): void {
  ctx.beginPath();
  const n = points.length;
  if (!closed || round <= 0) {
    points.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)));
    if (closed) ctx.closePath();
    return;
  }
  for (let i = 0; i < n; i++) {
    const [p, q, r] = [points[i], points[(i + 1) % n], points[(i + 2) % n]];
    if (i === 0) ctx.moveTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    ctx.arcTo(q[0], q[1], (q[0] + r[0]) / 2, (q[1] + r[1]) / 2, Math.min(round, Math.hypot(q[0] - p[0], q[1] - p[1]) / 2, Math.hypot(r[0] - q[0], r[1] - q[1]) / 2));
    ctx.lineTo((q[0] + r[0]) / 2, (q[1] + r[1]) / 2);
  }
  ctx.closePath();
}

const MASK: Record<Ink, string> = { glass: '#f00', part: '#0f0', lamp: '#00f', paint: '#000' };

/** Pinta las capas de todas las carrocerías en un arreglo de texturas. */
export function paintSkins(skins: { skin: Skin; size: ShellSize }[], px: number, anisotropy: number): THREE.DataArrayTexture {
  const data = new Uint8Array(px * px * 4 * skins.length);
  const canvas = (): CanvasRenderingContext2D => {
    const el = document.createElement('canvas');
    el.width = el.height = px;
    return el.getContext('2d', { willReadFrequently: true })!;
  };
  const [mask, tone, inner] = [canvas(), canvas(), canvas()];
  skins.forEach(({ skin, size }, layer) => {
    for (const [ctx, base] of [[mask, '#000'], [tone, '#fff'], [inner, '#000']] as const) {
      ctx.resetTransform();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, px, px);
    }
    const charts = layout(size, px);
    VIEWS.forEach((view, k) => {
      const c = charts[k];
      for (const ctx of [mask, tone, inner]) {
        ctx.resetTransform();
        ctx.save();
        ctx.beginPath();
        ctx.rect(c.x, c.y, c.w * c.scale, c.h * c.scale);
        ctx.clip();
        ctx.setTransform(c.scale, 0, 0, -c.scale, c.x - c.a * c.scale, c.y + c.b * c.scale);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
      }
      for (const s of skin[view] ?? []) {
        for (const flip of s.both ? [1, -1] : [1]) {
          // Lo de adentro va aparte y solo se lee donde quedó vidrio; una junta no quita la pintura.
          const targets = s.inside ? [inner] : s.ink === 'glass' ? [mask, inner] : s.ink === 'paint' && s.tone < 1 ? [tone] : [mask, tone];
          for (const ctx of targets) {
            const style = ctx === mask ? MASK[s.ink] : `rgb(${[0, 0, 0].fill(Math.round(s.tone * 255)).join()})`;
            ctx.save();
            ctx.scale(flip, 1);
            ctx.fillStyle = ctx.strokeStyle = style;
            if (s.poly) {
              trace(ctx, s.poly, s.round ?? 0, true);
              ctx.fill();
            } else if (s.oval) {
              ctx.beginPath();
              ctx.ellipse(s.oval[0], s.oval[1], s.oval[2], s.oval[3], 0, 0, Math.PI * 2);
              ctx.fill();
            } else if (s.line) {
              trace(ctx, s.line, 0, false);
              ctx.lineWidth = s.width ?? 0.006;
              ctx.stroke();
            }
            ctx.restore();
          }
        }
      }
      for (const ctx of [mask, tone, inner]) ctx.restore();
    });
    const [m, t, n] = [mask, tone, inner].map((ctx) => ctx.getImageData(0, 0, px, px).data);
    const o = layer * px * px * 4;
    for (let i = 0; i < px * px * 4; i += 4) {
      data[o + i] = m[i];
      data[o + i + 1] = m[i + 1];
      data[o + i + 2] = m[i + 2];
      data[o + i + 3] = m[i] > 127 ? n[i] : t[i];
    }
  });
  const texture = new THREE.DataArrayTexture(data, px, px, skins.length);
  texture.name = 'vehicle-skins';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  return texture;
}
