import * as THREE from 'three/webgpu';
import { nightLight } from '../../render/nightLight';
import { type SignFace, SignAtlas, type SignAtlasConfig } from '../../render/signAtlas';
import { type Surface, SurfaceMaterial } from '../../render/surfaceMaterial';
import { tsl } from '../../render/tsl';
import type { Heightmap } from '../heightmap';

/** Un letrero verde de tránsito: sus renglones de arriba abajo, con qué parte del alto ocupa cada uno. */
export interface Board {
  /** Va si este túnel está abierto (los de los pasos a desnivel, world/overheadBoards.ts, no llevan). */
  tunnel?: string;
  /** Pie del poste (o el punto de la calle bajo su centro) y hacia dónde mira quien lo lee, en grados desde el norte. */
  at: number[];
  heading: number;
  /** Alto del borde de abajo sobre ese punto (m), o altura del mundo con `level`. */
  height: number;
  level?: number;
  size: number[];
  /** Metros del poste al centro del letrero (0 = colgado, sin poste). */
  arm: number;
  /** Dos postes propios, a cuántos metros del centro del letrero. */
  legs?: number[];
  /** Va en un pórtico de celosía: sus patas, en metros a la derecha del centro. */
  truss?: number[];
  /** Un renglón con varios textos los reparte en columnas, iguales o con los anchos relativos de `across`. */
  lines: { text: string | string[]; share: number; across?: number[]; /** Fondo y letras, si no son los de todos (el amarillo de «SOLO SALIDA»). */ colors?: string[] }[];
}
export interface BoardStyle {
  background: string;
  color: string;
  border: number;
  post: string;
  radius: number;
  /** La celosía de un pórtico: alto, fondo, paso de sus diagonales y radio de sus tubos (m). */
  truss?: { tall: number; deep: number; step: number; tube: number };
}

/** Las flechas de un renglón, por su signo: hacia dónde apuntan, en grados a la derecha de arriba. Se dibujan con su forma, no con la letra. */
const ARROWS: Record<string, number> = { '↑': 0, '↗': 45, '→': 90, '↘': 135, '↓': 180, '↙': 225, '←': 270, '↖': 315 };
/** Una flecha de señal que apunta hacia arriba, en una caja de 1 × 1 centrada: dos triángulos del cuerpo y uno de la punta. */
const ARROW: readonly number[] = [-0.13, -0.5, 0.13, -0.5, 0.13, 0.08, -0.13, -0.5, 0.13, 0.08, -0.13, 0.08, -0.46, 0.02, 0.46, 0.02, 0, 0.5];

const _along = new THREE.Vector3();
const _across = new THREE.Vector3();
const _other = new THREE.Vector3();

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
  // El color de las letras y su misma luz de noche: el centro de una letra que llena su lugar.
  const ink = (color = style.color): SignFace => ({ text: 'I', size: [0.3, 0.3], background: color, color, fill: 3 });
  /** Los textos de un renglón, de izquierda a derecha. */
  const faces = (b: Board, k: number): SignFace[] => {
    const { text, share, across, colors: [background, color] = [style.background, style.color] } = b.lines[k];
    const texts = [text].flat();
    const parts = texts.map((_, i) => across?.[i] ?? 1);
    const unit = (b.size[0] - style.border * 2) / parts.reduce((a, c) => a + c);
    const tall = (b.size[1] - style.border * 2) * share;
    return texts.map((text, i) => ({ text: text in ARROWS ? '' : text, size: [parts[i] * unit, tall], background, color, depth: 0.1, fill: 0.68 }));
  };
  const signs = new SignAtlas([plain(style.post), plain(style.color), ...boards.flatMap((b) => b.lines.flatMap(({ colors }, k) => [ink(colors?.[1]), ...faces(b, k)]))], atlas);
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
    /** Una flecha de alto `tall` con centro en (r, y), del color de las letras. */
    const arrow = (r: number, y: number, tall: number, degrees: number, color?: string): void => {
      const [u0, v0, u1, v1] = signs.rect(ink(color));
      const [c, s] = [Math.cos(THREE.MathUtils.degToRad(degrees)) * tall, Math.sin(THREE.MathUtils.degToRad(degrees)) * tall];
      for (let k = 0; k < ARROW.length; k += 2) {
        index.push(position.length / 3);
        put(r + ARROW[k] * c + ARROW[k + 1] * s, y - ARROW[k] * s + ARROW[k + 1] * c, -0.014, [0, 0, -1], (u0 + u1) / 2, (v0 + v1) / 2);
      }
    };
    const [w, h] = b.size;
    const center = -b.arm;
    const [l, r] = [center - w / 2, center + w / 2];
    panel(l, r, 0, h, 0, plain(style.color));
    panel(l, r, 0, h, 0.03, plain(style.post), true);
    let top = h - style.border;
    b.lines.forEach((line, k) => {
      const tall = (h - style.border * 2) * line.share;
      let from = l + style.border;
      faces(b, k).forEach((sign, i) => {
        const wide = sign.size[0];
        panel(from, from + wide, top - tall, top, -0.012, sign);
        const degrees = ARROWS[[line.text].flat()[i]];
        if (degrees !== undefined) arrow(from + wide / 2, top - tall / 2, tall * 0.84, degrees, line.colors?.[1]);
        from += wide;
      });
      top -= tall;
    });
    const [u0, v0, u1, v1] = signs.rect(plain(style.post));
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    /** Un caño recto entre dos puntos (r, y, d), de `sides` caras. */
    const pipe = (from: readonly number[], to: readonly number[], radius: number, sides = 8): void => {
      const i = position.length / 3;
      const along = _along.set(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
      const across = _across.set(0, 0, 1).cross(along).normalize();
      const other = _other.copy(along).cross(across);
      for (let k = 0; k <= sides; k++) {
        const [c, s] = [Math.cos((k * 2 * Math.PI) / sides), Math.sin((k * 2 * Math.PI) / sides)];
        const n = [across.x * c + other.x * s, across.y * c + other.y * s, across.z * c + other.z * s];
        for (const end of [from, to]) put(end[0] + n[0] * radius, end[1] + n[1] * radius, end[2] + n[2] * radius, n, u, v);
      }
      // (r, y, d) es un sistema de mano izquierda: las caras van al revés que en uno de mano derecha.
      for (let k = 0; k < sides; k++) {
        const j = i + k * 2;
        index.push(j, j + 1, j + 2, j + 2, j + 1, j + 3);
      }
    };
    const foot = -b.height - 0.3;
    if (b.arm) {
      pipe([0, foot, 0.15], [0, h * 0.85, 0.15], style.radius);
      for (const y of [h * 0.25, h * 0.85]) pipe([center, y, 0.15], [0, y, 0.15], style.radius * 0.6);
    }
    for (const r of b.legs ?? []) pipe([r, foot, 0.1], [r, h * 0.9, 0.1], style.radius * 0.6);
    if (b.truss && style.truss) {
      const { tall, deep, step, tube } = style.truss;
      const [low, high, near, far] = [(h - tall) / 2, (h + tall) / 2, 0.12, 0.12 + deep];
      const [left, right] = [Math.min(...b.truss), Math.max(...b.truss)];
      for (const y of [low, high]) for (const d of [near, far]) pipe([left, y, d], [right, y, d], tube, 5);
      const bays = Math.max(2, Math.round((right - left) / step));
      const at = (k: number): number => left + ((right - left) * k) / bays;
      for (const d of [near, far]) for (let k = 0; k < bays; k++) pipe([at(k), k % 2 ? high : low, d], [at(k + 1), k % 2 ? low : high, d], tube * 0.7, 4);
      // Cada pata: cuatro montantes y sus diagonales, por delante y por los costados.
      for (const side of b.truss) {
        const inner = side === right ? side - deep : side + deep;
        for (const r of [side, inner]) for (const d of [near, far]) pipe([r, foot, d], [r, high, d], tube, 5);
        const rungs = Math.max(2, Math.round((low - foot) / deep));
        for (let k = 0; k < rungs; k++) {
          const [y0, y1] = [foot + ((low - foot) * k) / rungs, foot + ((low - foot) * (k + 1)) / rungs];
          pipe([k % 2 ? inner : side, y0, near], [k % 2 ? side : inner, y1, near], tube * 0.7, 4);
          pipe([side, y0, k % 2 ? far : near], [side, y1, k % 2 ? near : far], tube * 0.7, 4);
        }
      }
    }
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
