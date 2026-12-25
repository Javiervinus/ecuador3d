import type { ProgramJob, ProgramDone, ProgramOrder } from './programOrder';

/**
 * Un ayudante que arma programas en su propia conexión con la tarjeta. Safari guarda en el sistema cada programa que
 * compila, venga de quien venga: cuando la página pide el mismo, ya está hecho. Aquí se compila con el mismo texto y la
 * misma forma, y se dibuja una vez en una imagen que nadie ve, porque hasta la 27.2 se termina de armar al dibujarlo.
 */

/** TypeScript no trae estos nombres. */
declare const GPUBufferUsage: Record<'UNIFORM' | 'STORAGE' | 'VERTEX', number>;
declare const GPUTextureUsage: Record<'TEXTURE_BINDING' | 'STORAGE_BINDING' | 'RENDER_ATTACHMENT', number>;

const SIDE = 4;
const BYTES = 65536;
const SAMPLED: Record<string, GPUTextureFormat> = { depth: 'depth32float', uint: 'rgba8uint', sint: 'rgba8sint' };

/** Datos vacíos con la forma que pide cada programa. */
class Blanks {
  private readonly made = new Map<string, GPUBuffer | GPUSampler | GPUTextureView>();

  constructor(private readonly device: GPUDevice) {}

  private once<T extends GPUBuffer | GPUSampler | GPUTextureView>(key: string, make: () => T): T {
    let it = this.made.get(key) as T | undefined;
    if (!it) this.made.set(key, (it = make()));
    return it;
  }

  buffer(usage: number): GPUBuffer {
    return this.once(`b${usage}`, () => this.device.createBuffer({ size: BYTES, usage }));
  }

  view(format: GPUTextureFormat, usage: number, sampleCount = 1, dimension: GPUTextureViewDimension = '2d'): GPUTextureView {
    return this.once(`${format} ${usage} ${sampleCount} ${dimension}`, () => {
      const layers = dimension.startsWith('cube') ? 6 : 1;
      const texture = this.device.createTexture({ size: [SIDE, SIDE, layers], format, usage, sampleCount, dimension: dimension === '3d' ? '3d' : '2d' });
      return texture.createView({ dimension });
    });
  }

  /** Lo que va en ese lugar de un grupo. */
  resource({ buffer, sampler, texture, storageTexture }: GPUBindGroupLayoutEntry): GPUBindingResource {
    if (buffer) return { buffer: this.buffer(buffer.type?.includes('storage') ? GPUBufferUsage.STORAGE : GPUBufferUsage.UNIFORM) };
    if (sampler) {
      const compare = sampler.type === 'comparison';
      return this.once(`s${compare}`, () => this.device.createSampler(compare ? { compare: 'less' } : {}));
    }
    if (storageTexture) return this.view(storageTexture.format, GPUTextureUsage.STORAGE_BINDING, 1, storageTexture.viewDimension);
    const { sampleType = 'float', viewDimension, multisampled } = texture ?? {};
    const usage = GPUTextureUsage.TEXTURE_BINDING | (multisampled ? GPUTextureUsage.RENDER_ATTACHMENT : 0);
    return this.view(SAMPLED[sampleType] ?? 'rgba8unorm', usage, multisampled ? 4 : 1, viewDimension);
  }
}

function drawOnce(device: GPUDevice, blanks: Blanks, pipeline: GPURenderPipeline, layouts: GPUBindGroupLayout[], order: ProgramOrder): void {
  const { groups, vertex, fragment, depthStencil, multisample } = order;
  const target = (format: GPUTextureFormat): GPUTextureView => blanks.view(format, GPUTextureUsage.RENDER_ATTACHMENT, multisample?.count);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [...fragment.targets].map((to) => to && { view: target(to.format), loadOp: 'clear', storeOp: 'discard' }),
    depthStencilAttachment: depthStencil && {
      view: target(depthStencil.format),
      ...(depthStencil.format.includes('depth') && { depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' }),
      ...(depthStencil.format.includes('stencil') && { stencilLoadOp: 'clear', stencilStoreOp: 'discard' }),
    },
  });
  pass.setPipeline(pipeline);
  groups.forEach((entries, index) => {
    const own = entries.map((entry) => ({ binding: entry.binding, resource: blanks.resource(entry) }));
    pass.setBindGroup(index, device.createBindGroup({ layout: layouts[index], entries: own }));
  });
  [...(vertex.buffers ?? [])].forEach((_, slot) => pass.setVertexBuffer(slot, blanks.buffer(GPUBufferUsage.VERTEX)));
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

interface Card {
  device: GPUDevice;
  blanks: Blanks;
}

async function open(features: string[]): Promise<Card> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('sin tarjeta');
  const device = await adapter.requestDevice({ requiredFeatures: features as GPUFeatureName[] });
  return { device, blanks: new Blanks(device) };
}

async function build({ device, blanks }: Card, order: ProgramOrder): Promise<string | undefined> {
  const { vertexCode, fragmentCode, groups, vertex, fragment, ...rest } = order;
  device.pushErrorScope('validation');
  const vertexModule = device.createShaderModule({ code: vertexCode });
  const layouts = groups.map((entries) => device.createBindGroupLayout({ entries }));
  const pipeline = await device.createRenderPipelineAsync({
    ...rest,
    layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
    vertex: { ...vertex, module: vertexModule },
    fragment: { ...fragment, module: device.createShaderModule({ code: fragmentCode }) },
  });
  drawOnce(device, blanks, pipeline, layouts, order);
  const [error] = await Promise.all([device.popErrorScope(), device.queue.onSubmittedWorkDone()]);
  return error?.message;
}

let card: Promise<Card> | null = null;

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
const scope = self as unknown as { onmessage: ((event: MessageEvent<ProgramJob>) => void) | null; postMessage(message: ProgramDone): void };

scope.onmessage = async ({ data: { features, order } }: MessageEvent<ProgramJob>): Promise<void> => {
  const opened = await (card ??= open(features)).catch((err) => String(err));
  if (typeof opened === 'string') return scope.postMessage({ error: opened, noCard: true });
  const error = order ? await build(opened, order).catch((err) => String(err)) : undefined;
  scope.postMessage({ error });
};
