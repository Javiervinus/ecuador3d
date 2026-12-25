import * as THREE from 'three/webgpu';
import type { FrameBudget, Line, Steps } from '../core/frameBudget';
import type { Node } from './tsl';

/** Los tipos de búfer de three.js (AttributeType), que no los publica. */
const VERTEX = 1;
const INDEX = 2;

/** Lo que una textura pasa a la tarjeta gráfica. */
function weight({ image, mipmaps }: THREE.Texture): number {
  const levels = (mipmaps as { data?: ArrayBufferView }[] | undefined)?.filter((m) => m.data);
  if (levels?.length) return levels.reduce((sum, m) => sum + m.data!.byteLength, 0);
  const { data, width = 0, height = 0 } = (image ?? {}) as { data?: ArrayBufferView; width?: number; height?: number };
  return data?.byteLength ?? width * height * 4;
}

/** Lo que se sube a la tarjeta gráfica, y lo que se arma para subirlo, por turnos (core/frameBudget.ts). */
export class Uploads {
  private readonly jobs: Line;
  /** Lo que puede esperar: avanza cuando no queda nada más. */
  private readonly spare: Line;
  /** Las texturas que ya esperan su turno, y en qué fila. */
  private readonly asked = new Map<THREE.Texture, { version: number; line: Line; done: Promise<void> }>();

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly budget: FrameBudget,
  ) {
    this.jobs = budget.line('uploads', 1);
    this.spare = budget.line('spare uploads', Infinity);
  }

  /** Una fila propia para algo que hará falta en `due` segundos. */
  line(who: string, due: number): Line {
    return this.budget.line(who, due);
  }

  /** Hace `job` cuando le toque su turno. */
  run<T>(job: () => T, line = this.jobs): Promise<T> {
    return line.run(job);
  }

  /** Un trabajo por pasos, antes que lo que se pida después. */
  steps<T>(job: Steps<T>): Promise<T> {
    return this.jobs.steps(job);
  }

  /** Sube las texturas en los turnos de `line`; termina cuando están todas. */
  async textures(list: Iterable<THREE.Texture>, line = this.jobs): Promise<void> {
    await Promise.all(Array.from(list, (texture) => this.texture(texture, line)));
  }

  private texture(texture: THREE.Texture, line: Line): Promise<void> {
    const { version } = texture;
    const { _textures: textures } = this.renderer as Node;
    // Muchas mallas comparten la misma (el atlas de letreros): cada una la pediría entera, y se llevaría el cuadro sin mandar nada.
    if (textures.has(texture) && textures.get(texture).version === version) return Promise.resolve();
    const known = this.asked.get(texture);
    if (known && known.version === version && known.line.due <= line.due) return known.done;
    const asked = { version, line, done: Promise.resolve() };
    let gone = false;
    const forget = (): void => {
      if (this.asked.get(texture) === asked) this.asked.delete(texture);
    };
    const release = (): void => {
      gone = true;
      forget();
    };
    texture.addEventListener('dispose', release);
    this.asked.set(texture, asked);
    asked.done = line.run(() => {
      texture.removeEventListener('dispose', release);
      forget();
      if (!gone) this.renderer.initTexture(texture);
    }, weight(texture));
    return asked.done;
  }

  /**
   * Sube la geometría y las texturas propias de lo que cuelga de `root`, a la vista o no: si no, cada
   * pieza las sube la primera vez que entra en el cuadro, y al llegar o girar entran decenas juntas.
   */
  tree(root: THREE.Object3D, line = this.jobs): Promise<void> {
    return this.climb(root, line);
  }

  /** Lo mismo, sin apuro. */
  treeLater(root: THREE.Object3D): Promise<void> {
    return this.climb(root, this.spare);
  }

  private async climb(root: THREE.Object3D, line: Line): Promise<void> {
    const jobs: Promise<void>[] = [];
    root.traverse((o) => {
      const { geometry, material } = o as Partial<THREE.Mesh>;
      if (geometry) jobs.push(...this.geometry(geometry, line));
      for (const m of material ? [material].flat() : []) {
        for (const value of Object.values(m.userData)) if (value instanceof THREE.Texture) jobs.push(this.texture(value, line));
      }
    });
    await Promise.all(jobs);
  }

  private geometry(geometry: THREE.BufferGeometry, line: Line): Promise<void>[] {
    const { _attributes: attributes } = this.renderer as Node;
    const buffers = [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])].filter((b) => !attributes.has(b));
    if (!buffers.length) return [];
    let gone = false;
    // three.js solo borra lo que llegó a dibujarse.
    const release = (): void => {
      gone = true;
      geometry.removeEventListener('dispose', release);
      for (const buffer of buffers) attributes.delete(buffer);
    };
    geometry.addEventListener('dispose', release);
    return buffers.map((buffer) =>
      line.run(() => {
        if (!gone) attributes.update(buffer, buffer === geometry.index ? INDEX : VERTEX);
      }, buffer.array.byteLength),
    );
  }
}
