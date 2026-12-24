import * as THREE from 'three/webgpu';
import { SharedObserver } from './observer';
import type { Node } from './tsl';

/** Lo que tenía un objeto la última vez que three.js lo revisó entero en una pasada. */
interface Seen {
  renderObject: Node;
  observer: SharedObserver;
  pipeline: Node;
  material: THREE.Material;
  state: MaterialState;
  revision: number;
  geometry: THREE.BufferGeometry;
  /** Los atributos que lee su shader, por nombre, y los búferes donde están. */
  names: string[];
  values: Node[];
  attributes: Node[];
  buffers: { version: number }[];
  index: THREE.BufferAttribute | null;
  versions: number;
  receives: boolean;
  stamp: string;
  /** Dónde estaba; `null` si no se mueve (`static`). */
  matrix: Float64Array | null;
  gone: boolean;
}

/** Los objetos de una pasada (una imagen, una cámara con sus luces). */
interface Pass {
  passId: string | null;
  scope: string;
  seen: WeakMap<THREE.Object3D, Seen>;
  /** Lo transparente de dos caras se dibuja dos veces: antes que `seen`, su cara de atrás. */
  back: WeakMap<THREE.Object3D, Seen>;
}

/** De un material, lo que three.js revisa por cada objeto: aquí una vez por cuadro. */
class MaterialState {
  revision = 0;
  frame = -1;
  private last: unknown[] = [];

  check(m: Node, frame: number): number {
    if (this.frame === frame) return this.revision;
    this.frame = frame;
    let k = 0;
    let changed = false;
    const { last } = this;
    const see = (value: unknown): void => {
      if (last[k] !== value) {
        last[k] = value;
        changed = true;
      }
      k++;
    };
    const picture = (t: THREE.Texture | null | undefined): void => {
      see(t);
      see(t?.version);
      see(t?.offset.x);
      see(t?.offset.y);
      see(t?.repeat.x);
      see(t?.repeat.y);
      see(t?.rotation);
    };
    see(m.version);
    see(m.userData.revision);
    see(m.side);
    see(m.shadowSide);
    see(m.transparent);
    see(m.blending);
    see(m.blendSrc);
    see(m.blendDst);
    see(m.blendEquation);
    see(m.premultipliedAlpha);
    see(m.alphaToCoverage);
    see(m.alphaTest);
    see(m.colorWrite);
    see(m.depthWrite);
    see(m.depthTest);
    see(m.depthFunc);
    see(m.stencilWrite);
    see(m.polygonOffset);
    see(m.polygonOffsetFactor);
    see(m.polygonOffsetUnits);
    see(m.wireframe);
    see(m.opacity);
    see(m.roughness);
    see(m.metalness);
    see(m.emissiveIntensity);
    see(m.envMapIntensity);
    see(m.aoMapIntensity);
    see(m.lightMapIntensity);
    see(m.bumpScale);
    see(m.normalScale?.x);
    see(m.normalScale?.y);
    see(m.color?.r);
    see(m.color?.g);
    see(m.color?.b);
    see(m.emissive?.r);
    see(m.emissive?.g);
    see(m.emissive?.b);
    see(m.colorNode);
    see(m.positionNode);
    see(m.depthNode);
    see(m.maskNode);
    see(m.castShadowNode);
    picture(m.map);
    picture(m.alphaMap);
    picture(m.normalMap);
    picture(m.roughnessMap);
    picture(m.metalnessMap);
    picture(m.emissiveMap);
    picture(m.aoMap);
    picture(m.lightMap);
    picture(m.bumpMap);
    picture(m.envMap);
    if (changed) this.revision++;
    return this.revision;
  }
}

let missed = 0;
/** Cuántos dibujos se han saltado porque faltaba su programa: si cambia, lo que se acaba de dibujar quedó incompleto. */
export const missedDraws = (): number => missed;

/** Las caras que dan sombra, según las que se ven (como three.js). */
const CASTING_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

const versionsOf = (object: Node, buffers: { version: number }[], index: THREE.BufferAttribute | null): number => {
  let sum = index === null ? 0 : index.version;
  for (let i = 0; i < buffers.length; i++) sum += buffers[i].version;
  if (object.isBatchedMesh) sum += object._matricesTexture.version + object._indirectTexture.version + (object._colorsTexture?.version ?? 0);
  return sum;
};

/**
 * three.js 0.186.1 repasa en cada pasada todo lo de cada objeto (busca sus recursos, compara sus datos,
 * su material y su programa) antes de dibujarlo: con cientos de objetos quietos era casi todo el tiempo
 * de procesador. Aquí se recuerda lo que tenía la última vez que three.js lo revisó, y mientras sea lo
 * mismo pasa derecho a dibujarse; si solo cambiaron sus datos por vértice o por instancia, se suben esos.
 * Lo que cambió, lo que usa otro observador (`SharedObserver` sabe qué
 * lee cada shader) y lo raro (grupos, esqueletos) sigue el camino de siempre. `render.quickDraw` en falso
 * (config/game.json) lo apaga, también en marcha.
 */
export function drawKnownQuickly(renderer: THREE.WebGPURenderer, cfg: { quickDraw: boolean }, mayBuild: (renderObject: Node) => boolean): void {
  const r = renderer as unknown as Node;
  const passes = new WeakMap<object, Map<string, Pass>>();
  const states = new WeakMap<THREE.Material, MaterialState>();
  const known = new WeakMap<object, Seen>();
  const { _objects: objects, _nodes: nodes, _geometries: geometries, _bindings: bindings, _pipelines: pipelines, backend, info } = r;
  /** La pasada que se está dibujando y el material de la escena (no el de las sombras) de lo que se dibuja. */
  let current: Pass | null = null;
  let source: THREE.Material | null = null;

  const stateOf = (material: THREE.Material): MaterialState => {
    let state = states.get(material);
    if (!state) states.set(material, (state = new MaterialState()));
    return state;
  };

  /** Recuerda lo que three.js acaba de revisar. */
  const remember = (renderObject: Node, object: Node, material: THREE.Material, into: Pass['seen']): void => {
    const observer = renderObject.getMonitor();
    const special = !(observer instanceof SharedObserver) || (observer as Node).hasAnimation || object.morphTargetInfluences;
    if (special || renderObject.attributes === null) return;
    let seen = known.get(renderObject);
    if (!seen) {
      seen = { renderObject, observer, gone: false, matrix: null } as unknown as Seen;
      known.set(renderObject, seen);
      const entry = seen;
      const { onDispose } = renderObject;
      renderObject.onDispose = () => {
        entry.gone = true;
        onDispose();
      };
    }
    const { geometry } = object;
    if (seen.attributes !== renderObject.attributes || seen.geometry !== geometry) {
      seen.attributes = renderObject.attributes;
      seen.names = Object.keys(renderObject.attributesId);
      seen.values = seen.names.map((name) => geometry.attributes[name]);
      seen.buffers = renderObject.getVertexBuffers();
      seen.geometry = geometry;
    }
    seen.pipeline = renderObject.pipeline;
    seen.material = material;
    seen.state = stateOf(material);
    seen.revision = seen.state.check(material, nodes.nodeFrame.frameId);
    seen.index = geometry.index;
    seen.versions = versionsOf(object, seen.buffers, geometry.index);
    seen.receives = object.receiveShadow;
    seen.stamp = observer.stampOf(renderObject.material, nodes.nodeFrame.renderId);
    if (object.static) seen.matrix = null;
    else (seen.matrix ??= new Float64Array(16)).set(object.matrixWorld.elements);
    into.set(object, seen);
  };

  /** ¿Está todo como la última vez, salvo quizá los datos por vértice o por instancia? */
  const same = (seen: Seen, object: Node, material: THREE.Material, renderId: number, frame: number): boolean => {
    const { geometry, renderObject } = seen;
    if (seen.gone || seen.material !== material || object.geometry !== geometry || seen.receives !== object.receiveShadow) return false;
    if (renderObject.pipeline !== seen.pipeline || renderObject.attributes !== seen.attributes || geometry.index !== seen.index) return false;
    if (seen.revision !== seen.state.check(material, frame)) return false;
    if (seen.observer.stampOf(renderObject.material, renderId) !== seen.stamp) return false;
    const { names, values, matrix } = seen;
    if (matrix === null) return object.static;
    const { attributes } = geometry;
    for (let i = 0; i < names.length; i++) if (attributes[names[i]] !== values[i]) return false;
    const { elements } = object.matrixWorld;
    for (let i = 0; i < 16; i++) if (matrix[i] !== elements[i]) return false;
    return true;
  };

  const drawSeen = (seen: Seen, object: Node, camera: Node, renderId: number): void => {
    const { renderObject } = seen;
    renderObject.camera = camera;
    renderObject.drawRange = seen.geometry.drawRange;
    if (seen.matrix !== null) {
      const versions = versionsOf(object, seen.buffers, seen.index);
      if (versions !== seen.versions) {
        geometries.updateForRender(renderObject);
        seen.versions = versions;
      }
    }
    // El primero de cada shader en la pasada sube lo que es común a todos (y ahí se dibujan las sombras).
    const observer = seen.observer as Node;
    const first = observer.renderId !== renderId;
    if (first) {
      observer.renderId = renderId;
      nodes.updateBefore(renderObject);
      nodes.updateForRender(renderObject);
      bindings.updateSharedForRender(renderObject);
    }
    backend.draw(renderObject, info);
    if (first) nodes.updateAfter(renderObject);
  };

  // Como el de three.js, y al final recuerda el objeto.
  r._renderObjectDirect = function (object: Node, material: Node, scene: Node, camera: Node, lightsNode: Node, group: Node, clipping: Node, passId: Node) {
    const renderObject = objects.get(object, material, scene, camera, lightsNode, this._currentRenderContext, clipping, passId);
    renderObject.drawRange = object.geometry.drawRange;
    renderObject.group = group;
    // La vuelta de la cara de atrás la agrega `renderObject` a la pasada de siempre.
    const into = passId === current?.passId ? current?.seen : passId === 'backSide' ? current?.back : undefined;
    // Todavía sin shader y ya no alcanza el cuadro para escribirlo.
    if (!mayBuild(renderObject)) {
      into?.delete(object);
      missed++;
      return;
    }
    if (this._currentRenderBundle !== null) {
      backend.get(this._currentRenderBundle).renderObjects.push(renderObject);
      renderObject.bundle = this._currentRenderBundle.bundleGroup;
    }
    const refresh = nodes.needsRefresh(renderObject);
    if (refresh !== THREE.RenderObjectRefreshType.NONE) {
      // Aquí adentro se dibujan las sombras: es otra pasada.
      const [pass, own] = [current, source];
      nodes.updateBefore(renderObject);
      [current, source] = [pass, own];
      if (refresh === THREE.RenderObjectRefreshType.FULL) geometries.updateForRender(renderObject);
      nodes.updateForRender(renderObject);
      if (refresh === THREE.RenderObjectRefreshType.FULL) bindings.updateForRender(renderObject);
      else bindings.updateSharedForRender(renderObject);
    }
    pipelines.updateForRender(renderObject);
    if (!pipelines.isReady(renderObject)) {
      into?.delete(object);
      missed++;
      return;
    }
    backend.draw(renderObject, info);
    if (refresh !== THREE.RenderObjectRefreshType.NONE) nodes.updateAfter(renderObject);
    if (into && source && group === null && this._currentRenderBundle === null) remember(renderObject, object, source, into);
  };

  // A las pasadas de sombra solo entra lo que da sombra: three.js lo descarta después de medirlo y ordenarlo.
  const projectObject = r._projectObject;
  let onlyCasters = false;
  r._projectObject = function (object: Node, camera: Node, order: number, list: Node, clipping: Node) {
    if (object.visible === false) return;
    // Un pase de pantalla completa se dibuja sin escena.
    if (object.parent === null) onlyCasters = cfg.quickDraw && !!object.overrideMaterial?.isShadowPassMaterial && this.shadowMap.type !== THREE.VSMShadowMap;
    if (!onlyCasters || !object.isMesh || object.castShadow) return projectObject.call(this, object, camera, order, list, clipping);
    const { children } = object;
    for (let i = 0; i < children.length; i++) this._projectObject(children[i], camera, order, list, clipping);
  };

  const renderObjects = r._renderObjects;
  r._renderObjects = function (list: Node[], camera: Node, scene: Node, lightsNode: Node, passId: string | null = null) {
    const draw = this._currentRenderObjectFunction;
    const { overrideMaterial } = scene;
    const casting = draw.shadowType !== undefined && draw.shadowType !== THREE.VSMShadowMap && !draw.useVelocity && !!overrideMaterial?.isShadowPassMaterial;
    const plain = casting || (draw === this.renderObject && !overrideMaterial);
    const context = this._currentRenderContext;
    // `compileAsync` recorre la misma lista sin dibujar.
    const drawing = this._handleObjectFunction === this._renderObjectDirect;
    if (!cfg.quickDraw || !plain || !drawing || camera.isArrayCamera || this._currentRenderBundle !== null || this.getMRT()?.has('velocity')) {
      const outer = current;
      current = null;
      renderObjects.call(this, list, camera, scene, lightsNode, passId);
      current = outer;
      return;
    }

    let byLights = passes.get(lightsNode);
    if (!byLights) passes.set(lightsNode, (byLights = new Map()));
    const key = `${context.id} ${passId}`;
    let pass = byLights.get(key);
    if (!pass) byLights.set(key, (pass = { passId, scope: '', seen: new WeakMap(), back: new WeakMap() }));
    const { contextNode } = this;
    const scope = [casting ? 0 : nodes.getCacheKey(scene, lightsNode), contextNode.id, contextNode.version, context.width, context.height, context.clippingContext?.cacheKey, scene.environmentIntensity].join();
    if (pass.scope !== scope) Object.assign(pass, { scope, seen: new WeakMap(), back: new WeakMap() });

    const [outer, outerSource] = [current, source];
    const { renderId, frameId } = nodes.nodeFrame;
    for (let i = 0; i < list.length; i++) {
      const { object, geometry, material, group, clippingContext } = list[i];
      if (casting && !object.castShadow) continue;
      const side = casting ? (material.shadowSide ?? material.side) : material.side;
      const twice = material.transparent && side === THREE.DoubleSide && !(casting ? overrideMaterial : material).forceSinglePass;
      const seen = group === null ? pass.seen.get(object) : undefined;
      const back = twice ? pass.back.get(object) : null;
      if (!seen || back === undefined || !same(seen, object, material, renderId, frameId) || (back && !same(back, object, material, renderId, frameId))) {
        current = pass;
        source = material;
        draw.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
        continue;
      }
      if (casting) object.onBeforeShadow(this, object, camera, camera, geometry, overrideMaterial, group);
      object.onBeforeRender(this, scene, camera, geometry, material, group);
      // WebGL2 lee del material, en cada dibujo, qué caras van y cómo se mezclan (WebGPU ya lo tiene en su programa).
      const used = casting ? overrideMaterial : material;
      const usual = used.side;
      if (casting) {
        used.side = material.shadowSide ?? CASTING_SIDE[material.side as THREE.Side];
        used.transparent = material.transparent;
      }
      if (back) {
        used.side = THREE.BackSide;
        drawSeen(back, object, camera, renderId);
        used.side = THREE.FrontSide;
      }
      drawSeen(seen, object, camera, renderId);
      used.side = usual;
      object.onAfterRender(this, scene, camera, geometry, material, group);
      if (casting) object.onAfterShadow(this, object, camera, camera, geometry, overrideMaterial, group);
    }
    [current, source] = [outer, outerSource];
  };
}
