import * as THREE from 'three/webgpu';
import config from '../../config/vehicles.json';
import { sendTextureOnce } from '../render/three/sendOnce';
import { loadTextures } from '../render/textureFiles';
import { shared, sharedTexture } from '../render/tsl';
import { drawingsKey } from './models';

const { skin } = config;

/** Con filtro, como el de verdad: el shader depende de él (ver `blank` en render/nightLight.ts). */
function blank(): THREE.DataArrayTexture {
  const texture = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** El dibujo de las carrocerías (skin.ts), una capa por cada una, y los texeles que tiene de lado. */
export const skins = sharedTexture(blank());
export const skinTexels = shared(1);

let loading: Promise<void> | null = null;

/** Baja el dibujo (una sola vez, lo pidan el tráfico o los estacionados). */
export const loadSkins = (): Promise<void> => (loading ??= loadTextures(skin.file, use));

function use(texture: THREE.CompressedArrayTexture): void {
  if (import.meta.env.DEV && drawingsKey() !== skin.drawn) console.error('El dibujo de los vehículos cambió: corre `npm run vehicles`');
  texture.name = 'vehicle-skins';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = skin.anisotropy;
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  skins.value = texture;
  skinTexels.value = texture.image.width;
}
