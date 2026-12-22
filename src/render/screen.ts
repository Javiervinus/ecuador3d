import * as THREE from 'three/webgpu';
import { shared } from './tsl';

/** Píxeles por metro a 1 m de distancia: lo que mide en pantalla lo que se dibuja con un tamaño mínimo en píxeles. */
export const pixelsPerMeter = shared(1);

const _size = new THREE.Vector2();

/** Cada cuadro, con la cámara ya puesta. */
export function fitScreen(camera: THREE.PerspectiveCamera, renderer: THREE.WebGPURenderer): void {
  pixelsPerMeter.value = renderer.getDrawingBufferSize(_size).y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}
