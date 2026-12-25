import * as THREE from 'three/webgpu';
import { download } from '../core/retry';
import { reportMissing } from '../core/failures';

/** Una figura esculpida: posiciones en 16 bits dentro de su caja, normales en 8, su índice y, si tiene, un tono (rgb lineal en 8 bits) por punto, en base64. */
interface FigureFile {
  min: number[];
  size: number[];
  position: string;
  normal: string;
  index: string;
  tone?: string;
}

/** Aparte del código: eran la cuarta parte de lo que hay que bajar para arrancar, y solo se ven cerca de su lugar. */
const FILES = import.meta.glob<string>('../../config/sites/figures/*.json', { query: '?url', import: 'default', eager: true });
const figures = new Map<string, FigureFile>();
const jobs = new Map<string, Promise<void>>();

const urlOf = (name: string): string | undefined => Object.entries(FILES).find(([k]) => k.endsWith(`/${name}.json`))?.[1];

export const isFigure = (name: string): boolean => urlOf(name) !== undefined;

/** Baja estas figuras, cada una una sola vez; `null` si no hay ninguna. La que no llega falta en su lugar, y se avisa. */
export function loadFigures(names: readonly string[]): Promise<unknown> | null {
  if (!names.length) return null;
  for (const name of names) if (!jobs.has(name)) jobs.set(name, load(name).catch((err: unknown) => reportMissing(new Error(`Figura ${name}: ${err}`))));
  return Promise.all(names.map((name) => jobs.get(name)));
}

async function load(name: string): Promise<void> {
  figures.set(name, (await (await download(urlOf(name)!)).json()) as FigureFile);
}

function bytes(text: string): ArrayBuffer {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let k = 0; k < raw.length; k++) out[k] = raw.charCodeAt(k);
  return out.buffer;
}

/** La forma de una figura ya bajada (`loadFigures`); `null` si no llegó. */
export function figureGeometry(name: string): THREE.BufferGeometry | null {
  const f = figures.get(name);
  if (!f) return null;
  const raw = new Uint16Array(bytes(f.position));
  const position = new Float32Array(raw.length);
  for (let k = 0; k < raw.length; k++) position[k] = f.min[k % 3] + (raw[k] / 65535) * f.size[k % 3];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bytes(f.normal)), 3, true));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(f.index)), 1));
  if (f.tone) g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(bytes(f.tone)), 3, true));
  return g;
}
