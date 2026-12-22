import * as THREE from 'three/webgpu';
import type { Node } from './tsl';

/** Texturas que lee un shader: las comunes a todos y, por su nombre en `userData`, las de cada material. */
interface TexturesInUse {
  shared: Set<{ value: THREE.Texture }>;
  own: Set<string>;
}

/** Cambia cuando algo que leen todos deja de ser el mismo recurso de la GPU (ver `refreshAll`). */
let epoch = 0;

/** Todo lo que se dibuja vuelve a enlazar sus recursos (el mapa de sombras cambió de tamaño). */
export function refreshAll(): void {
  epoch++;
}

/**
 * Decide qué se revisa antes de dibujar cada objeto. three.js, con nodos propios (y con las sombras
 * en cascada), repasa todos los valores de todos los objetos en cada cuadro: era la mayor parte del
 * tiempo de CPU. Aquí lo que cambia por cuadro es común a todos y se sube una sola vez por pasada; un
 * objeto se repasa solo si se movió, si cambió su geometría o su material (`userData.revision`), o si
 * cambió alguna de las texturas que lee.
 */
export class SharedObserver extends THREE.NodeMaterialObserver {
  private readonly textures: TexturesInUse = { shared: new Set(), own: new Set() };
  private readonly seen = new WeakMap<object, string>();
  private readonly stamps = new WeakMap<THREE.Material, { renderId: number; stamp: string }>();
  private sharedStamp = '';
  private sharedRender = -1;

  constructor(builder: THREE.NodeBuilder) {
    super(builder);
    // Las sombras en cascada de three.js la encienden siempre, por si su mapa cambia de tamaño.
    Object.defineProperty(this, 'hasNode', { get: () => false, set: () => {} });
  }

  /** La llama cada textura al armar el shader. */
  static watch(builder: Node, texture: { value: THREE.Texture } | string): void {
    const { observer } = builder;
    if (!(observer instanceof SharedObserver)) return;
    if (typeof texture === 'string') observer.textures.own.add(texture);
    else observer.textures.shared.add(texture);
  }

  needsRefresh(renderObject: Node, frame: Node): Node {
    // El tramo que se dibuja no va en ningún recurso: el mapa de sombras lo recorta y lo devuelve.
    const { geometry } = renderObject;
    Object.assign((this as Node).getGeometryData(geometry).drawRange, geometry.drawRange);
    // @ts-expect-error Falta en @types/three.
    const type = super.needsRefresh(renderObject, frame) as Node;
    const stamp = this.stampOf(renderObject.material as THREE.Material, frame.renderId as number);
    if (this.seen.get(renderObject) === stamp) return type;
    this.seen.set(renderObject, stamp);
    return THREE.RenderObjectRefreshType.FULL;
  }

  /** El estado de lo que lee el material; se arma una vez por pasada. */
  private stampOf(material: THREE.Material, renderId: number): string {
    if (this.sharedRender !== renderId) {
      this.sharedRender = renderId;
      this.sharedStamp = `${epoch}`;
      for (const { value } of this.textures.shared) this.sharedStamp += `,${value.id}:${value.version}`;
    }
    let known = this.stamps.get(material);
    if (known?.renderId === renderId) return known.stamp;
    let stamp = `${this.sharedStamp}|${material.userData.revision}`;
    for (const name of this.textures.own) {
      const texture = material.userData[name] as THREE.Texture | null | undefined;
      if (texture) stamp += `,${texture.id}:${texture.version}`;
    }
    if (known) Object.assign(known, { renderId, stamp });
    else this.stamps.set(material, (known = { renderId, stamp }));
    return stamp;
  }
}

/**
 * Lo que no se mueve ni cambia de forma desde que se arma. Sus texturas y los datos de su material sí
 * pueden cambiar (los revisa `SharedObserver`); las piezas repetidas (InstancedMesh) quedan fuera.
 */
export function markStill(root: THREE.Object3D): void {
  root.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.static = !('isInstancedMesh' in o);
  });
}

/** Para un material de nodos sin clase propia, cuyos datos también son los comunes a todos. */
export function shareObserver(material: THREE.NodeMaterial): void {
  material.setupObserver = (builder) => new SharedObserver(builder);
}

/** El material con que three.js dibuja el mapa de sombras es uno para todos los objetos: también se comparte. */
export function installObserver(): void {
  const prototype = THREE.NodeMaterial.prototype;
  const setupObserver = prototype.setupObserver;
  prototype.setupObserver = function (builder) {
    return this.name === 'ShadowMaterial' ? new SharedObserver(builder) : setupObserver.call(this, builder);
  };
}
