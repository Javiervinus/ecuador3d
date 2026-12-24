import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { sendTextureOnce } from '../render/sendOnce';
import type { Heightmap } from './heightmap';
import type { Lakes } from './lakes';

type WaterConfig = GameConfig['water'];

/** Altura (m) que cabe en el mapa del fondo, hacia arriba y hacia abajo del agua. */
export const DEPTH_RANGE = 4;

const TAU = Math.PI * 2;
const ANISOTROPY = 8;

/** Azar reproducible en [0, 1) (mulberry32). */
export function randomFrom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dataTexture(data: Uint8Array, width: number, height: number, format: THREE.PixelFormat, repeat: boolean): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height, format);
  texture.wrapS = texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  if (repeat) texture.anisotropy = ANISOTROPY;
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  return texture;
}

const byte = (v: number): number => Math.min(Math.max(Math.round(v * 255), 0), 255);

/**
 * Oleaje corto de viento, que se repite sin costura: suma de ondas con un número entero de ciclos por
 * lado, abiertas alrededor del viento (+x). Pendiente (rg, en desviaciones) y su cuadrado (b): con los
 * mipmaps, el cuadrado medio menos la media al cuadrado es el oleaje que ya no cabe en el píxel.
 */
export function rippleMap(w: WaterConfig['waves']): THREE.DataTexture {
  const n = w.texels;
  const random = randomFrom(w.seed);
  const spread = THREE.MathUtils.degToRad(w.spreadDeg);
  const cosine = Float32Array.from({ length: n }, (_, k) => Math.cos((k / n) * TAU));
  const sx = new Float32Array(n * n);
  const sz = new Float32Array(n * n);
  for (let k = 0; k < w.count; k++) {
    const cycles = w.cycles[0] * (w.cycles[1] / w.cycles[0]) ** ((k + random()) / w.count);
    const angle = (random() + random() + random() - 1.5) * 2 * spread;
    const kx = Math.round(Math.cos(angle) * cycles);
    const kz = Math.round(Math.sin(angle) * cycles);
    const size = Math.hypot(kx, kz);
    if (!size) continue;
    const amplitude = (size / w.cycles[0]) ** -w.tilt * (0.5 + random());
    const ax = (kx / size) * amplitude;
    const az = (kz / size) * amplitude;
    const phase = Math.floor(random() * n);
    // El lugar en `cosine` avanza `right` por columna y `down` por fila, dando la vuelta en n.
    const right = ((kx % n) + n) % n;
    const down = ((kz % n) + n) % n;
    for (let j = 0, at = 0, first = phase; j < n; j++) {
      for (let i = 0, k = first; i < n; i++, at++) {
        const c = cosine[k];
        sx[at] += ax * c;
        sz[at] += az * c;
        k += right;
        if (k >= n) k -= n;
      }
      first += down;
      if (first >= n) first -= n;
    }
  }
  let total = 0;
  for (let at = 0; at < n * n; at++) total += sx[at] ** 2 + sz[at] ** 2;
  const unit = 1 / Math.sqrt(total / (n * n));
  const data = new Uint8Array(n * n * 4);
  for (let at = 0; at < n * n; at++) {
    const x = (sx[at] * unit) / w.range;
    const z = (sz[at] * unit) / w.range;
    data[at * 4] = byte(x * 0.5 + 0.5);
    data[at * 4 + 1] = byte(z * 0.5 + 0.5);
    data[at * 4 + 2] = byte(x * x + z * z);
    data[at * 4 + 3] = 255;
  }
  return dataTexture(data, n, n, THREE.RGBAFormat, true);
}

/**
 * Manchas sin costura: dos ruidos de varias escalas (r, g), burbujas de espuma (b) y líneas finas donde
 * el primero cruza su mitad (a).
 */
export function noiseMap(cfg: WaterConfig['noise']): THREE.DataTexture {
  const n = cfg.texels;
  const random = randomFrom(cfg.seed);
  const fractal = (): Float32Array => {
    const out = new Float32Array(n * n);
    let weight = 1;
    for (const period of cfg.periods) {
      const grid = Float32Array.from({ length: period * period }, () => random() - 0.5);
      const at = (i: number, j: number): number => grid[(j % period) * period + (i % period)];
      for (let j = 0; j < n; j++) {
        const y = (j / n) * period;
        const j0 = Math.floor(y);
        const v = (y - j0) ** 2 * (3 - 2 * (y - j0));
        for (let i = 0; i < n; i++) {
          const x = (i / n) * period;
          const i0 = Math.floor(x);
          const u = (x - i0) ** 2 * (3 - 2 * (x - i0));
          const a = at(i0, j0) + (at(i0 + 1, j0) - at(i0, j0)) * u;
          const b = at(i0, j0 + 1) + (at(i0 + 1, j0 + 1) - at(i0, j0 + 1)) * u;
          out[j * n + i] += (a + (b - a) * v) * weight;
        }
      }
      weight *= cfg.falloff;
    }
    // De 0 a 1 con la misma cantidad de cada valor: los umbrales de la config son partes del área.
    const order = Array.from(out.keys()).sort((a, b) => out[a] - out[b]);
    order.forEach((at, k) => (out[at] = k / (n * n)));
    return out;
  };
  const first = fractal();
  const second = fractal();
  // Burbujas: distancia al punto más cercano de una grilla torcida.
  const cells = cfg.bubbles;
  const points = Float32Array.from({ length: cells * cells * 2 }, () => random());
  const data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const at = j * n + i;
      const x = (i / n) * cells;
      const y = (j / n) * cells;
      let near = 4;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const ci = Math.floor(x) + di;
          const cj = Math.floor(y) + dj;
          const p = (((cj + cells) % cells) * cells + ((ci + cells) % cells)) * 2;
          near = Math.min(near, (ci + points[p] - x) ** 2 + (cj + points[p + 1] - y) ** 2);
        }
      }
      data[at * 4] = byte(first[at]);
      data[at * 4 + 1] = byte(second[at]);
      data[at * 4 + 2] = byte(1 - Math.sqrt(near));
      data[at * 4 + 3] = byte(Math.exp(-(((first[at] - 0.5) / cfg.lines) ** 2)));
    }
  }
  return dataTexture(data, n, n, THREE.RGBAFormat, true);
}

/** Lechuguines de una baldosa que se repite: cuánto cubren (textura) y sus matas (x, z, giro, tamaño). */
export interface Rafts {
  cover: THREE.DataTexture;
  plants: Float32Array;
}

/**
 * Balsas de lechuguín: cadenas de matas redondas estiradas con la corriente, muchas chicas y pocas
 * grandes, y matas sueltas. La textura las pinta en el agua y las mismas matas se levantan de cerca.
 */
export function hyacinthRafts(h: WaterConfig['hyacinth'], flow: readonly number[]): Rafts {
  const random = randomFrom(h.seed);
  const n = h.texels;
  const texel = h.tile / n;
  const length = Math.hypot(flow[0], flow[1]) || 1;
  const [fx, fz] = [flow[0] / length, flow[1] / length];
  const cover = new Uint8Array(n * n);
  const plants: number[] = [];
  const wrap = (v: number, size: number): number => ((v % size) + size) % size;
  const disc = (x: number, z: number, r: number): void => {
    const lobe = random() * TAU;
    const reach = Math.ceil((r * 1.3) / texel) + 1;
    const ci = Math.floor(x / texel);
    const cj = Math.floor(z / texel);
    for (let j = cj - reach; j <= cj + reach; j++) {
      for (let i = ci - reach; i <= ci + reach; i++) {
        const dx = (i + 0.5) * texel - x;
        const dz = (j + 0.5) * texel - z;
        const a = Math.atan2(dz, dx);
        const edge = r * (1 + 0.16 * Math.sin(a * 3 + lobe) + 0.1 * Math.sin(a * 7 - lobe * 2));
        const at = wrap(j, n) * n + wrap(i, n);
        cover[at] = Math.max(cover[at], byte((edge - Math.hypot(dx, dz)) / texel + 0.5));
      }
    }
    const count = Math.max(1, Math.round(Math.PI * r * r * h.plants.perSquareMeter));
    for (let k = 0; k < count; k++) {
      const a = random() * TAU;
      const d = Math.sqrt(random()) * r;
      const [low, high] = h.plants.scale;
      // Más bajas hacia el borde.
      plants.push(wrap(x + Math.cos(a) * d, h.tile), wrap(z + Math.sin(a) * d, h.tile), random() * TAU, (low + (high - low) * random()) * (1 - 0.35 * (d / r) ** 2));
    }
  };
  const radius = (): number => h.disc[0] + (h.disc[1] - h.disc[0]) * random() ** 1.6;
  for (let k = 0; k < h.rafts; k++) {
    const size = h.raftLength[0] + (h.raftLength[1] - h.raftLength[0]) * random() ** h.raftPower;
    const width = size / h.raftAspect / (0.7 + random());
    const x = random() * h.tile;
    const z = random() * h.tile;
    const bend = (random() - 0.5) * size * 0.35;
    const wave = random() * TAU;
    const count = Math.ceil(size * h.discsPerMeter);
    for (let i = 0; i < count; i++) {
      const t = (random() + random()) - 1;
      const across = (random() + random() - 1) * width * (1 - Math.abs(t)) + bend * (t * t - 0.3) + Math.sin(t * 5 + wave) * width * 0.4;
      const along = t * size * 0.5;
      disc(x + fx * along - fz * across, z + fz * along + fx * across, radius() * (1 - 0.5 * Math.abs(t)));
    }
  }
  for (let k = 0; k < h.loose; k++) disc(random() * h.tile, random() * h.tile, h.disc[0] * (0.6 + random()));
  return { cover: dataTexture(cover, n, n, THREE.RedFormat, true), plants: Float32Array.from(plants) };
}

/** El fondo del río: textura y el rectángulo del mundo que cubre (origen y lado de cada texel). */
export interface RiverBed {
  texture: THREE.DataTexture;
  origin: THREE.Vector2;
  spacing: number;
}

/**
 * Altura del suelo respecto al agua (r: 0…1 = ±DEPTH_RANGE m) y por dónde pueden derivar los
 * lechuguines (g): solo agua dulce, honda y lejos de pilas, torres y plataformas.
 */
export function riverBed(
  hm: Heightmap,
  waterLevel: number,
  lakes: Lakes,
  fresh: readonly number[][][],
  obstacles: readonly { x: number; z: number; r: number }[],
  clearance: number,
  /** Un texel cada tantas alturas del terreno. */
  every: number,
): RiverBed {
  const { xmin, zmin } = hm;
  const [width, height, spacing] = [Math.floor(hm.width / every), Math.floor(hm.height / every), hm.spacing * every];
  const data = new Uint8Array(width * height * 2);
  const depth = 0.5 / DEPTH_RANGE;
  const level = (height: number): number => byte((height - waterLevel) * depth + 0.5);
  for (let r = 0, at = 0; r < height; r++) for (let c = 0; c < width; c++, at += 2) data[at] = level(hm.at(c * every, r * every));
  // En un lago con su propio nivel, la hondura se mide desde su agua.
  lakes.nodes(hm, every, (c, r, surface) => (data[(r * width + c) * 2] = level(hm.at(c * every, r * every) - surface + waterLevel)));
  // Un muelle cae a plomo: su primera fila de alturas no es una playa, el agua le llega honda.
  for (const zone of hm.grounds?.zones ?? []) {
    const [c0, c1, r0, r1] = [zone.x0 - xmin, zone.x1 - xmin, zone.z0 - zmin, zone.z1 - zmin].map((v) => Math.round(v / spacing));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (!zone.at(xmin + c * spacing, zmin + r * spacing)) continue;
        let low = Infinity;
        for (let j = -every; j <= every; j++) for (let i = -every; i <= every; i++) low = Math.min(low, hm.at(c * every + i, r * every + j));
        if (low < waterLevel) data[(r * width + c) * 2] = level(low);
      }
    }
  }
  // Agua dulce: relleno por filas de sus polígonos (par-impar).
  const crossings: number[] = [];
  for (const rings of fresh) {
    for (let r = 0; r < height; r++) {
      const z = zmin + r * spacing;
      crossings.length = 0;
      for (const ring of rings) {
        for (let k = 0, p = ring.length - 2; k < ring.length; p = k, k += 2) {
          const za = ring[p + 1];
          const zb = ring[k + 1];
          if (za > z !== zb > z) crossings.push(ring[p] + ((ring[k] - ring[p]) * (z - za)) / (zb - za));
        }
      }
      crossings.sort((a, b) => a - b);
      for (let k = 0; k + 1 < crossings.length; k += 2) {
        const last = Math.min(Math.floor((crossings[k + 1] - xmin) / spacing), width - 1);
        for (let c = Math.max(Math.ceil((crossings[k] - xmin) / spacing), 0); c <= last; c++) {
          const at = (r * width + c) * 2;
          if (data[at] < 32) data[at + 1] = 255;
        }
      }
    }
  }
  for (const o of obstacles) {
    const reach = o.r + clearance;
    const span = Math.ceil(reach / spacing);
    const ci = Math.round((o.x - xmin) / spacing);
    const cj = Math.round((o.z - zmin) / spacing);
    for (let j = Math.max(cj - span, 0); j <= Math.min(cj + span, height - 1); j++) {
      for (let i = Math.max(ci - span, 0); i <= Math.min(ci + span, width - 1); i++) {
        if (Math.hypot(xmin + i * spacing - o.x, zmin + j * spacing - o.z) <= reach) data[(j * width + i) * 2 + 1] = 0;
      }
    }
  }
  return { texture: dataTexture(data, width, height, THREE.RGFormat, false), origin: new THREE.Vector2(xmin, zmin), spacing };
}
