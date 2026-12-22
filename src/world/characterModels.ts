import * as THREE from 'three/webgpu';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { lerp, rand } from './rings';

interface Look {
  /** Toma el color de la instancia (techo, lona, mantel). */
  cloth?: boolean;
  /** Cuánto se enciende de noche. */
  glow?: number;
}

/** Junta piezas de un color en una geometría: color por vértice, qué se tiñe y qué se enciende (`aLook`). */
class Model {
  private readonly parts: THREE.BufferGeometry[] = [];

  add(g: THREE.BufferGeometry, hex: string, x = 0, y = 0, z = 0, { cloth = false, glow = 0 }: Look = {}): this {
    const part = g.index ? g.toNonIndexed() : g;
    part.deleteAttribute('uv');
    part.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = part.getAttribute('position').count;
    part.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, k) => [c.r, c.g, c.b][k % 3]), 3));
    part.setAttribute('aLook', new THREE.BufferAttribute(Float32Array.from({ length: n * 2 }, (_, k) => (k % 2 ? glow : +cloth)), 2));
    this.parts.push(part);
    return this;
  }

  box(w: number, h: number, d: number, hex: string, x: number, y: number, z: number, look?: Look): this {
    return this.add(new THREE.BoxGeometry(w, h, d), hex, x, y, z, look);
  }

  rod(r: number, h: number, hex: string, x: number, y: number, z: number, look?: Look): this {
    return this.add(new THREE.CylinderGeometry(r, r, h, 8), hex, x, y + h / 2, z, look);
  }

  build(): THREE.BufferGeometry {
    return mergeVertices(mergeGeometries(this.parts), 1e-4);
  }
}

const STEEL = '#aeb3b5';
const DARK = '#2a2d30';
const WOOD = '#8a6440';
const CREAM = '#ece6d6';

/** Sombrilla de playa: gajos, uno del color de la instancia y otro claro, con faldón. */
function umbrella(m: Model, radius: number, height: number, x: number, z: number): void {
  const n = 8;
  const rise = 0.36;
  const at = (k: number, r: number, y: number): number[] => [Math.cos((k / n) * Math.PI * 2) * r, y, Math.sin((k / n) * Math.PI * 2) * r];
  for (let k = 0; k < n; k++) {
    const [a, b] = [at(k, radius, 0), at(k + 1, radius, 0)];
    const [c, d] = [at(k, radius * 0.55, rise * 0.62), at(k + 1, radius * 0.55, rise * 0.62)];
    const [e, f] = [at(k, radius, -0.14), at(k + 1, radius, -0.14)];
    const top = [0, rise, 0];
    const faces = [c, top, d, a, c, d, a, d, b, e, a, b, e, b, f];
    const both = [...faces];
    for (let t = 0; t < faces.length; t += 3) both.push(faces[t], faces[t + 2], faces[t + 1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(both.flat(), 3));
    g.computeVertexNormals();
    m.add(g, k % 2 ? CREAM : '#ffffff', x, height, z, { cloth: k % 2 === 0, glow: 0.05 });
  }
  m.rod(0.022, height + rise + 0.05, '#d9d9d4', x, 0, z);
}

function bulb(m: Model, x: number, y: number, z: number): void {
  m.add(new THREE.SphereGeometry(0.045, 8, 6), '#ffe2a8', x, y, z, { glow: 6 });
}

/** Rueda de bicicleta, parada a lo largo de x. */
function wheel(m: Model, r: number, x: number, z: number): void {
  m.add(new THREE.TorusGeometry(r, 0.024, 6, 18), DARK, x, r + 0.02, z);
  m.add(new THREE.CylinderGeometry(0.03, 0.03, 0.06, 8).rotateX(Math.PI / 2), STEEL, x, r + 0.02, z);
  for (let k = 0; k < 4; k++) m.add(new THREE.BoxGeometry(0.012, r * 2, 0.012).rotateZ((k * Math.PI) / 4), STEEL, x, r + 0.02, z);
}

/** Banco de plástico. */
function stool(m: Model, hex: string, x: number, z: number): void {
  m.add(new THREE.CylinderGeometry(0.14, 0.19, 0.42, 4, 1).rotateY(Math.PI / 4), hex, x, 0.21, z);
  m.box(0.29, 0.035, 0.29, hex, x, 0.43, z);
}

/** Un montón de fruta sobre la bandeja: capas de bolas, cada vez menos. */
function pile(m: Model, hex: string[], r: number, cols: number, rows: number, x: number, y: number, z: number, seed: number, squash = 1): void {
  for (let layer = 0; layer < 3; layer++) {
    for (let i = 0; i < cols - layer; i++) {
      for (let j = 0; j < rows - layer; j++) {
        const k = layer * 40 + i * 7 + j;
        const s = lerp(0.88, 1.1, rand(seed, k));
        const g = new THREE.IcosahedronGeometry(r * s, 1);
        g.scale(1, squash, 1);
        g.rotateY(rand(seed, k + 200) * 6);
        const at = (n: number, c: number): number => (c - (n - layer - 1) / 2) * r * 1.86;
        const smooth = mergeVertices((g.deleteAttribute('uv'), g.deleteAttribute('normal'), g), 1e-4);
        smooth.computeVertexNormals();
        m.add(smooth, hex[Math.floor(rand(seed, k + 90) * hex.length)], x + at(cols, i), y + r * squash + layer * r * 1.45 * squash, z + at(rows, j), { glow: 0.07 });
      }
    }
  }
}

/** Carretilla de frutas: bandeja de madera sobre ruedas de bicicleta. +z mira a la calle. */
function fruit(): THREE.BufferGeometry {
  const m = new Model();
  m.box(1.36, 0.06, 0.8, WOOD, 0, 0.72, 0);
  for (const z of [-0.39, 0.39]) m.box(1.4, 0.16, 0.03, '#9a7148', 0, 0.8, z);
  for (const x of [-0.69, 0.69]) m.box(0.03, 0.16, 0.8, '#7d5a38', x, 0.8, 0);
  m.box(1.2, 0.2, 0.05, '#5d6a72', 0, 0.58, 0.3).box(1.2, 0.2, 0.05, '#5d6a72', 0, 0.58, -0.3);
  wheel(m, 0.3, -0.35, 0.44);
  wheel(m, 0.3, -0.35, -0.44);
  m.box(0.05, 0.7, 0.05, WOOD, 0.58, 0.35, 0.32).box(0.05, 0.7, 0.05, WOOD, 0.58, 0.35, -0.32);
  for (const z of [-0.3, 0.3]) m.box(0.34, 0.035, 0.035, STEEL, 0.84, 0.76, z);
  pile(m, ['#d9731f', '#e08a2a'], 0.052, 5, 5, -0.42, 0.75, -0.08, 3);
  pile(m, ['#7d9a3a', '#97ac46', '#b7a63c'], 0.066, 4, 4, 0.02, 0.75, -0.08, 7, 0.9);
  pile(m, ['#b8402c', '#a83226', '#c76a35'], 0.056, 5, 5, 0.44, 0.75, -0.08, 11);
  // Racimos de guineo al frente y una sandía partida.
  for (let k = 0; k < 9; k++) {
    const g = new THREE.CapsuleGeometry(0.022, 0.15, 3, 6).rotateZ(1.25).rotateY((k % 5) * 0.16 - 0.3);
    m.add(g, k % 3 ? '#d8b531' : '#b9b23c', -0.5 + Math.floor(k / 3) * 0.2 + (k % 3) * 0.03, 0.84 + (k % 3) * 0.035, 0.3 + (k % 3) * 0.02, { glow: 0.07 });
  }
  m.add(new THREE.SphereGeometry(0.13, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI), '#2f5a33', 0.42, 0.93, 0.3);
  m.add(new THREE.CircleGeometry(0.125, 14).rotateX(-Math.PI / 2), '#c93f3c', 0.42, 0.932, 0.3, { glow: 0.07 });
  umbrella(m, 0.98, 2.12, 0.05, -0.12);
  bulb(m, 0.05, 1.95, 0.12);
  return m.build();
}

/** Puesto de jugos: mueble de acero con vitrina, frascos y licuadora. */
function juice(): THREE.BufferGeometry {
  const m = new Model();
  m.box(1.24, 0.78, 0.62, '#ffffff', 0, 0.53, 0, { cloth: true });
  m.box(1.3, 0.035, 0.68, STEEL, 0, 0.94, 0);
  m.box(1.26, 0.05, 0.64, DARK, 0, 0.15, 0);
  for (const x of [-0.5, 0.5]) for (const z of [-0.22, 0.22]) m.add(new THREE.CylinderGeometry(0.07, 0.07, 0.04, 10).rotateX(Math.PI / 2), DARK, x, 0.075, z);
  const drinks = ['#d98a24', '#c74f63', '#e4d9a2', '#7a4a2c'];
  drinks.forEach((hex, k) => {
    const x = -0.45 + k * 0.2;
    m.add(new THREE.CylinderGeometry(0.078, 0.07, 0.27, 12), hex, x, 1.1, 0.1, { glow: 0.18 });
    m.add(new THREE.CylinderGeometry(0.081, 0.081, 0.04, 12), '#e9ecec', x, 1.25, 0.1);
  });
  pile(m, ['#d9731f', '#e08a2a'], 0.045, 4, 4, 0.42, 0.96, 0.1, 5);
  m.add(new THREE.CylinderGeometry(0.075, 0.055, 0.2, 10), '#cfd8da', 0.42, 1.12, -0.18).box(0.15, 0.13, 0.15, '#e6e4dd', 0.42, 1.0, -0.18);
  // Vasos apilados.
  for (const x of [-0.42, -0.3]) m.add(new THREE.CylinderGeometry(0.042, 0.032, 0.24, 8), '#f1f1ec', x, 1.08, -0.18);
  // Hielera al lado.
  m.box(0.46, 0.34, 0.34, '#c8342b', 0.92, 0.18, 0.05).box(0.48, 0.05, 0.36, '#f1f1ec', 0.92, 0.37, 0.05);
  umbrella(m, 0.98, 2.14, 0, -0.2);
  bulb(m, 0, 1.97, 0.06);
  return m.build();
}

/** Mesa de encebollado: mantel, olla grande, platos, botellas de ají y bancos, bajo una lona. */
function stew(): THREE.BufferGeometry {
  const m = new Model();
  m.box(1.36, 0.03, 0.72, '#ffffff', 0, 0.76, 0, { cloth: true, glow: 0.03 });
  for (const z of [-0.36, 0.36]) m.box(1.36, 0.24, 0.012, '#ffffff', 0, 0.64, z, { cloth: true });
  for (const x of [-0.68, 0.68]) m.box(0.012, 0.24, 0.72, '#ffffff', x, 0.64, 0, { cloth: true });
  for (const x of [-0.6, 0.6]) for (const z of [-0.29, 0.29]) m.rod(0.016, 0.75, STEEL, x, 0, z);
  m.add(new THREE.CylinderGeometry(0.2, 0.19, 0.3, 16), '#b9bdbe', -0.4, 0.93, 0.08);
  m.add(new THREE.CylinderGeometry(0.21, 0.21, 0.02, 16), '#d0d3d3', -0.4, 1.09, 0.08);
  m.add(new THREE.SphereGeometry(0.03, 8, 6), DARK, -0.4, 1.12, 0.08);
  for (const [x, z] of [[0, -0.2], [0.27, 0.1], [0.5, -0.18]]) {
    m.add(new THREE.CylinderGeometry(0.105, 0.06, 0.05, 14), '#f3f1ea', x, 0.8, z, { glow: 0.1 });
    m.add(new THREE.CircleGeometry(0.085, 12).rotateX(-Math.PI / 2), '#c07a3a', x, 0.826, z, { glow: 0.1 });
  }
  [['#b8221c', 0.02], ['#d9a52a', 0.1], ['#3f7a3a', 0.18]].forEach(([hex, x]) => m.add(new THREE.CylinderGeometry(0.02, 0.03, 0.17, 8), hex as string, (x as number) - 0.02, 0.86, 0.2));
  // Funda de chifles y pan.
  m.box(0.24, 0.12, 0.17, '#d8b45a', 0.52, 0.83, 0.2);
  stool(m, '#b8221c', -0.35, -0.62);
  stool(m, '#1f5fa8', 0.15, -0.64);
  stool(m, '#b8221c', 0.95, -0.1);
  // Lona inclinada con cuatro tubos.
  for (const x of [-0.82, 0.82]) for (const z of [-0.5, 0.5]) m.rod(0.018, z > 0 ? 2.2 : 2.02, '#c9cbc9', x, 0, z);
  m.add(new THREE.BoxGeometry(1.86, 0.02, 1.22).rotateX(-0.18), '#ffffff', 0, 2.12, 0, { cloth: true, glow: 0.05 });
  m.box(1.86, 0.15, 0.012, '#ffffff', 0, 2.13, 0.6, { cloth: true });
  bulb(m, 0, 1.92, 0);
  return m.build();
}

/** Puesto de chips y accesorios: panel lleno de fundas de colores, mesita y banco. */
function chips(): THREE.BufferGeometry {
  const m = new Model();
  m.box(0.74, 0.03, 0.42, '#e8e6df', 0, 0.78, 0.04);
  for (const x of [-0.33, 0.33]) for (const z of [-0.13, 0.21]) m.rod(0.014, 0.77, STEEL, x, 0, z);
  m.box(0.74, 0.5, 0.012, '#ffffff', 0, 0.53, 0.25, { cloth: true });
  m.box(0.78, 0.92, 0.025, '#d7d4c9', 0, 1.27, 0.22);
  const colors = ['#c8342b', '#1f5fa8', '#e3a21a', '#2f7d4a', '#1a1b1e', '#c98aa0', '#e8e6df', '#5b4a8c'];
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 5; j++) {
      if (rand(i * 9 + j, 4) < 0.08) continue;
      m.box(0.085, 0.14, 0.022, colors[Math.floor(rand(i * 13 + j, 2) * colors.length)], -0.3 + i * 0.12, 0.92 + j * 0.172, 0.2, { glow: 0.07 });
    }
  }
  for (let k = 0; k < 8; k++) m.box(0.06, 0.012, 0.11, colors[k], -0.29 + k * 0.083, 0.802, -0.03 + (k % 2) * 0.09, { glow: 0.07 });
  stool(m, '#2f7d4a', 0.62, 0);
  umbrella(m, 0.8, 2.08, 0, -0.02);
  bulb(m, 0, 1.9, -0.1);
  return m.build();
}

/** Paradero: techo inclinado, dos columnas atrás, banca, panel y vidrio opaco. +z mira a la calle. */
function shelter(length: number): THREE.BufferGeometry {
  const m = new Model();
  const half = length / 2;
  const back = -0.52;
  for (const x of [-half + 0.25, 0, half - 0.25]) {
    m.add(new THREE.BoxGeometry(0.09, 2.5, 0.09), '#5f676c', x, 1.25, back);
    m.add(new THREE.BoxGeometry(0.06, 0.09, 1.3).rotateX(-0.09), '#5f676c', x, 2.47, 0.06);
  }
  m.add(new THREE.BoxGeometry(length, 0.05, 1.5).rotateX(-0.09), '#ffffff', 0, 2.55, 0.08, { cloth: true });
  m.box(length, 0.17, 0.05, '#ffffff', 0, 2.6, 0.82, { cloth: true });
  m.box(length - 0.1, 0.05, 0.05, '#5f676c', 0, 2.42, -0.6);
  // Respaldo: hojas de policarbonato gastado, con su marco.
  for (const x of [-half * 0.5, half * 0.5]) {
    m.box(half - 0.36, 1.25, 0.02, '#8ea3ab', x, 1.42, back, { glow: 0.04 });
    for (const y of [0.78, 2.06]) m.box(half - 0.3, 0.05, 0.05, '#5f676c', x, y, back);
  }
  // Banca de listones de hormigón y tubo.
  for (let k = 0; k < 3; k++) m.box(length * 0.62, 0.045, 0.1, '#9c968b', -0.25, 0.46, -0.32 + k * 0.125);
  for (const x of [-length * 0.28 - 0.25, length * 0.28 - 0.25]) m.box(0.07, 0.44, 0.34, '#5f676c', x, 0.22, -0.2);
  // Panel del extremo, por donde llega el bus: ahí va un cartel.
  m.box(0.09, 1.72, 1.06, '#4c5358', half - 0.06, 1.18, -0.02);
  m.add(new THREE.BoxGeometry(0.5, 0.03, 0.14), '#f4f1e6', 0, 2.44, 0.05, { glow: 2.2 });
  return m.build();
}

/** Tubo de señal de 1 m: la instancia lo estira. */
function pole(): THREE.BufferGeometry {
  return new Model().add(new THREE.CylinderGeometry(0.028, 0.028, 1, 8), '#8f9496', 0, 0.5, 0).build();
}

export const MODELS = ['shelter', 'fruit', 'juice', 'stew', 'chips', 'pole'] as const;
export type ModelName = (typeof MODELS)[number];

export function characterModels(shelterLength: number): Record<ModelName, THREE.BufferGeometry> {
  return { shelter: shelter(shelterLength), fruit: fruit(), juice: juice(), stew: stew(), chips: chips(), pole: pole() };
}

/** Lámina de un metro: por delante el dibujo del atlas, por detrás la chapa (`aBack`). */
export function plateGeometry(): THREE.BufferGeometry {
  const front = new THREE.PlaneGeometry(1, 1);
  const back = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI);
  front.setAttribute('aBack', new THREE.BufferAttribute(new Float32Array(4), 1));
  back.setAttribute('aBack', new THREE.BufferAttribute(new Float32Array(4).fill(1), 1));
  const uv = back.getAttribute('uv');
  for (let k = 0; k < 4; k++) uv.setX(k, 1 - uv.getX(k));
  return mergeGeometries([front, back]);
}
