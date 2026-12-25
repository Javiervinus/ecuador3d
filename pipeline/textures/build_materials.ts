/**
 * Arma las texturas de materiales (config/materials.json) en dos arreglos KTX2, una capa por material:
 *
 *   npm run materials            (necesita `ktx` de KTX-Software: KTX=/ruta/a/ktx o en el PATH)
 *
 * - color: albedo (sRGB) y, en alfa, la altura.
 * - surface: normal X e Y, rugosidad y oclusión.
 *
 * Las fuentes son de Poly Haven (CC0) y quedan en pipeline/.cache. También anota en la config el color
 * medio de cada capa (lineal), con el que el shader las tiñe sin cambiar el color pedido.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';

interface Layer { name: string; id: string; metres: number; turn?: boolean; mean?: number[] }

const ROOT = new URL('../../', import.meta.url).pathname;
const CACHE = `${ROOT}pipeline/.cache/materials/`;
const CONFIG = `${ROOT}config/materials.json`;
const run = promisify(execFile);
const config = JSON.parse(await readFile(CONFIG, 'utf8')) as { size: number; source: string; files: Record<'color' | 'surface', string>; layers: Layer[] };
const size = config.size;

async function fetchMap(id: string, map: string): Promise<string> {
  const file = `${CACHE}${id}_${map}.jpg`;
  if (await stat(file).catch(() => null)) return file;
  const url = config.source.replaceAll('{id}', id).replaceAll('{map}', map);
  const response = await fetch(url, { headers: { 'user-agent': 'texture-fetch/1.0' } });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

/** Los tres canales de una imagen, al tamaño del arreglo y girada si hace falta. */
async function pixels(file: string, turn: boolean): Promise<Buffer> {
  let image = sharp(file).resize(size, size, { fit: 'fill' }).removeAlpha().toColourspace('srgb');
  if (turn) image = image.rotate(90);
  return image.raw().toBuffer();
}

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

await mkdir(CACHE, { recursive: true });
await mkdir(`${ROOT}public/textures`, { recursive: true });

const packed = await Promise.all(config.layers.map(async (layer) => {
  const turn = layer.turn ?? false;
  const [color, normal, arm, height] = await Promise.all(['diff', 'nor_gl', 'arm', 'disp'].map(async (map) => pixels(await fetchMap(layer.id, map), turn)));
  const count = size * size;
  const a = Buffer.alloc(count * 4);
  const b = Buffer.alloc(count * 4);
  const mean = [0, 0, 0];
  let [low, high] = [255, 0];
  for (let k = 0; k < count; k++) {
    low = Math.min(low, height[k * 3]);
    high = Math.max(high, height[k * 3]);
  }
  for (let k = 0; k < count; k++) {
    for (let c = 0; c < 3; c++) {
      a[k * 4 + c] = color[k * 3 + c];
      mean[c] += linear(color[k * 3 + c] / 255) / count;
    }
    a[k * 4 + 3] = Math.round(((height[k * 3] - low) / Math.max(1, high - low)) * 255);
    const [x, y] = [normal[k * 3], normal[k * 3 + 1]];
    // Al girar la imagen un cuarto de vuelta, la normal gira con ella.
    b[k * 4] = turn ? y : x;
    b[k * 4 + 1] = turn ? 255 - x : y;
    b[k * 4 + 2] = arm[k * 3 + 1];
    b[k * 4 + 3] = arm[k * 3];
  }
  layer.mean = mean.map((v) => Number(v.toFixed(4)));
  const files = [`${CACHE}${layer.name}-color.png`, `${CACHE}${layer.name}-surface.png`];
  await Promise.all([a, b].map((data, k) => sharp(data, { raw: { width: size, height: size, channels: 4 } }).png({ compressionLevel: 1 }).toFile(files[k])));
  return files;
}));

const encode = (index: 0 | 1, format: string, transfer: string, out: string): Promise<unknown> => run(process.env.KTX ?? 'ktx', [
  'create', '--format', format, '--assign-tf', transfer, '--assign-primaries', 'bt709', '--layers', String(packed.length), '--generate-mipmap',
  '--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', index ? '1' : '1.5', '--zstd', '18', ...packed.map((f) => f[index]), out,
], { maxBuffer: 1 << 26 });
await Promise.all([
  encode(0, 'R8G8B8A8_SRGB', 'srgb', `${ROOT}public/${config.files.color}`),
  encode(1, 'R8G8B8A8_UNORM', 'linear', `${ROOT}public/${config.files.surface}`),
]);
await Promise.all(packed.flat().map((file) => rm(file)));

const text = await readFile(CONFIG, 'utf8');
await writeFile(CONFIG, config.layers.reduce((s, layer) => s.replace(new RegExp(`("name": "${layer.name}",.*?)(, "mean": \\[[^\\]]*\\])?( \\})`), `$1, "mean": [${layer.mean!.join(', ')}]$3`), text));
for (const file of Object.values(config.files)) console.log(file, ((await stat(`${ROOT}public/${file}`)).size / 1e6).toFixed(1), 'MB');
