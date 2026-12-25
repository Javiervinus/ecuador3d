import type { PerspectiveCamera } from 'three/webgpu';
import type { Quality } from '../../render/quality';

/** Cuánto puede cambiar la forma de la ventana mientras carga sin que haya que rehacer la imagen. */
const SAME_SHAPE = 0.01;

/** La imagen sigue el tamaño de `frame`. `changed`: ya es otro, y hay que volver a dibujarla. */
export function followSize(frame: HTMLElement, camera: PerspectiveCamera, quality: Quality, changed: () => void): void {
  const shape = (): number => frame.clientWidth / frame.clientHeight;
  const fit = (): void => {
    camera.aspect = shape();
    camera.updateProjectionMatrix();
    quality.resize(frame.clientWidth, frame.clientHeight, changed);
  };
  window.addEventListener('resize', fit);
  // Giró el teléfono mientras cargaba.
  if (Math.abs(camera.aspect - shape()) > SAME_SHAPE) fit();
}
