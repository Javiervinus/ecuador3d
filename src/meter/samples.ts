import type * as THREE from 'three/webgpu';
import cfg from '../../config/meter.json';

/** Lo que tarda la tarjeta en pintar el mismo cuadro con 1 y con 4 muestras por píxel (ms). */
export interface SampleCost {
  name: string;
  one: number;
  four: number;
}

const { size, steps, draws, rounds } = cfg.samples;
const format = 'rgba8unorm';
/** `GPUTextureUsage.RENDER_ATTACHMENT` y `GPUBufferUsage`: TypeScript no trae esos nombres. */
const [RENDER_ATTACHMENT, UNIFORM, COPY_DST] = [0x10, 0x40, 0x08];
const step = 'v = fract(sin(v.yzx * 1.37 + v) * 43758.5453);';

/** El mismo trabajo, escrito de las dos maneras. */
const WORKS = {
  'Con bucle': `for (var i = 0u; i < steps; i++) { ${step} }`,
  'Sin bucle': Array<string>(steps).fill(step).join('\n'),
};

const program = (work: string): string => /* wgsl */ `
@group(0) @binding(0) var<uniform> steps: u32;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.5, 1.0);
}
@fragment fn pixel(@builtin(position) at: vec4f) -> @location(0) vec4f {
  var v = vec3f(at.xy * 0.001, f32(steps) * 0.01);
  ${work}
  return vec4f(v, 1.0);
}`;

const middle = (times: number[]): number => times.sort((a, b) => a - b)[times.length >> 1];

/**
 * El juego suaviza los bordes con 4 muestras por píxel, y cada píxel se calcula una sola vez. Safari lo calcula 4 veces
 * si el programa tiene un bucle: con el mismo trabajo escrito con y sin bucle se ve si este teléfono lo hace. Pinta en
 * una textura aparte, con el juego detenido, y alterna los casos para que el calor no favorezca a ninguno. Solo WebGPU.
 */
export async function sampleCosts(renderer: THREE.WebGPURenderer): Promise<SampleCost[] | null> {
  const { device } = renderer.backend as unknown as { device?: GPUDevice | null };
  if (!device) return null;
  const target = (sampleCount: number): GPUTexture => device.createTexture({ size: [size, size], format, sampleCount, usage: RENDER_ATTACHMENT });
  const [flat, soft] = [target(1), target(4)];
  const uniform = device.createBuffer({ size: 4, usage: UNIFORM | COPY_DST });
  device.queue.writeBuffer(uniform, 0, new Uint32Array([steps]));
  const [view, softView] = [flat.createView(), soft.createView()];

  /** Lista para pintar `draws` veces seguidas y decir cuánto tomó cada una. */
  const prepare = async (work: string, count: 1 | 4): Promise<() => Promise<number>> => {
    const module = device.createShaderModule({ code: program(work) });
    const pipeline = await device.createRenderPipelineAsync({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] }, multisample: { count } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });
    const attachment: GPURenderPassColorAttachment = count === 1 ? { view, loadOp: 'clear', storeOp: 'store' } : { view: softView, resolveTarget: view, loadOp: 'clear', storeOp: 'discard' };
    return async () => {
      const from = performance.now();
      for (let i = 0; i < draws; i++) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [attachment] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
      }
      await device.queue.onSubmittedWorkDone();
      return (performance.now() - from) / draws;
    };
  };

  try {
    const cases = await Promise.all(
      Object.entries(WORKS).map(async ([name, work]) => ({ name, one: await prepare(work, 1), four: await prepare(work, 4), times: { one: [] as number[], four: [] as number[] } })),
    );
    // La primera vuelta despierta a la tarjeta y no cuenta.
    for (let round = 0; round <= rounds; round++) {
      for (const { one, four, times } of cases) {
        const [a, b] = [await one(), await four()];
        if (round) (times.one.push(a), times.four.push(b));
      }
    }
    return cases.map(({ name, times }) => ({ name, one: middle(times.one), four: middle(times.four) }));
  } catch (err) {
    console.warn('[medidor]', err);
    return null;
  } finally {
    for (const used of [flat, soft, uniform]) used.destroy();
  }
}
