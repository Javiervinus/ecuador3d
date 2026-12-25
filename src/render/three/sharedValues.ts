import * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

/** Un nodo que se repasa una vez por pasada (o por cuadro) y no por objeto, y cuándo se repasó. */
interface Turn {
  node: Node;
  perFrame: boolean;
  at: number;
}

/** Los nodos de un shader: los comunes (cada uno con su `Turn`, el mismo en todos los shaders) y los demás. */
interface Plan {
  nodes: unknown;
  turns: Turn[];
  others: Node[];
  perObject: Node[];
  /** De `perObject`, los que solo dan valores propios del objeto: no hacen falta si esos ya están subidos. */
  own: Node[];
  renderId: number;
}

/** El uniforme donde un nodo que se repasa por objeto deja su valor; `null` si no se sabe. */
const targetOf = (node: Node): Node | null => (node.getValueFromReference ? node.node : node.uniformNode ? node.uniformNode : node.isUniformNode && !node.isTextureNode ? node : null);

/** Un valor común, leído una vez por pasada: `version` cambia solo si cambió él. */
interface Value {
  /** Como lo guarda la tarjeta: una matriz de 3 × 3 ocupa cuatro columnas de tres. */
  now: Float64Array;
  version: number;
  at: number;
}

const FLOATS = 0;
const INTS = 1;
const UINTS = 2;

/** Su lugar dentro del grupo de un shader. */
interface Place {
  uniform: Node;
  value: Value;
  offset: number;
  kind: number;
  seen: number;
}

const put = (value: Value, k: number, v: number): void => {
  if (value.now[k] === v) return;
  value.now[k] = v;
  value.version++;
};

/** Lee el valor de un uniforme y anota si cambió. */
function read(value: Value, uniform: Node): void {
  const v = uniform.getValue();
  if (uniform.isMatrix4Uniform) for (let k = 0; k < 16; k++) put(value, k, v.elements[k]);
  else if (uniform.isMatrix3Uniform) for (let k = 0; k < 9; k++) put(value, k + Math.floor(k / 3), v.elements[k]);
  else if (uniform.isNumberUniform) put(value, 0, v);
  else if (uniform.isColorUniform) {
    put(value, 0, v.r);
    put(value, 1, v.g);
    put(value, 2, v.b);
  } else {
    put(value, 0, v.x);
    put(value, 1, v.y);
    if (uniform.isVector2Uniform) return;
    put(value, 2, v.z);
    if (uniform.isVector4Uniform) put(value, 3, v.w);
  }
}

const SIZE = (u: Node): number => (u.isMatrix4Uniform ? 16 : u.isMatrix3Uniform ? 11 : u.isVector4Uniform ? 4 : u.isVector3Uniform || u.isColorUniform ? 3 : u.isVector2Uniform ? 2 : u.isNumberUniform ? 1 : 0);

/**
 * Los valores comunes a una pasada (la cámara, el sol, la niebla…) van en un grupo por shader, y three.js 0.186.1
 * repasa y compara cada uno en cada grupo: unos 70 shaders por 34 valores, en cada pasada. Aquí cada valor se repasa
 * y se compara una vez por pasada; un grupo solo copia los que cambiaron y los sube en una escritura, no en una por
 * tramo suelto. Lo que llega a la tarjeta es lo mismo. `render.shareValues` en falso (config/game.json) lo apaga,
 * también en marcha.
 */
export function shareValues(renderer: Node, cfg: { shareValues: boolean }): void {
  const { _nodes: nodes, _bindings: bindings, backend } = renderer;
  const plain = THREE.Node.prototype.updateReference;
  const turns = new WeakMap<object, Turn>();
  const plans = new WeakMap<object, Plan>();

  const turnOf = (node: Node, perFrame: boolean): Turn => {
    let turn = turns.get(node);
    if (!turn) turns.set(node, (turn = { node, perFrame, at: -1 }));
    return turn;
  };

  const planOf = (state: Node, frame: Node): Plan => {
    const plan: Plan = { nodes: state.updateNodes, turns: [], others: [], perObject: [], own: [], renderId: -1 };
    for (const node of state.updateNodes) {
      const type = node.getUpdateType(frame);
      if (type === THREE.NodeUpdateType.OBJECT) {
        const shared = targetOf(node)?.groupNode?.shared as boolean | undefined;
        // De algo fijo (la luz, su sombra) y para el grupo común: igual para todos en la pasada.
        if (shared && node.getValueFromReference && node.object) plan.turns.push(turnOf(node, false));
        else (shared === false ? plan.own : plan.perObject).push(node);
      } else if (type === THREE.NodeUpdateType.NONE) continue;
      // Los que miran otra cosa además del cuadro (el material, el renderer) los lleva three.js.
      else if (node.updateReference !== plain) plan.others.push(node);
      else plan.turns.push(turnOf(node, type === THREE.NodeUpdateType.FRAME));
    }
    plans.set(state, plan);
    return plan;
  };

  const updateForRender = nodes.updateForRender;
  const update = (renderObject: Node, own: boolean): void => {
    if (!cfg.shareValues) return updateForRender.call(nodes, renderObject);
    const frame = nodes.getNodeFrameForRender(renderObject);
    const state = renderObject.getNodeBuilderState();
    let plan = plans.get(state);
    if (plan?.nodes !== state.updateNodes) plan = planOf(state, frame);
    const { perObject, own: rest } = plan!;
    const { renderId, frameId } = frame;
    if (plan!.renderId !== renderId) {
      const { turns: list, others } = plan!;
      for (let i = 0; i < list.length; i++) {
        const turn = list[i];
        const id = turn.perFrame ? frameId : renderId;
        if (turn.at === id) continue;
        frame.updateNode(turn.node);
        turn.at = id;
      }
      for (let i = 0; i < others.length; i++) frame.updateNode(others[i]);
      plan!.renderId = renderId;
    }
    for (let i = 0; i < perObject.length; i++) frame.updateNode(perObject[i]);
    if (own) for (let i = 0; i < rest.length; i++) frame.updateNode(rest[i]);
  };
  nodes.updateForRender = (renderObject: Node) => update(renderObject, true);
  // Para un objeto que ya tiene subido lo suyo (render/three/quickDraw.ts).
  nodes.updateCommonForRender = (renderObject: Node) => update(renderObject, false);

  const values = new WeakMap<object, Value>();
  const { createUniformBuffer } = backend;
  backend.createUniformBuffer = function (binding: Node, ...rest: unknown[]) {
    createUniformBuffer.call(this, binding, ...rest);
    if (binding.isNodeUniformsGroup && binding.groupNode.shared && binding.uniforms.every((u: Node) => SIZE(u) > 0)) shareGroup(binding, values, cfg);
  };

  // Qué grupos comunes tiene un objeto, sin buscarlos entre sus texturas cada vez.
  const shared = new WeakMap<object, { binding: Node; version: number }[]>();
  const entries = new WeakMap<object, { binding: Node; version: number }>();
  const updateShared = bindings.updateSharedForRender;
  bindings.updateSharedForRender = (renderObject: Node) => {
    if (!cfg.shareValues) return updateShared.call(bindings, renderObject);
    const groups = bindings.getForRender(renderObject);
    let list = shared.get(groups);
    if (!list) {
      list = [];
      for (const { bindings: all } of groups) {
        for (const binding of all) {
          if (!((binding.isNodeUniformsGroup || binding.isNodeUniformBuffer) && binding.groupNode.shared)) continue;
          let entry = entries.get(binding);
          if (!entry) entries.set(binding, (entry = { binding, version: -1 }));
          list.push(entry);
        }
      }
      shared.set(groups, list);
    }
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const { binding } = entry;
      const { version } = binding.groupNode;
      if (entry.version === version) continue;
      entry.version = version;
      if (binding.update()) backend.updateBinding(binding);
      if (binding.updateRanges.length > 0) binding.clearUpdateRanges();
    }
  };
}

/** Cambia cómo un grupo común revisa sus valores: los ya leídos en esta pasada, y un solo tramo que subir. */
function shareGroup(binding: Node, values: WeakMap<object, Value>, cfg: { shareValues: boolean }): void {
  const { groupNode } = binding;
  const compare = binding.update;
  const range = { start: 0, count: 0 };
  let places: Place[] | null = null;
  let views: (Float32Array | Int32Array | Uint32Array)[] = [];

  const settle = (): Place[] => {
    const floats = binding.buffer as Float32Array;
    views = [floats, new Int32Array(floats.buffer), new Uint32Array(floats.buffer)];
    return binding.uniforms.map((uniform: Node): Place => {
      const { node } = uniform.nodeUniform;
      let value = values.get(node);
      if (!value) values.set(node, (value = { now: new Float64Array(SIZE(uniform)).fill(NaN), version: 0, at: -1 }));
      const type = uniform.getType() as string;
      const kind = /^(int|ivec)/.test(type) ? INTS : /^(uint|uvec)/.test(type) ? UINTS : FLOATS;
      return { uniform, value, offset: uniform.offset, kind, seen: -1 };
    });
  };

  binding.update = function (): boolean {
    if (!cfg.shareValues) return compare.call(this);
    places ??= settle();
    const { version } = groupNode;
    const last = binding.values as number[];
    let from = Infinity;
    let to = 0;
    for (let i = 0; i < places.length; i++) {
      const place = places[i];
      const { value } = place;
      if (value.at !== version) {
        read(value, place.uniform);
        value.at = version;
      }
      if (place.seen === value.version) continue;
      place.seen = value.version;
      const { now } = value;
      const { offset } = place;
      const view = views[place.kind];
      for (let k = 0; k < now.length; k++) {
        const v = now[k];
        // El hueco al final de cada columna de una matriz de 3 × 3.
        if (Number.isNaN(v)) continue;
        view[offset + k] = v;
        last[offset + k] = v;
      }
      from = Math.min(from, offset);
      to = Math.max(to, offset + now.length);
    }
    if (to === 0) return false;
    range.start = from;
    range.count = to - from;
    binding.updateRanges.push(range);
    return true;
  };
}
