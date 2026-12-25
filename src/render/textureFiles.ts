import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import * as THREE from 'three/webgpu';
import game from '../../config/game.json';
import { download } from '../core/retry';
import { halfOf, joinKtx2, restOf } from '../core/splitTexture';
import { sendTextureOnce } from './three/sendOnce';
import type { Uploads } from './uploads';

/**
 * Las texturas comprimidas (.ktx2: materiales, personas, carrocerías) pasan todas por aquí. Cada una se
 * convierte al formato de la tarjeta en un worker con su propia memoria: con `inLine` van de a una, y al
 * terminar la última los workers se cierran.
 */
const { transcoders, inLine } = game.textures;

let renderer: THREE.WebGPURenderer;
let loader: KTX2Loader | null = null;
let pending = 0;
let line: Promise<unknown> = Promise.resolve();

export function setTextureRenderer(value: THREE.WebGPURenderer): void {
  renderer = value;
}

const url = (file: string): string => new URL(file, document.baseURI).href;

let split = new Set<string>();
/** La mitad chica de las partidas, comprimida, hasta que llega el resto. */
const halves = new Map<string, Uint8Array>();

/** Las que se publicaron en dos archivos (`manifest.split`). */
export function setSplitTextures(files: string[] = []): void {
  split = new Set(files);
}

/** Si se puede bajar primero a la mitad de tamaño, con `{ half: true }`. */
export const splits = (file: string): boolean => split.has(file);

/** Lo primero que se baja de esta textura: su mitad de tamaño, o entera si no se partió. */
export const firstPart = (file: string): string => (splits(file) ? halfOf(file) : file);

/** Lo que falta bajar de esta textura cuando ya está su mitad; entera, si no se partió. */
export const lastPart = (file: string): string => (splits(file) ? restOf(file) : file);

const bytesOf = async (file: string): Promise<Uint8Array> => new Uint8Array(await (await download(url(file))).arrayBuffer());

async function halfBytes(file: string): Promise<Uint8Array> {
  const known = halves.get(file) ?? (await bytesOf(halfOf(file)));
  halves.set(file, known);
  return known;
}

async function wholeBytes(file: string): Promise<Uint8Array<ArrayBufferLike>> {
  if (!splits(file)) return bytesOf(file);
  const [half, rest] = await Promise.all([halfBytes(file), bytesOf(restOf(file))]);
  halves.delete(file);
  return joinKtx2(half, rest);
}

interface Wanted {
  /** A la mitad de tamaño, si se publicó partida (`splits`). */
  half?: boolean;
}

async function load<T extends THREE.CompressedTexture>(file: string, { half }: Wanted): Promise<T> {
  if (!loader) {
    loader = new KTX2Loader().setTranscoderPath(url('basis/')).setWorkerLimit(transcoders).detectSupport(renderer);
    // El conversor, a la vez que el archivo: three.js lo pide recién cuando el archivo llegó. Si falla, lo dice la carga.
    loader.init().catch(() => {});
  }
  // El conversor se queda con lo que recibe: de la mitad va una copia.
  const { buffer } = half ? (await halfBytes(file)).slice() : await wholeBytes(file);
  return new Promise((resolve, reject) => loader!.parse(buffer as ArrayBuffer, (texture) => resolve(texture as unknown as T), reject));
}

async function queue<C extends THREE.CompressedTexture, T>(file: string, take: (texture: C) => T | Promise<T>, wanted: Wanted = {}): Promise<T> {
  pending++;
  const turn = inLine ? line : Promise.resolve();
  const job = turn.then(async () => take(await load<C>(file, wanted)));
  line = job.catch(() => {});
  try {
    return await job;
  } finally {
    if (--pending === 0) {
      loader?.dispose();
      loader = null;
    }
  }
}

/** Baja un arreglo de texturas. `take` lo recibe (y lo sube) antes de que empiece el siguiente. */
export const loadTextures = <T>(file: string, take: (texture: THREE.CompressedArrayTexture) => T | Promise<T>, wanted?: Wanted): Promise<T> => queue(file, take, wanted);

/**
 * Sube un arreglo de a `perTurn` capas: entero traba el cuadro. La primera vez three.js aparta el lugar de todas y
 * copia solo las marcadas. Sus datos se sueltan con la última.
 */
export async function sendLayers(gpu: THREE.WebGPURenderer, uploads: Uploads, texture: THREE.CompressedArrayTexture, perTurn: number): Promise<void> {
  const { depth } = texture.image;
  // Sin un formato comprimido que sirva llegan como RGBA, y así three.js solo las sube enteras.
  const step = (texture.format as number) === THREE.RGBAFormat ? depth : perTurn;
  for (let layer = 0; layer < depth; layer += step) {
    await uploads.run(() => {
      if (step < depth) for (let k = layer; k < Math.min(depth, layer + step); k++) texture.addLayerUpdate(k);
      if (layer + step >= depth) sendTextureOnce(texture);
      texture.needsUpdate = true;
      gpu.initTexture(texture);
    });
  }
}

/** Lo mismo que `loadTextures` con un archivo de una sola imagen. */
export const loadTexture = <T>(file: string, take: (texture: THREE.CompressedTexture) => T | Promise<T>, wanted?: Wanted): Promise<T> => queue(file, take, wanted);
