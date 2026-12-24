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

async function load<T extends THREE.CompressedTexture>(file: string, arrived?: () => void): Promise<T> {
  if (!loader) {
    loader = new KTX2Loader().setTranscoderPath(url('basis/')).setWorkerLimit(transcoders).detectSupport(renderer);
    // El conversor, a la vez que el archivo: three.js lo pide recién cuando el archivo llegó. Si falla, lo dice la carga.
    loader.init().catch(() => {});
  }
  const convert = loader;
  const res = await fetch(url(file));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${file}`);
  const data = await res.arrayBuffer();
  arrived?.();
  return new Promise((resolve, reject) => convert.parse(data, (texture) => resolve(texture as unknown as T), reject));
}

async function queue<C extends THREE.CompressedTexture, T>(file: string, take: (texture: C) => T | Promise<T>, arrived?: () => void): Promise<T> {
  pending++;
  const turn = inLine ? line : Promise.resolve();
  const job = turn.then(async () => take(await load<C>(file, arrived)));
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

/** Baja un arreglo de texturas. `take` lo recibe (y lo sube) antes de que empiece el siguiente; `arrived` avisa apenas termina de bajar. */
export const loadTextures = <T>(
  file: string,
  take: (texture: THREE.CompressedArrayTexture) => T | Promise<T>,
  arrived?: () => void,
): Promise<T> => queue(file, take, arrived);

/** Lo mismo con un archivo de una sola imagen. */
export const loadTexture = <T>(file: string, take: (texture: THREE.CompressedTexture) => T | Promise<T>): Promise<T> => queue(file, take);
