import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import type * as THREE from 'three/webgpu';
import game from '../../config/game.json';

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

async function load(file: string): Promise<THREE.CompressedArrayTexture> {
  loader ??= new KTX2Loader().setTranscoderPath(url('basis/')).setWorkerLimit(transcoders).detectSupport(renderer);
  return (await loader.loadAsync(url(file))) as THREE.CompressedArrayTexture;
}

/** Baja un arreglo de texturas. `take` lo recibe (y lo sube) antes de que empiece el siguiente. */
export async function loadTextures<T>(file: string, take: (texture: THREE.CompressedArrayTexture) => T | Promise<T>): Promise<T> {
  pending++;
  const turn = inLine ? line : Promise.resolve();
  const job = turn.then(async () => take(await load(file)));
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
