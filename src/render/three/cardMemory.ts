import type * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

/** GPUTextureUsage.TRANSIENT_ATTACHMENT: vive dentro de la gráfica mientras se dibuja y no ocupa memoria. */
const TRANSIENT_ATTACHMENT = 0x20;
const CHANNELS: Record<string, number> = { r: 1, rg: 2, rgba: 4, bgra: 4 };

/** Bytes por punto. Los formatos comprimidos van por bloques de 4 × 4: `side` es el lado del bloque. */
function texel(format: string): { side: number; bytes: number } {
  if (/^(bc[14]|etc2-rgb8|eac-r11)/.test(format)) return { side: 4, bytes: 8 };
  if (/^(bc|etc2|eac|astc)/.test(format)) return { side: 4, bytes: 16 };
  const [, channels, bits] = /^(rgba|bgra|rg|r)(8|16|32)/.exec(format) ?? [];
  // Los demás que usa el juego (profundidad y colores empaquetados) son de 32 bits.
  return { side: 1, bytes: channels ? (CHANNELS[channels] * Number(bits)) / 8 : 4 };
}

function textureBytes({ format, width, height, depthOrArrayLayers, dimension, mipLevelCount, sampleCount, usage }: GPUTexture): number {
  if (usage & TRANSIENT_ATTACHMENT) return 0;
  const { side, bytes } = texel(format);
  const blocks = (length: number, level: number): number => Math.ceil(Math.max(1, length >> level) / side);
  let total = 0;
  for (let level = 0; level < mipLevelCount; level++) {
    const layers = dimension === '3d' ? Math.max(1, depthOrArrayLayers >> level) : depthOrArrayLayers;
    total += blocks(width, level) * blocks(height, level) * layers * bytes;
  }
  return total * sampleCount;
}

let asked = 0;

/**
 * Lleva la cuenta de lo que el juego le tiene pedido a la gráfica. La de three.js (`info.memory.total`) anota un byte
 * por cada textura comprimida y no ve las muestras del suavizado ni lo que se pide sin pasar por él: decía 252 MB
 * cuando eran 536.
 */
export function countCardMemory(renderer: THREE.WebGPURenderer): void {
  const { device, isWebGPUBackend } = (renderer as unknown as Node).backend;
  if (!isWebGPUBackend) return;
  const kept = new WeakMap<object, number>();
  const keep = <T extends object>(made: T, bytes: number): T => {
    kept.set(made, bytes);
    asked += bytes;
    return made;
  };
  const createBuffer = (device as GPUDevice).createBuffer.bind(device);
  const createTexture = (device as GPUDevice).createTexture.bind(device);
  device.createBuffer = (descriptor: GPUBufferDescriptor) => keep(createBuffer(descriptor), descriptor.size);
  device.createTexture = (descriptor: GPUTextureDescriptor) => {
    const texture = createTexture(descriptor);
    return keep(texture, textureBytes(texture));
  };
  for (const { prototype } of [GPUBuffer, GPUTexture]) {
    const { destroy } = prototype;
    prototype.destroy = function (this: GPUBuffer & GPUTexture) {
      asked -= kept.get(this) ?? 0;
      kept.delete(this);
      return destroy.call(this);
    };
  }
}

/** Lo que el juego le tiene pedido a la gráfica ahora (MB). El navegador ocupa algo más: en Safari, cerca de un cuarto. */
export const cardMegabytes = (renderer: THREE.WebGPURenderer): number => Math.round((asked || renderer.info.memory.total) / 1e6);
