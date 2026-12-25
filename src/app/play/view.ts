import type { PerspectiveCamera, WebGPURenderer } from 'three/webgpu';
import type { Picture } from '../../render/picture';
import { fitScreen } from '../../render/screen';

interface Parts {
  renderer: WebGPURenderer;
  camera: PerspectiveCamera;
  picture: Picture;
  /** Lo que se decide según dónde quedó la cámara, en este orden. */
  before: readonly (() => void)[];
}

/** La imagen de un cuadro, con lo que se pone al día justo antes de dibujarla. */
export class View {
  /** Algo cambió a la vista (la hora, el tamaño de la ventana): en pausa el mundo no se redibuja solo, y hay que mostrarlo. */
  stale = false;

  constructor(private readonly parts: Parts) {}

  draw(): void {
    this.prepare();
    this.parts.picture.paint();
  }

  /** Dibuja una vez, sin que se note, lo que se preparó sin verse. */
  debut(): void {
    this.prepare();
    this.parts.picture.debut();
  }

  private prepare(): void {
    const { renderer, camera, before } = this.parts;
    fitScreen(camera, renderer);
    renderer.info.reset();
    for (const step of before) step();
  }
}
