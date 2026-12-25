import type * as THREE from 'three/webgpu';

/**
 * Con el respaldo (WebGL2) los programas se compilan uno tras otro: primero la calle y las casas, y lo de `kinds` (el
 * nombre o el tipo de su material) aparece después de la primera imagen.
 */
export class HeldBack {
  private readonly hidden: THREE.Object3D[] = [];
  private released = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly kinds: ReadonlySet<string>,
  ) {}

  /** Antes de cada dibujo, mientras dure. */
  hide(): void {
    if (this.released || !this.kinds.size) return;
    this.scene.traverseVisible((o) => {
      const { material } = o as THREE.Mesh;
      if (material && !Array.isArray(material) && this.kinds.has(material.name || material.type)) this.hidden.push(o);
    });
    for (const o of this.hidden) o.visible = false;
  }

  release(): void {
    this.released = true;
    for (const o of this.hidden) o.visible = true;
  }
}
