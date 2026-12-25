import type * as THREE from 'three/webgpu';
import { askUnseen, compileUnseen, warmShadowPrograms } from './warmup';

/** Los programas de lo que todavía no se ve, listos antes de que aparezca (ver warmup.ts). */
export class Programs {
  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    /** Tamaño del mapa donde se ensayan las sombras: no se ve. */
    private readonly shadowMapSize: number,
  ) {}

  /** Los de `root`. Durante la carga se termina antes de esperar por los que no están a la vista. */
  compile(root: THREE.Object3D): Promise<void> {
    return compileUnseen(this.renderer, root, this.camera, this.scene);
  }

  /** Pide los de una pieza de muestra. */
  ask(sample: THREE.Object3D): Promise<void> {
    return askUnseen(this.renderer, sample, this.camera, this.scene);
  }

  /** Los de las sombras de `objects`. */
  shadows(objects: THREE.Object3D[]): Promise<void> {
    return warmShadowPrograms(this.renderer, this.camera, objects, this.shadowMapSize);
  }

  /** Los que se ven y los de sus sombras. */
  async whole(root: THREE.Object3D): Promise<void> {
    await this.compile(root);
    await this.shadows([root]);
  }
}
