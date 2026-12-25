import * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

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
  private readonly stamps = new WeakMap<THREE.Material, { renderId: number; stamp: string; shared: string; revision: unknown; own: number[] }>();
  private sharedStamp = '';
  private readonly sharedSeen: number[] = [];
  private sharedRender = -1;

  constructor(
    builder: THREE.NodeBuilder,
    private plain = false,
  ) {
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

  /** Las texturas que un material de three.js lee sin pasar por las nuestras (`render/tsl.ts`). */
  private watchPlain(renderObject: Node): void {
    this.plain = false;
    for (const { bindings } of renderObject.getBindings()) {
      for (const { isSampledTexture, textureNode } of bindings) if (isSampledTexture && textureNode) this.textures.shared.add(textureNode);
    }
  }

  needsRefresh(renderObject: Node, frame: Node): Node {
    if (this.plain) this.watchPlain(renderObject);
    // El tramo que se dibuja no va en ningún recurso: el mapa de sombras lo recorta y lo devuelve.
    const { geometry } = renderObject;
    Object.assign((this as Node).getGeometryData(geometry).drawRange, geometry.drawRange);
    const type = this.refreshOf(renderObject, frame);
    let stamp = this.stampOf(renderObject.material as THREE.Material, frame.renderId as number);
    // En el mapa de sombras el material es otro, pero la forma sale del que lleva el objeto (`ownShape`).
    const owner = renderObject.object.material as THREE.Material;
    if (owner !== renderObject.material && owner.userData?.revision) stamp += `|${owner.userData.revision}`;
    if (this.seen.get(renderObject) === stamp) return type;
    this.seen.set(renderObject, stamp);
    return THREE.RenderObjectRefreshType.FULL;
  }

  /**
   * Lo que decide three.js, pero si solo cambiaron los datos por vértice o por instancia (los que
   * caminan, los autos) se suben esos y ya: repasar además todos los valores costaba lo mismo que dibujar.
   */
  private refreshOf(renderObject: Node, frame: Node): Node {
    const self = this as Node;
    const seen = self.renderObjects.get(renderObject);
    const first = self.renderId !== frame.renderId;
    const before = seen?.geometryVersion;
    const { object } = renderObject;
    if (seen && object.sharesShader) {
      // Las matrices y los colores de `InstancedMesh` ya son datos de la geometría.
      seen.instanceMatrixVersion = object.instanceMatrix.version;
      seen.instanceColorVersion = object.instanceColor?.version ?? null;
    }
    // @ts-expect-error Falta en @types/three.
    const type = super.needsRefresh(renderObject, frame) as Node;
    if (type !== THREE.RenderObjectRefreshType.FULL || !seen || seen.geometryVersion === before) return type;
    frame.renderer._geometries.updateForRender(renderObject);
    // Lo que three.js revisa después de la geometría.
    // @ts-expect-error Falta en @types/three.
    const rest = super.needsRefresh(renderObject, frame) as Node;
    return first && rest === THREE.RenderObjectRefreshType.NONE ? THREE.RenderObjectRefreshType.SHARED : rest;
  }

  /** El estado de lo que lee el material; se revisa una vez por pasada, y solo se escribe otro si algo cambió. */
  stampOf(material: THREE.Material, renderId: number): string {
    if (this.sharedRender !== renderId) {
      this.sharedRender = renderId;
      if (this.sharedChanged()) {
        this.sharedStamp = `${epoch}`;
        for (const { value } of this.textures.shared) this.sharedStamp += `,${value.id}:${value.version}`;
      }
    }
    let known = this.stamps.get(material);
    if (known?.renderId === renderId) return known.stamp;
    if (!known) this.stamps.set(material, (known = { renderId, stamp: '', shared: '', revision: undefined, own: [] }));
    known.renderId = renderId;
    const { revision } = material.userData;
    let changed = known.shared !== this.sharedStamp || known.revision !== revision || known.stamp === '';
    let k = 0;
    for (const name of this.textures.own) {
      const texture = material.userData[name] as THREE.Texture | null | undefined;
      const [id, version] = texture ? [texture.id, texture.version] : [-1, -1];
      if (known.own[k] !== id || known.own[k + 1] !== version) changed = true;
      known.own[k++] = id;
      known.own[k++] = version;
    }
    if (!changed) return known.stamp;
    known.shared = this.sharedStamp;
    known.revision = revision;
    known.stamp = `${this.sharedStamp}|${revision}|${known.own.join()}`;
    return known.stamp;
  }

  /** Si cambió alguna de las texturas comunes desde la última pasada. */
  private sharedChanged(): boolean {
    const { shared } = this.textures;
    const { sharedSeen: seen } = this;
    let changed = seen[0] !== epoch || seen.length !== shared.size * 2 + 1;
    seen.length = shared.size * 2 + 1;
    seen[0] = epoch;
    let k = 1;
    for (const { value } of shared) {
      if (seen[k] !== value.id || seen[k + 1] !== value.version) changed = true;
      seen[k++] = value.id;
      seen[k++] = value.version;
    }
    return changed;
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

/**
 * Un grupo donde nada cambia de lugar (los tramos, los árboles, los conjuntos de piezas repetidas): cada
 * cosa calcula su matriz al llegar, y no en cada cuadro.
 */
export function restHere(group: THREE.Object3D): void {
  const settle = (root: THREE.Object3D): void => {
    root.traverse((o) => {
      if (o.matrixAutoUpdate) o.updateMatrix();
      o.matrixAutoUpdate = false;
      if ('isGroup' in o) o.addEventListener('childadded', arrive);
    });
    root.updateMatrixWorld(true);
  };
  const arrive = ({ child }: { child: THREE.Object3D }): void => settle(child);
  settle(group);
  const updateAll = group.updateMatrixWorld.bind(group);
  group.updateMatrixWorld = (force) => {
    if (force) updateAll(force);
  };
}

/** Para un material de nodos sin clase propia, cuyos datos también son los comunes a todos. */
export function shareObserver(material: THREE.NodeMaterial): void {
  material.setupObserver = (builder) => new SharedObserver(builder);
}

/** Los de three.js tal cual: sin valores propios fuera de `shared` y de sus propiedades, que ya revisa el observador. */
const PLAIN = new Set<unknown>([THREE.MeshStandardNodeMaterial, THREE.MeshBasicNodeMaterial, THREE.MeshLambertNodeMaterial]);

/**
 * El material con que three.js dibuja el mapa de sombras es uno para todos los objetos: también se comparte.
 * Y los comunes de three.js, menos en lo que tiene esqueleto.
 */
export function installObserver(): void {
  const prototype = THREE.NodeMaterial.prototype;
  const setupObserver = prototype.setupObserver;
  prototype.setupObserver = function (builder) {
    if (this.name === 'ShadowMaterial') return new SharedObserver(builder);
    const { object } = builder as Node;
    const plain = PLAIN.has(this.constructor) && !object.isSkinnedMesh && !object.morphTargetInfluences;
    return plain ? new SharedObserver(builder, true) : setupObserver.call(this, builder);
  };
}
