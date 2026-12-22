/**
 * Comprime la foto de un tramo a bloques de 4 × 4 píxeles que la tarjeta lee tal cual: 1 byte por píxel en
 * vez de 4. Cada bloque guarda dos colores y, por píxel, cuánto de cada uno. ASTC es el formato de los
 * teléfonos y BC7 (modo 6) el de las computadoras.
 */
export type BlockFormat = 'astc' | 'bc7';

export interface PhotoLevel {
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** Peso (de 64) del segundo color en cada paso, como lo lee la tarjeta. */
const BC7_WEIGHTS = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
const ASTC_WEIGHTS = [0, 9, 18, 27, 37, 46, 55, 64];

/** ASTC: rejilla de 4 × 4 pesos de 3 bits, una sola zona y dos colores RGB de 8 bits por canal. */
const ASTC_HEADER = 0x53 | (8 << 13);

const LINEAR = Float32Array.from({ length: 256 }, (_, v) => (v <= 10.31 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
/** De lineal (0…4095) a sRGB. */
const SRGB = Uint8Array.from({ length: 4096 }, (_, k) => {
  const v = k / 4095;
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
});

/** La mitad de la imagen (RGBA), promediada en luz y no en código sRGB. */
function half(src: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const [w, h] = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
  const out = new Uint8ClampedArray(w * h * 4);
  const right = width > 1 ? 4 : 0;
  const down = height > 1 ? width * 4 : 0;
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0, p = y * 2 * width * 4; x < w; x++, p += 8, o += 4) {
      for (let c = 0; c < 3; c++) {
        const sum = LINEAR[src[p + c]] + LINEAR[src[p + right + c]] + LINEAR[src[p + down + c]] + LINEAR[src[p + down + right + c]];
        out[o + c] = SRGB[(sum * 1023.75 + 0.5) | 0];
      }
    }
  }
  return out;
}

/** Los 16 píxeles del bloque, y los dos colores que mejor los resumen. */
const texels = new Float32Array(48);
const ends = new Float32Array(6);

function read(src: Uint8ClampedArray, width: number, height: number, x: number, y: number): void {
  for (let r = 0, o = 0; r < 4; r++) {
    const row = Math.min(height - 1, y + r) * width;
    for (let c = 0; c < 4; c++) {
      const p = (row + Math.min(width - 1, x + c)) * 4;
      texels[o++] = src[p];
      texels[o++] = src[p + 1];
      texels[o++] = src[p + 2];
    }
  }
}

/** La recta por la nube de colores del bloque: pasa por el promedio, hacia donde más cambian. */
function fit(): void {
  let [mr, mg, mb] = [0, 0, 0];
  for (let k = 0; k < 48; k += 3) {
    mr += texels[k];
    mg += texels[k + 1];
    mb += texels[k + 2];
  }
  mr /= 16;
  mg /= 16;
  mb /= 16;
  let [rr, rg, rb, gg, gb, bb] = [0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 48; k += 3) {
    const r = texels[k] - mr;
    const g = texels[k + 1] - mg;
    const b = texels[k + 2] - mb;
    rr += r * r;
    rg += r * g;
    rb += r * b;
    gg += g * g;
    gb += g * b;
    bb += b * b;
  }
  let [ar, ag, ab] = [rr + rg + rb, rg + gg + gb, rb + gb + bb];
  // Colores que se compensan justo en la diagonal: se parte del canal que más cambia.
  if (Math.abs(ar) + Math.abs(ag) + Math.abs(ab) < 1e-3) [ar, ag, ab] = rr >= gg && rr >= bb ? [rr, rg, rb] : gg >= bb ? [rg, gg, gb] : [rb, gb, bb];
  for (let n = 0; n < 4; n++) {
    const x = ar * rr + ag * rg + ab * rb;
    const y = ar * rg + ag * gg + ab * gb;
    const z = ar * rb + ag * gb + ab * bb;
    const size = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    if (size < 1e-6) break;
    ar = x / size;
    ag = y / size;
    ab = z / size;
  }
  const length = Math.sqrt(ar * ar + ag * ag + ab * ab);
  if (length > 0) {
    ar /= length;
    ag /= length;
    ab /= length;
  }
  let [low, high] = [0, 0];
  for (let k = 0; k < 48; k += 3) {
    const t = (texels[k] - mr) * ar + (texels[k + 1] - mg) * ag + (texels[k + 2] - mb) * ab;
    if (t < low) low = t;
    if (t > high) high = t;
  }
  ends[0] = mr + ar * low;
  ends[1] = mg + ag * low;
  ends[2] = mb + ab * low;
  ends[3] = mr + ar * high;
  ends[4] = mg + ag * high;
  ends[5] = mb + ab * high;
}

/** Ajusta los dos colores a los pesos ya elegidos (mínimos cuadrados). */
function refine(steps: Uint8Array, weights: readonly number[]): void {
  let [aa, ab, bb] = [0, 0, 0];
  const sum = [0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 16; k++) {
    const w = weights[steps[k]] / 64;
    const v = 1 - w;
    aa += v * v;
    ab += v * w;
    bb += w * w;
    for (let c = 0; c < 3; c++) {
      sum[c] += v * texels[k * 3 + c];
      sum[c + 3] += w * texels[k * 3 + c];
    }
  }
  const det = aa * bb - ab * ab;
  if (det < 1e-3) return;
  for (let c = 0; c < 3; c++) {
    ends[c] = (sum[c] * bb - sum[c + 3] * ab) / det;
    ends[c + 3] = (sum[c + 3] * aa - sum[c] * ab) / det;
  }
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
const steps = new Uint8Array(16);
/** Los dos colores como quedan guardados (0…255). */
const kept = new Uint8Array(6);

/** El paso más parecido para cada píxel, entre los dos colores guardados. */
function pick(last: number): void {
  const [r, g, b] = [kept[3] - kept[0], kept[4] - kept[1], kept[5] - kept[2]];
  const scale = r || g || b ? last / (r * r + g * g + b * b) : 0;
  for (let k = 0; k < 16; k++) {
    const t = ((texels[k * 3] - kept[0]) * r + (texels[k * 3 + 1] - kept[1]) * g + (texels[k * 3 + 2] - kept[2]) * b) * scale + 0.5;
    steps[k] = t < 0 ? 0 : t > last ? last : t;
  }
}

const words = new Uint32Array(4);

function put(value: number, bits: number, at: number): void {
  const [word, shift] = [at >> 5, at & 31];
  words[word] |= value << shift;
  if (shift + bits > 32) words[word + 1] |= value >>> (32 - shift);
}

function keepAstc(): void {
  for (let c = 0; c < 6; c++) kept[c] = clamp(ends[c] + 0.5);
  // El segundo color va siempre el más claro: al revés, la tarjeta los lee de otro modo.
  if (kept[0] + kept[1] + kept[2] > kept[3] + kept[4] + kept[5]) for (let c = 0; c < 3; c++) [kept[c], kept[c + 3]] = [kept[c + 3], kept[c]];
}

function writeAstc(): void {
  put(ASTC_HEADER, 17, 0);
  for (let c = 0; c < 3; c++) {
    put(kept[c], 8, 17 + c * 16);
    put(kept[c + 3], 8, 25 + c * 16);
  }
  // Los pesos van desde el final del bloque hacia atrás, con los bits al revés.
  for (let k = 0; k < 16; k++) for (let b = 0; b < 3; b++) put((steps[k] >> b) & 1, 1, 127 - k * 3 - b);
}

/** BC7 guarda 7 bits por canal y uno más, igual para todos los canales de cada color: aquí 1, que deja el alfa en 255. */
function keepBc7(): void {
  for (let c = 0; c < 6; c++) kept[c] = (Math.min(127, clamp(ends[c]) >> 1) << 1) | 1;
}

function writeBc7(): void {
  // El primer peso va con 3 bits: si no entra, se dan vuelta los colores.
  if (steps[0] > 7) {
    for (let c = 0; c < 3; c++) [kept[c], kept[c + 3]] = [kept[c + 3], kept[c]];
    for (let k = 0; k < 16; k++) steps[k] = 15 - steps[k];
  }
  put(64, 7, 0);
  for (let c = 0; c < 3; c++) {
    put(kept[c] >> 1, 7, 7 + c * 14);
    put(kept[c + 3] >> 1, 7, 14 + c * 14);
  }
  put(127, 7, 49);
  put(127, 7, 56);
  put(3, 2, 63);
  for (let k = 0; k < 16; k++) put(steps[k], k ? 4 : 3, k ? 64 + k * 4 : 65);
}

function encode(src: Uint8ClampedArray, width: number, height: number, format: BlockFormat, out: Uint32Array): void {
  const astc = format === 'astc';
  const [weights, last] = astc ? [ASTC_WEIGHTS, 7] : [BC7_WEIGHTS, 15];
  const [keep, write] = astc ? [keepAstc, writeAstc] : [keepBc7, writeBc7];
  let o = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      read(src, width, height, x, y);
      fit();
      keep();
      pick(last);
      refine(steps, weights);
      keep();
      pick(last);
      words.fill(0);
      write();
      out.set(words, o);
      o += 4;
    }
  }
}

/** Lados que se parten a la mitad sin resto en los primeros niveles, y múltiplos de 4 como piden los formatos. */
export const BLOCK_ALIGN = 16;

const blocks = (width: number, height: number): number => Math.ceil(width / 4) * Math.ceil(height / 4) * 16;

/** Lo que ocupa en la tarjeta, con sus niveles. */
export function photoBytes(width: number, height: number, compressed: boolean): number {
  let bytes = 0;
  for (let [w, h] = [width, height]; ; [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)]) {
    bytes += compressed ? blocks(w, h) : w * h * 4;
    if (w === 1 && h === 1) return bytes;
  }
}

/** La imagen (RGBA) comprimida, con todos sus niveles en una sola lista de bytes. */
export function compress(image: Uint8ClampedArray, width: number, height: number, format: BlockFormat): PhotoLevel[] {
  const buffer = new ArrayBuffer(photoBytes(width, height, true));
  const levels: PhotoLevel[] = [];
  let at = 0;
  for (let [src, w, h] = [image, width, height]; ; ) {
    const bytes = blocks(w, h);
    encode(src, w, h, format, new Uint32Array(buffer, at, bytes / 4));
    levels.push({ data: new Uint8Array(buffer, at, bytes), width: w, height: h });
    at += bytes;
    if (w === 1 && h === 1) return levels;
    src = half(src, w, h);
    [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)];
  }
}
