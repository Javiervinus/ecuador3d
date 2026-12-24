import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import * as THREE from 'three/webgpu';
import game from '../../config/game.json';
import { takeAhead } from '../core/ahead';
import { sendTextureOnce } from './sendOnce';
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

async function load<T extends THREE.CompressedTexture>(file: string): Promise<T> {
  if (!loader) {
    loader = new KTX2Loader().setTranscoderPath(url('basis/')).setWorkerLimit(transcoders).detectSupport(renderer);
    // El conversor, a la vez que el archivo: three.js lo pide recién cuando el archivo llegó. Si falla, lo dice la carga.
    loader.init().catch(() => {});
  }
  const early = await takeAhead(url(file));
  if (!early) return (await loader.loadAsync(url(file))) as unknown as T;
  const bytes = await early.arrayBuffer();
  return new Promise((resolve, reject) => loader!.parse(bytes, (texture) => resolve(texture as unknown as T), reject));
}

async function queue<C extends THREE.CompressedTexture, T>(file: string, take: (texture: C) => T | Promise<T>): Promise<T> {
  pending++;
  const turn = inLine ? line : Promise.resolve();
  const job = turn.then(async () => take(await load<C>(file)));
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
export const loadTextures = <T>(file: string, take: (texture: THREE.CompressedArrayTexture) => T | Promise<T>): Promise<T> => queue(file, take);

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
export const loadTexture = <T>(file: string, take: (texture: THREE.CompressedTexture) => T | Promise<T>): Promise<T> => queue(file, take);
