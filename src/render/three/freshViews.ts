import type * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

/** config/game.json → render.freshViews */
export interface FreshViews {
  /** Cada cuánto se renueva la vista de una textura (s). 0: nunca. */
  seconds: number;
  /** Cuántos grupos, a lo más, por pasada: los que nacieron juntos no se renuevan todos en el mismo cuadro. */
  perPass: number;
  /** Solo en el navegador cuyo nombre lleva esto (todos los de iPhone usan el motor de Safari); vacío, en todos. */
  only: string;
}

interface Turn {
  group: WeakRef<Node>;
  at: number;
}

/**
 * Safari anota en cada vista de textura (`GPUTextureView`) un número por cada pasada en que se usa, y hasta la 27.3
 * no lo borra mientras la vista viva: con dos pasadas por cuadro a 60 cuadros, medio MB por textura a los 3 minutos,
 * hasta que iOS mata el proceso gráfico (bugs.webkit.org 329399 y 331130). three.js 0.186.1 crea la vista una vez y
 * la guarda. Aquí cada grupo (`GPUBindGroup`) se vuelve a armar cada tanto, con vistas nuevas: las viejas quedan sin
 * dueño y se van con su lista. La imagen es la misma.
 *
 * Las vistas donde se dibuja (el lienzo, las sombras, el cielo) también anotan una por pasada. Esas las guarda la
 * superficie, no un grupo: se le quitan, y three.js las crea al empezar esa misma pasada.
 */
export function installFreshViews(renderer: THREE.WebGPURenderer, cfg: FreshViews, now = () => performance.now()): void {
  const { backend } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend || cfg.seconds <= 0 || !navigator.userAgent.includes(cfg.only)) return;
  const { bindingUtils: utils } = backend;
  const { createBindGroup } = utils;
  const { beginRender } = backend;
  const life = cfg.seconds * 1000;
  /** Los grupos con texturas, del que se armó primero al último. Sin retenerlos: el que ya nadie usa se va. */
  const queue: Turn[] = [];
  /** El último turno de cada grupo: los de antes ya no valen. */
  const last = new WeakMap<object, Turn>();
  /** De cuándo son las vistas guardadas de cada textura. */
  const seen = new WeakMap<object, number>();

  utils.createBindGroup = function (group: Node, layout: unknown) {
    const at = now();
    let textures = false;
    for (const { isSampledTexture, texture } of group.bindings) {
      if (!isSampledTexture) continue;
      textures = true;
      const data = backend.get(texture);
      const since = seen.get(data);
      // Un grupo no toma una vista a la que ya le queda poco: así ninguna dura más de una vez y media `seconds`.
      if (since !== undefined && at - since < life / 2) continue;
      if (since !== undefined) for (const key of Object.keys(data)) if (key.startsWith('view-')) delete data[key];
      seen.set(data, at);
    }
    if (textures) {
      const turn = { group: new WeakRef<Node>(group), at };
      last.set(group, turn);
      queue.push(turn);
    }
    return createBindGroup.call(this, group, layout);
  };

  const renew = (group: Node): void => {
    const data = backend.get(group);
    // Si se soltó una de sus texturas, three.js lo arma de nuevo cuando lo vuelva a usar.
    const whole = group.bindings.every((b: Node) => !b.isSampledTexture || (b.texture && backend.get(b.texture).texture));
    if (!data.group || !data.layout || !whole) return;
    const old = data.group;
    data.group = utils.createBindGroup(group, data.layout.layoutGPU);
    if (!data.groups) return;
    // Los que guarda para otras texturas del mismo objeto se arman cuando toquen; el de ahora queda en su lugar.
    for (const key of Object.keys(data.groups)) {
      if (data.groups[key] === old) data.groups[key] = data.group;
      else {
        delete data.groups[key];
        delete data.versions[key];
      }
    }
  };

  /** Desde cuándo dibuja cada superficie en las vistas que tiene. */
  const drawn = new WeakMap<object, number>();
  const renewSurface = ({ renderTarget }: Node, at: number): void => {
    const data = backend.get(renderTarget ?? renderer.getCanvasTarget());
    const since = drawn.get(data);
    if (since !== undefined && at - since < life) return;
    drawn.set(data, at);
    if (since !== undefined) data[renderTarget ? 'descriptors' : 'descriptor'] = undefined;
  };

  backend.beginRender = function (context: Node) {
    const at = now();
    renewSurface(context, at);
    for (let left = cfg.perPass; left > 0 && queue.length && at - queue[0].at >= life; ) {
      const turn = queue.shift()!;
      const group = turn.group.deref();
      if (!group || last.get(group) !== turn) continue;
      renew(group);
      left--;
    }
    beginRender.call(this, context);
  };
}
