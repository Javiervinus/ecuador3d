import * as THREE from 'three/webgpu';
import { giveWay, nextFrame } from '../../core/pace';
import { drawKnownQuickly } from './quickDraw';
import { installRuns } from './runs';
import { shareValues } from './sharedValues';
import type { Node } from '../tsl';

/**
 * Atajos sobre three.js 0.186.1: el mismo trabajo con menos procesador. Reemplazan métodos privados
 * del renderer (no se toca node_modules), así que hay que revisarlos al cambiar de versión:
 * - `Node._getChildren` y `ContextNode.setup`, con los dos backends;
 * - `NodeManager.updateForRender` y `_createNodeBuilderState`, `Backend.updateBinding` y `createRenderPipeline`, con los dos backends;
 * - `WebGPUBackend.createAttribute` y `_draw` (render/three/runs.ts);
 * - `NodeManager.updateForRender`, `Bindings.updateSharedForRender` y `NodeUniformsGroup.update` (render/three/sharedValues.ts);
 * - `Renderer._renderObjects`, `_renderObjectDirect` y `_projectObject`, con los dos (render/three/quickDraw.ts);
 * - `Bindings.deleteForRender` y `Renderer._renderScene`, con los dos;
 * - `WebGLBackend.draw`, `_bindUniforms` y `updateBinding`, y `WebGLState.bindBufferBase`, solo con WebGL2.
 */
export function installShortcuts(renderer: THREE.WebGPURenderer, cfg: { quickDraw: boolean; quickCull: boolean; calmEvery: number; shareValues: boolean; programMsPerFrame: number }): void {
  const { _nodes: nodes, _bindings: bindings, backend } = renderer as unknown as Node;
  listChildrenQuickly();
  writeBranchesOnce();
  updateSharedNodesOnce(nodes);
  forgetBuilders(nodes);
  freeOnlyWhatWasUsed(bindings);
  recoverFromFailedDraws(renderer);
  compileTogether(backend);
  if (backend.isWebGLBackend) {
    sendUniformsAtOnce(backend);
    bindQuickly(backend);
    drawQuickly(backend);
  }
  if (backend.isWebGPUBackend) padQuickly(backend);
  installRuns(backend);
  skipSameBuffers(backend);
  shareValues(renderer as Node, cfg);
  drawKnownQuickly(renderer, cfg, mayBuild(renderer, cfg.programMsPerFrame));
}

/**
 * Al armar un shader, three.js revisa todas las propiedades de cada nodo para hallar sus hijos, y por cada una mira
 * antes el nombre y la lista de ignorados. Aquí lo que no es un objeto se descarta de una vez: los mismos hijos, en el
 * mismo orden, en la mitad del tiempo.
 */
function listChildrenQuickly(): void {
  const isNode = (value: Node): boolean => !!value && value.isNode === true;
  (THREE.Node.prototype as Node)._getChildren = function (this: Node, ignores?: Set<unknown>) {
    const children: Node[] = [];
    ignores?.add(this);
    for (const property of Object.getOwnPropertyNames(this)) {
      const object = this[property];
      if (!object || (typeof object !== 'object' && typeof object !== 'function')) continue;
      if (property.startsWith('_') || object === this || ignores?.has(object)) continue;
      if (Array.isArray(object)) object.forEach((childNode, index) => isNode(childNode) && children.push({ property, index, childNode }));
      else if (isNode(object)) children.push({ property, childNode: object });
      else if (Object.getPrototypeOf(object) === Object.prototype) {
        for (const index in object) if (!index.startsWith('_') && isNode(object[index])) children.push({ property, index, childNode: object[index] });
      }
    }
    return children;
  };
}

/**
 * Al armar un `If`, three.js 0.186 arma lo de adentro dos veces: la segunda, con lo que devuelve la primera y sin sus
 * notas de lo ya hecho. Un `If` dentro de otro lo duplica de nuevo: el local de una casa, con cuatro, se armaba 16 veces.
 * Es el cambio de three.js 0.187 (PR 34531), no devolver nada: el mismo shader, en la cuarta parte del tiempo. Se quita
 * al pasar a esa versión.
 */
function writeBranchesOnce(): void {
  (THREE.ContextNode.prototype as Node).setup = function (this: Node, builder: Node) {
    const before = builder.addContext(this.value);
    this.node.build(builder);
    builder.setContext(before);
  };
}

/**
 * three.js repasa por cada objeto todos los nodos de su shader, también los comunes a la pasada (que
 * ya están al día desde el primero). Aquí esos se repasan una vez por shader y pasada.
 */
function updateSharedNodesOnce(nodes: Node): void {
  interface Done {
    renderId: number;
    perObject: Node[];
  }
  const states = new WeakMap<object, Done>();
  nodes.updateForRender = (renderObject: Node) => {
    const frame = nodes.getNodeFrameForRender(renderObject);
    const state = renderObject.getNodeBuilderState();
    let done = states.get(state);
    if (done?.renderId === frame.renderId) {
      for (const node of done!.perObject) frame.updateNode(node);
      return;
    }
    if (!done) states.set(state, (done = { renderId: -1, perObject: [] }));
    done.perObject = [];
    for (const node of state.updateNodes) {
      if (node.getUpdateType(frame) === THREE.NodeUpdateType.OBJECT) done.perObject.push(node);
      frame.updateNode(node);
    }
    done.renderId = frame.renderId;
  };
}

/**
 * Los uniformes de las sombras en cascada guardan en su función al que armó el shader, y con él todos
 * sus nodos (unos 4 MB por programa). Con el programa armado ya no hace falta nada suyo.
 */
function forgetBuilders(nodes: Node): void {
  const { _createNodeBuilderState: create } = nodes;
  nodes._createNodeBuilderState = function (builder: Node) {
    const state = create.call(this, builder);
    for (const name of Object.keys(builder)) builder[name] = null;
    return state;
  };
}

/**
 * Los valores comunes de un shader viven mientras lo use alguien, y three.js los cuenta al soltar cada objeto. Pero
 * descuenta también al que se fue antes de dibujarse (esperaba su shader, ver `mayBuild`), que nunca se contó: los
 * soltaba con otros todavía usándolos, y desde ahí fallaba cada cuadro.
 */
function freeOnlyWhatWasUsed(bindings: Node): void {
  const { deleteForRender } = bindings;
  bindings.deleteForRender = (renderObject: Node) => {
    if (bindings.get(renderObject).initialized) deleteForRender.call(bindings, renderObject);
    else bindings.delete(renderObject);
  };
}

/**
 * three.js no deja nada en su lugar si un dibujo falla: cuenta para siempre uno adentro de otro, y como ese número es
 * parte de la clave de sus programas, los escribe todos de nuevo. Aquí queda como estaba antes, y el error sigue.
 */
function recoverFromFailedDraws(renderer: THREE.WebGPURenderer): void {
  const inner = renderer as Node;
  const { _renderScene: render } = inner;
  const kept = ['_callDepth', '_currentRenderContext', '_currentRenderObjectFunction', '_handleObjectFunction', '_renderTarget', '_activeCubeFace', '_activeMipmapLevel'];
  inner._renderScene = function (...args: unknown[]) {
    const { nodeFrame } = this._nodes;
    const { renderId } = nodeFrame;
    const before = kept.map((name) => this[name]);
    try {
      return render.apply(this, args);
    } catch (error) {
      kept.forEach((name, i) => (this[name] = before[i]));
      nodeFrame.renderId = renderId;
      throw error;
    }
  };
}

/** Programas que la tarjeta gráfica todavía compila. */
const compiling = new Set<Promise<unknown>>();
/** De esos, los que hacen falta para entrar: lo que se pidió antes de la primera imagen. */
const missing = new Set<Promise<unknown>>();
let entering = true;
let inBackground = false;

/**
 * `renderer.compileAsync` espera cada programa antes de pedir el siguiente, y con WebGL2 mira si
 * terminó una vez por cuadro. Aquí se piden todos y se espera al final (`allCompiled`): la tarjeta los
 * compila a la vez. Lo que todavía no está listo no se dibuja.
 */
function compileTogether(backend: Node): void {
  const { createRenderPipeline } = backend;
  backend.createRenderPipeline = function (renderObject: Node, promises: Promise<unknown>[] | null) {
    if (promises === null && !inBackground) return createRenderPipeline.call(this, renderObject, null);
    const own: Promise<unknown>[] = [];
    createRenderPipeline.call(this, renderObject, own);
    for (const job of own) {
      compiling.add(job);
      if (entering) missing.add(job);
      void job.finally(() => {
        compiling.delete(job);
        missing.delete(job);
      });
    }
  };
}

/** Espera los programas pedidos hasta ahora. */
export async function allCompiled(): Promise<void> {
  await Promise.all(compiling);
}

/** Lo mismo, si alguien está mirando: con la pantalla de carga puesta la que espera es ella (`stillCompiling`), y aquí se sigue. */
export async function compiledInSight(): Promise<void> {
  if (!entering) await allCompiled();
}

/** Cuántos programas que hacen falta para entrar compila todavía la tarjeta. */
export const stillToCompile = (): number => missing.size;

/** Si algo que hace falta para entrar todavía espera su programa. */
export const stillCompiling = (): boolean => missing.size > 0;

/** Si la tarjeta compila alguno todavía, haga falta para entrar o no. */
export const compilingAny = (): boolean => compiling.size > 0;

/** Ya se entró: lo que se pida desde aquí aparece cuando esté listo. */
export function entered(): void {
  entering = false;
}

/** Si lo que se dibuja ahora puede salir sin lo que todavía no está listo. */
export const inTheBackground = (): boolean => inBackground;

/** Si todavía está puesta la pantalla de carga. */
export const isEntering = (): boolean => entering;

/** Cuántas veces un dibujo dejó un shader para el cuadro siguiente (`mayBuild`). */
let putOff = 0;
export const putOffDraws = (): number => putOff;

/** Como `drawInBackground`, una vez por cuadro hasta que no quede ningún shader por escribir. */
export async function drawUntilWritten(draw: () => void): Promise<void> {
  for (;;) {
    const before = putOff;
    drawInBackground(draw);
    if (putOff === before) return;
    await nextFrame();
  }
}

/** Lo que `draw` necesite compilar se pide sin esperarlo (y no sale en ese dibujo). */
export function drawInBackground(draw: () => void): void {
  inBackground = true;
  try {
    draw();
  } finally {
    inBackground = false;
  }
}

/** Lo contrario, también adentro de `drawInBackground`: si falta el programa se espera, porque ese dibujo no puede faltar. */
export function drawAtOnce(draw: () => void): void {
  const before = inBackground;
  inBackground = false;
  try {
    draw();
  } finally {
    inBackground = before;
  }
}

/**
 * Escribir el shader de algo nuevo toma de 20 a 400 ms: al girar hacia un lugar nuevo se juntaban varios en
 * un cuadro. Ya jugando, los de la imagen del mundo se escriben por partes entre cuadros (`writeInParts`): lo
 * nuevo aparece unos cuadros después. Los de sombra son cortos y comparten un material que cambia con cada
 * objeto: van enteros, los que alcanzan en `budgetMs`, y el resto queda para el siguiente.
 */
function mayBuild(renderer: THREE.WebGPURenderer, budgetMs: number): (renderObject: Node) => boolean {
  const { _nodes: nodes } = renderer as Node;
  const inParts = writeInParts(renderer);
  let used = 0;
  let frame = -1;
  const { _createNodeBuilder: begin, _createNodeBuilderState: end } = nodes;
  let since = 0;
  nodes._createNodeBuilder = function (...args: unknown[]) {
    since = performance.now();
    return begin.apply(this, args);
  };
  nodes._createNodeBuilderState = function (builder: Node) {
    if (inBackground) used += performance.now() - since;
    return end.call(this, builder);
  };
  return (renderObject) => {
    if (entering || !inBackground) return true;
    if (renderObject._nodeBuilderState !== null || nodes.nodeBuilderCache.has(renderObject.initialCacheKey)) return true;
    const { frameId } = nodes.nodeFrame;
    if (frame !== frameId) {
      frame = frameId;
      used = 0;
    }
    if (!inParts(renderObject) && used < budgetMs) return true;
    putOff++;
    return false;
  };
}

/**
 * Escribe de a uno los shaders que un dibujo echó en falta, soltando el cuadro entre etapa y etapa como
 * `compileAsync`. Dice si se encarga de ese: solo de los de la imagen que queda puesta entre cuadros, porque
 * el material pregunta a dónde dibuja mientras se escribe.
 */
function writeInParts(renderer: THREE.WebGPURenderer): (renderObject: Node) => boolean {
  const { _nodes: nodes, _renderContexts: contexts } = renderer as Node;
  const asked = new WeakSet<object>();
  const whole = new WeakSet<object>();
  const line: Node[] = [];
  let busy = false;
  const work = async (): Promise<void> => {
    for (let next = line.shift(); next; next = line.shift()) {
      if (nodes.nodeBuilderCache.has(next.initialCacheKey)) continue;
      // Después del cuadro que lo pidió.
      await giveWay();
      if (contexts.get(renderer.getRenderTarget(), (renderer as Node)._mrt) !== next.context) whole.add(next);
      else await nodes.getForRenderAsync(next).catch(() => whole.add(next));
    }
    busy = false;
  };
  return (renderObject) => {
    if (renderObject.material.isShadowPassMaterial || whole.has(renderObject)) return false;
    if (asked.has(renderObject)) return true;
    asked.add(renderObject);
    line.push(renderObject);
    if (!busy) {
      busy = true;
      void work();
    }
    return true;
  };
}

/**
 * WebGPU no acepta colores ni normales de tres bytes: three.js los pasa a cuatro creando una vista por
 * vértice, y un monumento que recién aparece traba la imagen. Aquí se copian de corrido.
 */
function padQuickly(backend: Node): void {
  const { createAttribute } = backend;
  backend.createAttribute = function (attribute: THREE.BufferAttribute, ...rest: unknown[]) {
    const { array, itemSize, normalized } = attribute;
    const interleaved = (attribute as Node).isInterleavedBufferAttribute;
    if (interleaved || itemSize !== 3 || !normalized || array.BYTES_PER_ELEMENT > 2 || this.get(attribute).buffer) return createAttribute.call(this, attribute, ...rest);
    const padded = new (array.constructor as Uint8ArrayConstructor)((array.length / 3) * 4);
    for (let o = 0, k = 0; o < array.length; o += 3, k += 4) {
      padded[k] = array[o];
      padded[k + 1] = array[o + 1];
      padded[k + 2] = array[o + 2];
    }
    Object.assign(attribute, { array: padded, itemSize: 4 });
    try {
      createAttribute.call(this, attribute, ...rest);
    } finally {
      Object.assign(attribute, { array, itemSize });
    }
    // Como lo anota three.js, por si después se actualiza.
    Object.assign(this.get(attribute), { _itemSize: 3, _paddedItemSize: 4 });
  };
}

/** Las listas de constantes de los dibujos (`bake`) se subían en cada pasada aunque no cambien. */
function skipSameBuffers(backend: Node): void {
  const sent = new WeakMap<object, Float32Array>();
  const { createUniformBuffer, updateBinding } = backend;
  backend.createUniformBuffer = function (binding: Node, ...rest: unknown[]) {
    sent.delete(binding);
    return createUniformBuffer.call(this, binding, ...rest);
  };
  backend.updateBinding = function (binding: Node) {
    if (binding.isUniformsGroup || binding.updateRanges.length) return updateBinding.call(this, binding);
    const values = binding.buffer as Float32Array;
    const last = sent.get(binding);
    if (last?.length === values.length) {
      let k = 0;
      while (k < values.length && last[k] === values[k]) k++;
      if (k === values.length) return;
      last.set(values);
    } else sent.set(binding, values.slice());
    updateBinding.call(this, binding);
  };
}

/** Los valores que cambiaron de un grupo van en una sola subida (three.js hace una por tramo suelto). */
function sendUniformsAtOnce(backend: Node): void {
  const gl = backend.gl as WebGL2RenderingContext;
  const { updateBinding } = backend;
  backend.updateBinding = function (binding: Node) {
    const ranges = binding.updateRanges as { start: number; count: number }[];
    if (!binding.isUniformsGroup || ranges.length < 2) return updateBinding.call(this, binding);
    let start = Infinity;
    let end = 0;
    for (const r of ranges) {
      start = Math.min(start, r.start);
      end = Math.max(end, r.start + r.count);
    }
    const values = binding.buffer as Float32Array;
    gl.bindBuffer(gl.UNIFORM_BUFFER, backend.get(binding).bufferGPU);
    gl.bufferSubData(gl.UNIFORM_BUFFER, start * values.BYTES_PER_ELEMENT, values, start, end - start);
  };
}

/** Enlaza búferes y texturas desde una lista armada una vez por objeto, sin buscar cada uno en mapas. */
function bindQuickly(backend: Node): void {
  const gl = backend.gl as WebGL2RenderingContext;
  const { state } = backend;
  interface Links {
    buffers: { bufferGPU: WebGLBuffer }[];
    textures: { glTextureType: number; textureGPU: WebGLTexture }[];
  }
  const known = new WeakMap<object, Links>();
  const bindBufferBase = state.bindBufferBase;
  state.bindBufferBase = function (target: number, index: number, buffer: WebGLBuffer) {
    if (target !== gl.UNIFORM_BUFFER) return bindBufferBase.call(this, target, index, buffer);
    if (this.currentBoundBufferBases[index] === buffer) return false;
    gl.bindBufferBase(target, index, buffer);
    this.currentBoundBufferBases[index] = buffer;
    return true;
  };
  backend._bindUniforms = (groups: Node[]) => {
    let links = known.get(groups);
    if (!links) {
      links = { buffers: [], textures: [] };
      for (const group of groups) {
        for (const binding of group.bindings) {
          if (binding.isUniformsGroup || binding.isUniformBuffer) links.buffers.push(backend.get(binding));
          else if (binding.isSampledTexture) links.textures.push(backend.get(binding));
        }
      }
      known.set(groups, links);
    }
    const { buffers, textures } = links;
    for (let i = 0; i < buffers.length; i++) state.bindBufferBase(gl.UNIFORM_BUFFER, i, buffers[i].bufferGPU);
    for (let i = 0; i < textures.length; i++) state.bindTexture(textures[i].glTextureType, textures[i].textureGPU, gl.TEXTURE0 + i);
  };
}

/**
 * Dibuja una malla con un VAO que ya trae su índice: three.js lo enlaza aparte en cada dibujo, y busca
 * el VAO por una clave de texto. También suelta los VAO de la geometría que se va: three.js los guarda
 * para siempre, y con ellos la memoria de sus búferes.
 */
function drawQuickly(backend: Node): void {
  const gl = backend.gl as WebGL2RenderingContext;
  const { state, attributeUtils, bufferRenderer: target } = backend;
  interface Vertices {
    vao: WebGLVertexArrayObject;
    index: WebGLBuffer | null;
    key: string;
    /** Los atributos que siguen vivos. */
    left: Set<object>;
  }
  const byObject = new WeakMap<object, Vertices>();
  const byKey = new Map<string, Vertices>();
  const users = new WeakMap<object, Set<Vertices>>();

  const create = (attributes: Node[], indexAttribute: Node | null, index: WebGLBuffer | null): Vertices => {
    const ids = attributes.map((a) => backend.get(a).id);
    const key = `${ids.join()}|${indexAttribute ? backend.get(indexAttribute).id : ''}`;
    let found = byKey.get(key);
    if (!found) {
      // Deja el VAO enlazado.
      const vao = backend._createVao(attributes);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      state.currentVAO = vao;
      state.currentIndex = index;
      const left = new Set<object>(indexAttribute ? [...attributes, indexAttribute] : attributes);
      byKey.set(key, (found = { vao, index, key, left }));
      for (const a of left) {
        const list = users.get(a);
        if (list) list.add(found);
        else users.set(a, new Set([found]));
      }
    }
    return found;
  };

  // Enlazar un índice con un VAO puesto se lo cambiaría a ese VAO.
  const createBuffer = attributeUtils._createBuffer;
  attributeUtils._createBuffer = function (context: unknown, type: number, ...rest: unknown[]) {
    if (type === gl.ELEMENT_ARRAY_BUFFER) state.resetVertexState();
    return createBuffer.call(this, context, type, ...rest);
  };
  const updateAttribute = attributeUtils.updateAttribute;
  attributeUtils.updateAttribute = function (attribute: Node) {
    if (backend.get(attribute.isInterleavedBufferAttribute ? attribute.data : attribute).bufferType === gl.ELEMENT_ARRAY_BUFFER) state.resetVertexState();
    updateAttribute.call(this, attribute);
  };
  const destroyAttribute = attributeUtils.destroyAttribute;
  attributeUtils.destroyAttribute = function (attribute: Node) {
    for (const vertices of users.get(attribute) ?? []) {
      vertices.left.delete(attribute);
      // Las repeticiones de una pieza comparten búferes: el VAO sirve mientras le quede alguno suyo.
      if (vertices.left.size) continue;
      if (state.currentVAO === vertices.vao) state.resetVertexState();
      gl.deleteVertexArray(vertices.vao);
      byKey.delete(vertices.key);
    }
    users.delete(attribute);
    destroyAttribute.call(this, attribute);
  };

  const draw = backend.draw;
  backend.draw = function (renderObject: Node, info: unknown) {
    const { object, material, context, camera } = renderObject;
    const special =
      !object.isMesh || material.wireframe || camera.isArrayCamera || backend.get(context).lastOcclusionObject !== undefined;
    if (special) return draw.call(this, renderObject, info);
    const params = renderObject.getDrawParameters();
    if (params === null) return;

    backend._bindUniforms(renderObject.getBindings());
    state.setMaterial(material, object.matrixWorld.determinantAffine() < 0, renderObject.hardwareClippingPlanes);
    state.useProgram(backend.get(renderObject.pipeline).programGPU);

    const attributes = renderObject.getAttributes();
    const indexAttribute = renderObject.getIndex();
    const indexData = indexAttribute === null ? null : backend.get(indexAttribute);
    const index = indexData === null ? null : indexData.bufferGPU;
    let vertices = byObject.get(attributes);
    if (!vertices || vertices.index !== index) byObject.set(attributes, (vertices = create(attributes, indexAttribute, index)));
    if (state.currentVAO !== vertices.vao) {
      gl.bindVertexArray(vertices.vao);
      state.currentVAO = vertices.vao;
      state.currentIndex = index;
    }

    target.mode = gl.TRIANGLES;
    target.object = object;
    let first = params.firstVertex;
    if (indexData !== null) {
      first *= indexAttribute.array.BYTES_PER_ELEMENT;
      target.index = indexAttribute.count;
      target.type = indexData.type;
    } else target.index = 0;
    backend._draw(object, target, first, params.vertexCount, params.instanceCount, state.currentProgram);
  };
}
