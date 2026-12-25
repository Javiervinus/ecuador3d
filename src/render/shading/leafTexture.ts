import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { sendTextureOnce } from '../three/sendOnce';

type LeafConfig = GameConfig['trees']['leafTexture'];
type SprayConfig = LeafConfig['spray'];

/** Píxeles de la textura mientras se pinta: inclinación x, y (−1…1), tono y cobertura (0…1). */
class Sheet {
  readonly data: Float32Array;

  constructor(readonly size: number) {
    this.data = new Float32Array(size * size * 4);
    for (let i = 2; i < this.data.length; i += 4) this.data[i] = 0.5;
  }

  /** Pinta encima un píxel con cobertura `a`. */
  over(x: number, y: number, tiltX: number, tiltY: number, tone: number, a: number): void {
    const o = (y * this.size + x) * 4;
    const d = this.data;
    d[o] += (tiltX - d[o]) * a;
    d[o + 1] += (tiltY - d[o + 1]) * a;
    d[o + 2] += (tone - d[o + 2]) * a;
    d[o + 3] += (1 - d[o + 3]) * a;
  }
}

/** Ancho de la hoja a lo largo (0…1): ancha hacia el medio y con punta. */
const OUTLINE = Float32Array.from({ length: 65 }, (_, k) => Math.pow(Math.max(Math.sin(Math.PI * Math.pow(k / 64, 0.8)), 0), 0.8));

/**
 * Una hoja (o un tallo: `width` parejo) desde (x, y) hacia `angle`, recortada a la celda
 * [x0, x0 + cell). Medidas en píxeles.
 */
function paintBlade(
  sheet: Sheet,
  cellAt: number[],
  cell: number,
  blade: { x: number; y: number; angle: number; length: number; width: number; tone: number; tilt: number[]; vein: number; stem: boolean },
): void {
  const { x, y, angle, length, width, tone, tilt, vein, stem } = blade;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [ex, ey] = [x + c * length, y + s * length];
  const pad = width + 1;
  const from = (a: number, b: number, low: number): number => Math.max(Math.floor(Math.min(a, b) - pad), low + 1);
  const to = (a: number, b: number, low: number): number => Math.min(Math.ceil(Math.max(a, b) + pad), low + cell - 2);
  for (let py = from(y, ey, cellAt[1]); py <= to(y, ey, cellAt[1]); py++) {
    for (let px = from(x, ex, cellAt[0]); px <= to(x, ex, cellAt[0]); px++) {
      const u = ((px - x) * c + (py - y) * s) / length;
      const v = -(px - x) * s + (py - y) * c;
      if (u < 0 || u > 1) continue;
      if (Math.abs(v) > pad) continue;
      const half = width * (stem ? 1 - 0.6 * u : OUTLINE[Math.round(u * 64)]);
      const a = Math.min(Math.max(half - Math.abs(v) + 0.5, 0), 1);
      if (a <= 0) continue;
      // Las dos mitades miran a lados distintos y el nervio es más claro.
      const fold = stem ? 0 : (v > 0 ? 1 : -1) * 0.35;
      const light = tone + (Math.abs(v) < Math.max(width * 0.09, 0.5) ? vein : 0) + fold * 0.12;
      sheet.over(px, py, tilt[0] - s * fold, tilt[1] + c * fold, Math.min(Math.max(light, 0), 1), a);
    }
  }
}

/** Una rama con hojas vista de frente: tallos que salen del centro y se abren en otros, con hojas a los lados. */
function paintSpray(sheet: Sheet, cellAt: number[], cell: number, cfg: SprayConfig, random: () => number): void {
  const between = ([a, b]: number[]): number => a + (b - a) * random();
  const leaves: Parameters<typeof paintBlade>[3][] = [];
  const grow = (fromX: number, fromY: number, heading: number, reach: number, forks: number): void => {
    const step = cfg.leafStep * cell;
    const count = Math.max(Math.round(reach / step), 1);
    const curl = ((random() - 0.5) * cfg.curl) / count;
    let [x, y, angle] = [fromX, fromY, heading];
    for (let i = 0; i < count; i++) {
      paintBlade(sheet, cellAt, cell, { x, y, angle, length: step * 1.15, width: cell * cfg.stemWidth, tone: 0.2, tilt: [0, 0], vein: 0, stem: true });
      x += Math.cos(angle) * step;
      y += Math.sin(angle) * step;
      angle += curl;
      if (forks > 0 && random() < cfg.forks) grow(x, y, angle + (random() < 0.5 ? -1 : 1) * between(cfg.forkAngle), reach * (1 - (i + 1) / count) * 0.9, forks - 1);
      // De dentro de la rama hacia la punta: las de adentro quedan debajo, más oscuras.
      const out = Math.hypot(x - cellAt[0] - cell / 2, y - cellAt[1] - cell / 2) / (cfg.twigLength[1] * cell);
      for (const side of i === count - 1 ? [-1, 0, 1] : [-1, 1]) {
        if (random() < cfg.missing) continue;
        const length = between(cfg.leafLength) * cell;
        const aim = random() * Math.PI * 2;
        leaves.push({
          x,
          y,
          angle: angle + side * between(cfg.leafAngle) + (random() - 0.5) * 0.5,
          length,
          width: length * between(cfg.leafWidth),
          tone: 0.5 + (random() - 0.5) * cfg.toneSpread + (out - 0.6) * cfg.toneSpread * 0.6,
          tilt: [Math.cos(aim) * cfg.tilt * random(), Math.sin(aim) * cfg.tilt * random()],
          vein: cfg.vein,
          stem: false,
        });
      }
    }
  };
  const turn = random() * Math.PI * 2;
  for (let k = 0; k < cfg.twigs; k++) {
    grow(cellAt[0] + cell / 2, cellAt[1] + cell / 2, turn + ((k + (random() - 0.5) * 0.7) / cfg.twigs) * Math.PI * 2, between(cfg.twigLength) * cell, 1);
  }
  // De la más oscura a la más clara: las claras son las de encima.
  leaves.sort((a, b) => a.tone - b.tone);
  for (const leaf of leaves) paintBlade(sheet, cellAt, cell, leaf);
}

/** Una masa de hojas chicas vista de lejos: tupida, con el contorno en lóbulos y rala en el borde. */
function paintClump(sheet: Sheet, cellAt: number[], cell: number, cfg: LeafConfig['clump'], random: () => number): void {
  const between = ([a, b]: number[]): number => a + (b - a) * random();
  const phases = cfg.lobes.map(() => random() * Math.PI * 2);
  const leaves: Parameters<typeof paintBlade>[3][] = [];
  for (let k = 0; k < cfg.leaves; k++) {
    const turn = random() * Math.PI * 2;
    const share = Math.pow(random(), cfg.spread);
    const lobes = cfg.lobes.reduce((sum, { count, depth }, i) => sum + depth * Math.sin(count * turn + phases[i]), 1);
    const reach = cfg.reach * cell * lobes * share;
    const length = between(cfg.leafLength) * cell;
    const aim = random() * Math.PI * 2;
    leaves.push({
      x: cellAt[0] + cell / 2 + Math.cos(turn) * reach,
      y: cellAt[1] + cell / 2 + Math.sin(turn) * reach,
      angle: turn + (random() - 0.5) * 2.4,
      length,
      width: length * between(cfg.leafWidth),
      tone: 0.5 + (random() - 0.5) * cfg.toneSpread,
      tilt: [Math.cos(aim) * cfg.tilt * random(), Math.sin(aim) * cfg.tilt * random()],
      vein: 0,
      stem: false,
    });
  }
  leaves.sort((a, b) => a.tone - b.tone);
  for (const leaf of leaves) paintBlade(sheet, cellAt, cell, leaf);
}

/** El nivel siguiente, a la mitad: lo que tiene hoja pesa más en el promedio. */
function halve(data: Float32Array, size: number): Float32Array {
  const half = size / 2;
  const out = new Float32Array(half * half * 4);
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < half; x++) {
      const o = (y * half + x) * 4;
      const i = (y * size + x) * 8;
      const j = i + size * 4;
      const [a, b, c, d] = [data[i + 3] + 1e-3, data[i + 7] + 1e-3, data[j + 3] + 1e-3, data[j + 7] + 1e-3];
      const total = a + b + c + d;
      for (let k = 0; k < 3; k++) out[o + k] = (data[i + k] * a + data[i + 4 + k] * b + data[j + k] * c + data[j + 4 + k] * d) / total;
      out[o + 3] = total / 4 - 1e-3;
    }
  }
  return out;
}

/** Por cuánto multiplicar la cobertura para que siga pasando del corte la misma parte de la imagen. */
function keepCover(data: Float32Array, cut: number, share: number): number {
  const counts = new Uint32Array(256);
  for (let a = 3; a < data.length; a += 4) counts[Math.min(Math.round(data[a] * 255), 255)]++;
  let left = (share * data.length) / 4;
  let level = 255;
  while (level > 1 && left > counts[level]) left -= counts[level--];
  return Math.min(cut / (level / 255), 8);
}

/**
 * Ramas con hojas pintadas por código, en `cells` × `cells` dibujos (los últimos `clumps`, más tupidos,
 * para las copas lejanas): rojo y verde, hacia dónde se
 * inclina la hoja; azul, su tono; alfa, dónde hay hoja. Los niveles más chicos conservan cuánto
 * tapa el dibujo: con el promedio común los árboles se ralean al alejarse.
 */
export function leafTexture(cfg: LeafConfig): THREE.DataTexture {
  const { size, cells, clumps } = cfg;
  let state = cfg.seed;
  const random = (): number => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  const sheet = new Sheet(size);
  const cell = size / cells;
  for (let k = 0; k < cells * cells; k++) {
    const at = [(k % cells) * cell, Math.floor(k / cells) * cell];
    if (k < cells * cells - clumps) paintSpray(sheet, at, cell, cfg.spray, random);
    else paintClump(sheet, at, cell, cfg.clump, random);
  }
  let covered = 0;
  for (let a = 3; a < sheet.data.length; a += 4) if (sheet.data[a] > cfg.cut) covered++;
  const share = covered / (size * size);

  const levels: { data: Uint8Array; width: number; height: number }[] = [];
  let level: Float32Array = sheet.data;
  for (let width = size; ; width /= 2) {
    const scale = width === size ? 1 : keepCover(level, cfg.cut, share);
    const bytes = new Uint8Array(level.length);
    for (let i = 0; i < level.length; i += 4) {
      bytes[i] = Math.round((level[i] * 0.5 + 0.5) * 255);
      bytes[i + 1] = Math.round((level[i + 1] * 0.5 + 0.5) * 255);
      bytes[i + 2] = Math.round(level[i + 2] * 255);
      bytes[i + 3] = Math.round(Math.min(level[i + 3] * scale, 1) * 255);
    }
    levels.push({ data: bytes, width, height: width });
    if (width === 1) break;
    level = halve(level, width);
  }
  const texture = new THREE.DataTexture(levels[0].data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.mipmaps = levels as unknown as typeof texture.mipmaps;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = cfg.anisotropy;
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  return texture;
}
