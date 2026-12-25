/**
 * Achica y comprime la vista general del mundo (public/world/overview.jpg) para los perfiles que la usan
 * así (config/game.json → imagery.overview).
 *
 *   npm run overview            (necesita `ktx` de KTX-Software: KTX=/ruta/a/ktx o en el PATH)
 *
 * Se corre después de `npm run data`, si cambió la vista general.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
const ROOT = new URL('../../', import.meta.url).pathname;

interface Overview {
  file: string | null;
  size: number;
}
const { imagery, worldUrl } = JSON.parse(await readFile(`${ROOT}config/game.json`, 'utf8')) as {
  imagery: { overview: Overview };
  worldUrl: string;
};
const profiles = JSON.parse(await readFile(`${ROOT}config/profiles.json`, 'utf8')) as Record<string, { overrides: { imagery?: { overview?: Partial<Overview> } } }>;
const manifest = `${ROOT}public/${worldUrl}`;
const { overview } = JSON.parse(await readFile(manifest, 'utf8')) as { overview: { url: string } };
const source = new URL(overview.url, `file://${manifest}`).pathname;

const wanted = [imagery.overview, ...Object.values(profiles).map(({ overrides }) => ({ ...imagery.overview, ...overrides.imagery?.overview }))];
const sizes = new Map(wanted.flatMap(({ file, size }) => (file ? [[file, size] as const] : [])));
const cache = await mkdtemp(join(tmpdir(), 'overview-'));
for (const [file, size] of sizes) {
  const { width, height } = await sharp(source).metadata();
  // Los formatos comprimidos van de a 4 píxeles; la imagen cubre siempre el mundo entero.
  const side = (length: number): number => Math.round((length * size) / Math.max(width, height) / 4) * 4;
  const image = join(cache, 'overview.png');
  // De cabeza: a una textura comprimida la tarjeta no la puede voltear al subirla.
  await sharp(source).resize(side(width), side(height), { fit: 'fill', kernel: 'lanczos3' }).flip().removeAlpha().png({ compressionLevel: 1 }).toFile(image);
  const out = `${ROOT}public/${file}`;
  await run(process.env.KTX ?? 'ktx', [
    'create', '--format', 'R8G8B8_SRGB', '--assign-tf', 'srgb', '--assign-primaries', 'bt709', '--generate-mipmap',
    '--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', '0.5', '--zstd', '18', image, out,
  ]);
  console.log(file, `${side(width)} × ${side(height)}`, ((await stat(out)).size / 1e6).toFixed(2), 'MB');
}
await rm(cache, { recursive: true });
