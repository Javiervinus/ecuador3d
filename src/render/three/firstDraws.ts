import type * as THREE from 'three/webgpu';
import { wait } from '../../core/retry';
import { type HelpersConfig, ProgramHelpers } from './programHelpers';
import type { ProgramOrder } from './programOrder';
import { inTheBackground } from './shortcuts';
import type { Node } from '../tsl';

/** config/render.json → firstDraws */
export interface FirstDraws {
  /** Cuántos programas se dibujan por primera vez en un cuadro, a lo más. */
  perFrame: number;
  /** Lo mismo con los que ya dejó hechos un ayudante, que cuestan mucho menos. */
  perFrameReady: number;
  /** Cuánto espera un programa a que termine el anterior, a lo más (s): si uno no vuelve, los demás siguen. */
  waitSeconds: number;
  /** Solo en el navegador cuyo nombre lleva esto (todos los de iPhone usan el motor de Safari); vacío, en todos. */
  only: string;
  /** Con esto en la tarjeta no hace falta nada: Safari lo trae desde la 27.3, la primera que los compila a la vez y aparte. */
  solvedWith: string;
  helpers: Omit<HelpersConfig, 'waitSeconds'>;
}

let held = 0;
let limited = false;
/** Si cada cuadro estrena pocos programas: entonces conviene empezar a dibujar cuanto antes. */
export const debutsAreSlow = (): boolean => limited;
/** Cuántos dibujos quedaron para el cuadro siguiente porque estrenaban un programa de más. */
export const heldDraws = (): number => held;

/**
 * Lo que un ayudante necesita saber de cada programa se anota cuando la página crea sus partes: de un `GPUShaderModule`
 * o de un `GPUPipelineLayout` ya hechos no se puede leer nada.
 */
function writeOrders(device: Node): (descriptor: Node) => ProgramOrder | null {
  const codes = new WeakMap<object, string>();
  const entries = new WeakMap<object, GPUBindGroupLayoutEntry[]>();
  const groups = new WeakMap<object, GPUBindGroupLayoutEntry[][]>();
  const note = (method: string, keep: (made: object, descriptor: Node) => void): void => {
    const make = device[method];
    device[method] = (descriptor: Node): object => {
      const made = make.call(device, descriptor);
      keep(made, descriptor);
      return made;
    };
  };
  note('createShaderModule', (module, { code }) => codes.set(module, code));
  note('createBindGroupLayout', (layout, descriptor) => entries.set(layout, [...descriptor.entries]));
  note('createPipelineLayout', (layout, { bindGroupLayouts }) => {
    const own = [...bindGroupLayouts].map((it: object) => entries.get(it));
    if (own.every((it) => it)) groups.set(layout, own as GPUBindGroupLayoutEntry[][]);
  });
  return ({ vertex: { module: vertexModule, ...vertex }, fragment, layout, primitive, depthStencil, multisample }) => {
    const vertexCode = codes.get(vertexModule);
    const fragmentCode = fragment && codes.get(fragment.module);
    const own = groups.get(layout);
    if (!vertexCode || !fragmentCode || !own) return null;
    const { module: _, ...rest } = fragment;
    return { vertexCode, fragmentCode, groups: own, vertex, fragment: rest, primitive, depthStencil, multisample };
  };
}

/**
 * Hasta Safari 27.2, `createRenderPipelineAsync` traba igual que la otra: el programa se compila en la misma fila que
 * atiende las subidas y los cuadros, y se termina de armar en su primer dibujo (bugs.webkit.org 324043, arreglado en
 * la 27.3, `solvedWith`). Aquí los hacen antes unos ayudantes, varios a la vez, cada uno en su propia fila; lo que ellos no puedan se
 * pide de a uno. Y en cada cuadro se estrenan a lo más `perFrame`: lo demás sale en los que siguen.
 * Lo que no puede faltar en su dibujo (`drawAtOnce`, los pases de pantalla completa) no espera.
 */
export function installFirstDraws(renderer: THREE.WebGPURenderer, cfg: FirstDraws): void {
  const { backend } = renderer as unknown as Node;
  const { device } = backend;
  if (!backend.isWebGPUBackend || cfg.perFrame <= 0 || !navigator.userAgent.includes(cfg.only) || device.features.has(cfg.solvedWith)) return;
  limited = true;
  const ask = device.createRenderPipelineAsync;
  const orderOf = writeOrders(device);
  const helpers = cfg.helpers.count > 0 ? new ProgramHelpers([...device.features], { ...cfg.helpers, waitSeconds: cfg.waitSeconds }) : null;
  const ready = new WeakSet<object>();
  let last: Promise<unknown> = Promise.resolve();
  const inLine = (own: Node): Promise<object> => {
    const job = last.then(() => ask.call(device, own));
    // La espera cuenta desde que le toca: contada desde el pedido, a los cinco segundos se soltaban todos los de la fila juntos.
    last = last.then(() => Promise.race([job.catch(() => {}), wait(cfg.waitSeconds)]));
    return job;
  };
  device.createRenderPipelineAsync = async (descriptor: Node): Promise<object> => {
    // three.js vuelve a usar el mismo pedido para el siguiente: `multisample` lo cambia adentro.
    const own = { ...descriptor, multisample: { ...descriptor.multisample } };
    const order = helpers && orderOf(own);
    if (!order || !(await helpers.make(order))) return inLine(own);
    const pipeline = await ask.call(device, own);
    ready.add(pipeline);
    return pipeline;
  };
  spreadFirstDraws(renderer, cfg, ready);
}

/** En cada cuadro entran pocos programas nuevos; `ready` son los que ya vienen hechos. */
function spreadFirstDraws(renderer: THREE.WebGPURenderer, { perFrame, perFrameReady }: FirstDraws, ready: WeakSet<object>): void {
  const { backend, _pipelines: pipelines, _nodes: nodes } = renderer as unknown as Node;
  const { isReady } = pipelines;
  const drawn = new WeakSet<object>();
  let frame = -1;
  /** La parte del cuadro que queda: cada estreno gasta la suya. */
  let left = 0;
  pipelines.isReady = function (renderObject: Node): boolean {
    if (!isReady.call(this, renderObject)) return false;
    const program = this.get(renderObject).pipeline;
    if (drawn.has(program)) return true;
    const { frameId } = nodes.nodeFrame;
    if (frame !== frameId) {
      frame = frameId;
      left = 1;
    }
    if (left <= 0 && inTheBackground()) {
      held++;
      return false;
    }
    left -= 1 / (ready.has(backend.get(program).pipeline) ? perFrameReady : perFrame);
    drawn.add(program);
    return true;
  };
}
