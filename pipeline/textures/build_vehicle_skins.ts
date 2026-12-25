/**
 * Pinta el dibujo de las carrocerías (config/vehicles.json → shells.*.skin, ver src/vehicles/skin.ts) en un
 * arreglo de texturas comprimido, una capa por carrocería.
 *
 *   npm run vehicles            (necesita `ktx` de KTX-Software: KTX=/ruta/a/ktx o en el PATH)
 *
 * Se corre al cambiar una carrocería o su dibujo. Deja en la config la huella de lo pintado (`skin.drawn`).
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { runnerImport } from 'vite';
import type { Chart, Ink, Stroke } from '../../src/vehicles/skin';

const run = promisify(execFile);
const ROOT = new URL('../../', import.meta.url).pathname;
const CONFIG = `${ROOT}config/vehicles.json`;
const { skin: cfg } = JSON.parse(await readFile(CONFIG, 'utf8')) as { skin: { size: number; file: string; drawn: string } };
const px = cfg.size;

const { module: models } = await runnerImport<typeof import('../../src/vehicles/models')>(`${ROOT}src/vehicles/models.ts`);
const { module: drawing } = await runnerImport<typeof import('../../src/vehicles/skin')>(`${ROOT}src/vehicles/skin.ts`);

/** Contorno cerrado con las esquinas redondeadas (de mitad a mitad de cada lado). */
function rounded(points: number[][], round: number): string {
  const n = points.length;
  let path = '';
  for (let i = 0; i < n; i++) {
    const [p, q, r] = [points[i], points[(i + 1) % n], points[(i + 2) % n]];
    const [before, after] = [Math.hypot(p[0] - q[0], p[1] - q[1]) / 2, Math.hypot(r[0] - q[0], r[1] - q[1]) / 2];
    if (i === 0) path += `M${(p[0] + q[0]) / 2} ${(p[1] + q[1]) / 2}`;
    const [ux, uy] = [(p[0] - q[0]) / (2 * before), (p[1] - q[1]) / (2 * before)];
    const [vx, vy] = [(r[0] - q[0]) / (2 * after), (r[1] - q[1]) / (2 * after)];
    const radius = Math.min(round, before, after);
    const angle = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy)));
    if (radius > 0 && angle > 1e-3 && angle < Math.PI - 1e-3) {
      const reach = radius / Math.tan(angle / 2);
      const sweep = uy * vx - ux * vy > 0 ? 1 : 0;
      path += `L${q[0] + ux * reach} ${q[1] + uy * reach}A${radius} ${radius} 0 0 ${sweep} ${q[0] + vx * reach} ${q[1] + vy * reach}`;
    } else path += `L${q[0]} ${q[1]}`;
    path += `L${(q[0] + r[0]) / 2} ${(q[1] + r[1]) / 2}`;
  }
  return `${path}Z`;
}

const straight = (points: number[][]): string => `M${points.map(([a, b]) => `${a} ${b}`).join('L')}`;

function shape(s: Stroke, color: string, flip: number): string {
  const side = flip < 0 ? ' transform="scale(-1 1)"' : '';
  if (s.poly) return `<path${side} fill="${color}" d="${s.round ? rounded(s.poly, s.round) : `${straight(s.poly)}Z`}"/>`;
  if (s.oval) return `<ellipse${side} fill="${color}" cx="${s.oval[0]}" cy="${s.oval[1]}" rx="${s.oval[2]}" ry="${s.oval[3]}"/>`;
  if (s.line) return `<path${side} fill="none" stroke="${color}" stroke-width="${s.width ?? 0.006}" stroke-linejoin="round" stroke-linecap="round" d="${straight(s.line)}"/>`;
  return '';
}

const MASK: Record<Ink, string> = { glass: '#f00', part: '#0f0', lamp: '#00f', paint: '#000' };
type Sheet = 'mask' | 'tone' | 'inner';
const BASE: Record<Sheet, string> = { mask: '#000', tone: '#fff', inner: '#000' };

/** En qué hojas cae un trazo. Lo de adentro va aparte y solo se lee donde quedó vidrio; una junta no quita la pintura. */
function sheetsOf(s: Stroke): Sheet[] {
  if (s.inside) return ['inner'];
  if (s.ink === 'glass') return ['mask', 'inner'];
  return s.ink === 'paint' && s.tone < 1 ? ['tone'] : ['mask', 'tone'];
}

const views = drawing.VIEWS;
async function paint(sheet: Sheet, charts: Chart[], strokes: (k: number) => Stroke[]): Promise<Buffer> {
  const parts = charts.map((c, k) => {
    const shapes = strokes(k).filter((s) => sheetsOf(s).includes(sheet)).flatMap((s) => {
      const grey = Math.round(s.tone * 255);
      return (s.both ? [1, -1] : [1]).map((flip) => shape(s, sheet === 'mask' ? MASK[s.ink] : `rgb(${grey},${grey},${grey})`, flip));
    });
    return `<clipPath id="c${k}"><rect x="${c.x}" y="${c.y}" width="${c.w * c.scale}" height="${c.h * c.scale}"/></clipPath>`
      + `<g clip-path="url(#c${k})"><g transform="matrix(${c.scale} 0 0 ${-c.scale} ${c.x - c.a * c.scale} ${c.y + c.b * c.scale})">${shapes.join('')}</g></g>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><rect width="${px}" height="${px}" fill="${BASE[sheet]}"/>${parts.join('')}</svg>`;
  return sharp(Buffer.from(svg), { unlimited: true }).removeAlpha().raw().toBuffer();
}

const cache = await mkdtemp(join(tmpdir(), 'vehicle-skins-'));
const files = await Promise.all(models.vehicleDrawings().map(async ({ name, skin, size }) => {
  const charts = drawing.layout(size, px);
  const [mask, tone, inner] = await Promise.all((['mask', 'tone', 'inner'] as const).map((sheet) => paint(sheet, charts, (k) => skin[views[k]] ?? [])));
  const data = Buffer.alloc(px * px * 4);
  for (let i = 0; i < px * px; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = mask[i * 3 + c];
    data[i * 4 + 3] = mask[i * 3] > 127 ? inner[i * 3] : tone[i * 3];
  }
  const file = join(cache, `${name}.png`);
  await sharp(data, { raw: { width: px, height: px, channels: 4 } }).png({ compressionLevel: 1 }).toFile(file);
  return file;
}));

const out = `${ROOT}public/${cfg.file}`;
await mkdir(new URL('.', `file://${out}`), { recursive: true });
await run(process.env.KTX ?? 'ktx', [
  'create', '--format', 'R8G8B8A8_UNORM', '--assign-tf', 'linear', '--assign-primaries', 'bt709', '--layers', String(files.length), '--generate-mipmap',
  '--encode', 'uastc', '--uastc-quality', '2', '--zstd', '18', ...files, out,
]);
await rm(cache, { recursive: true });
await writeFile(CONFIG, (await readFile(CONFIG, 'utf8')).replace(/("skin": \{"size".*?"drawn": ")[^"]*/, `$1${models.drawingsKey()}`));
console.log(cfg.file, files.length, 'carrocerías,', ((await stat(out)).size / 1e6).toFixed(2), 'MB');
