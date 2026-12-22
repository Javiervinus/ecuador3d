import * as THREE from 'three/webgpu';
import { nightLight } from '../../render/nightLight';
import { type SignFace, SignAtlas, type SignAtlasConfig } from '../../render/signAtlas';
import { type Surface, SurfaceMaterial } from '../../render/surfaceMaterial';
import { tsl } from '../../render/tsl';
import type { Heightmap } from '../heightmap';

/** Un letrero verde de tránsito: sus renglones de arriba abajo, con qué parte del alto ocupa cada uno. */
export interface Board {
  /** Va si este túnel está abierto. */
  tunnel: string;
  /** Pie del poste (o el punto de la calle bajo su centro) y hacia dónde mira quien lo lee, en grados desde el norte. */
  at: number[];
  heading: number;
  /** Alto del borde de abajo sobre ese punto (m), o altura del mundo con `level`. */
  height: number;
  level?: number;
  size: number[];
  /** Metros del poste al centro del letrero (0 = colgado, sin poste). */
  arm: number;
  lines: { text: string; share: number }[];
}
export interface BoardStyle {
  background: string;
  color: string;
  border: number;
  post: string;
  radius: number;
}

class BoardMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'BoardMaterial';
  }

  constructor(map: THREE.Texture) {
    super({ map, roughness: 0.7, metalness: 0 });
  }

  protected surface(): Surface {
    const texel = tsl.texture(this.map, tsl.uv());
    return { emissive: texel.rgb.mul(texel.a).mul(nightLight.uLightsOn).mul(0.5) };
  }
}

/** Todos los letreros de los túneles en una malla: el poste y el borde salen de lugares lisos del mismo atlas. */
export function buildBoards(boards: readonly Board[], style: BoardStyle, atlas: SignAtlasConfig, heightmap: Heightmap): THREE.Mesh | null {
  if (!boards.length) return null;
  const plain = (color: string): SignFace => ({ text: '', size: [0.3, 0.3], background: color, color, depth: 0 });
  const face = (b: Board, k: number): SignFace => ({ text: b.lines[k].text, size: [b.size[0] - style.border * 2, (b.size[1] - style.border * 2) * b.lines[k].share], background: style.background, color: style.color, depth: 0.1, fill: 0.68 });
  const signs = new SignAtlas([plain(style.post), plain(style.color), ...boards.flatMap((b) => b.lines.map((_, k) => face(b, k)))], atlas);
  const [position, normal, uv, index]: number[][] = [[], [], [], []];

  for (const b of boards) {
    const turn = THREE.MathUtils.degToRad(b.heading);
    // Hacia adelante de quien lee, y hacia su derecha.
    const [fx, fz] = [Math.sin(turn), -Math.cos(turn)];
    const [rx, rz] = [-fz, fx];
    const [x, z] = b.at;
    const base = b.level ?? heightmap.relief(x, z) + b.height;
    /** Punto a `r` m a la derecha del poste, `y` m sobre el borde de abajo y `d` m más allá. */
    const put = (r: number, y: number, d: number, n: readonly number[], u: number, v: number): void => {
      position.push(x + rx * r + fx * d, base + y, z + rz * r + fz * d);
      normal.push(rx * n[0] + fx * n[2], n[1], rz * n[0] + fz * n[2]);
      uv.push(u, v);
    };
    const panel = (r0: number, r1: number, y0: number, y1: number, d: number, sign: SignFace, back = false): void => {
      const [u0, v0, u1, v1] = signs.rect(sign);
      const i = position.length / 3;
      const n = [0, 0, back ? 1 : -1];
      put(r0, y0, d, n, u0, v0);
      put(r1, y0, d, n, u1, v0);
      put(r1, y1, d, n, u1, v1);
      put(r0, y1, d, n, u0, v1);
      index.push(...(back ? [i, i + 2, i + 1, i, i + 3, i + 2] : [i, i + 1, i + 2, i, i + 2, i + 3]));
    };
    const [w, h] = b.size;
    const center = -b.arm;
    const [l, r] = [center - w / 2, center + w / 2];
    panel(l, r, 0, h, 0, plain(style.color));
    panel(l, r, 0, h, 0.03, plain(style.post), true);
    let top = h - style.border;
    b.lines.forEach((line, k) => {
      const tall = (h - style.border * 2) * line.share;
      panel(l + style.border, r - style.border, top - tall, top, -0.012, face(b, k));
      top -= tall;
    });
    if (!b.arm) continue;
    // Poste y dos brazos, de caño de ocho caras.
    const [u0, v0, u1, v1] = signs.rect(plain(style.post));
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    const pipe = (r0: number, y0: number, r1: number, y1: number): void => {
      const i = position.length / 3;
      const up = r0 === r1;
      for (let k = 0; k <= 8; k++) {
        const [c, s] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
        const n = up ? [c, 0, s] : [0, c, s];
        const off = style.radius * (up ? 1 : 0.6);
        for (const [pr, py] of [[r0, y0], [r1, y1]]) put(pr + n[0] * off, py + n[1] * off, 0.15 + n[2] * off, n, u, v);
      }
      for (let k = 0; k < 8; k++) {
        const j = i + k * 2;
        index.push(...(up ? [j, j + 2, j + 1, j + 2, j + 3, j + 1] : [j, j + 1, j + 2, j + 2, j + 1, j + 3]));
      }
    };
    pipe(0, -b.height - 0.3, 0, h * 0.85);
    for (const y of [h * 0.25, h * 0.85]) pipe(center, y, 0, y);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, new BoardMaterial(signs.texture));
  mesh.name = 'tunnel-signs';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
