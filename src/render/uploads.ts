import * as THREE from 'three/webgpu';
import type { Node } from './tsl';

/** Los tipos de búfer de three.js (AttributeType), que no los publica. */
const VERTEX = 1;
const INDEX = 2;

/**
 * Lo que traba la imagen si se hace de una vez (armar mallas, subir texturas y geometría), repartido
 * entre cuadros: cada uno avanza lo que alcanza en `budgetMs`, en el orden en que se pidió. Lo que se
 * pide antes del primer cuadro (la pantalla de carga) se hace en el momento.
 */
export class Uploads {
  private readonly jobs: (() => void)[] = [];
  /** Lo que puede esperar: avanza cuando no queda nada en `jobs`. */
  private readonly spare: (() => void)[] = [];
  private playing = false;

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly budgetMs: number,
  ) {}

  /** Una vez por cuadro. */
  pump(): void {
    this.playing = true;
    const start = performance.now();
    do (this.jobs.shift() ?? this.spare.shift())?.();
    while ((this.jobs.length || this.spare.length) && performance.now() - start < this.budgetMs);
  }

  /** Hace `job` cuando le toque su turno. */
  run<T>(job: () => T, lane = this.jobs): Promise<T> {
    if (!this.playing && lane === this.jobs) return new Promise((resolve) => resolve(job()));
    return new Promise((resolve, reject) => {
      lane.push(() => {
        try {
          resolve(job());
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  /**
   * Un trabajo por pasos: cada cuadro avanza los que caben en su tiempo y sigue en el próximo, antes que lo
   * que se pidió después. Un `yield` por paso; `run` haría uno solo por cuadro.
   */
  steps<T>(job: Generator<void, T>, lane = this.jobs): Promise<T> {
    return new Promise((resolve, reject) => {
      const advance = (): void => {
        try {
          const { done, value } = job.next();
          if (done) resolve(value);
          else if (this.playing) lane.unshift(advance);
          else advance();
        } catch (err) {
          reject(err);
        }
      };
      if (this.playing) lane.push(advance);
      else advance();
    });
  }

  /** Sube las texturas; termina cuando están todas. */
  async textures(list: Iterable<THREE.Texture>): Promise<void> {
    await Promise.all(Array.from(list, (texture) => this.texture(texture, this.jobs)));
  }

  private texture(texture: THREE.Texture, lane: (() => void)[]): Promise<void> {
    let gone = false;
    const release = (): void => {
      gone = true;
    };
    texture.addEventListener('dispose', release);
    return this.run(() => {
      texture.removeEventListener('dispose', release);
      if (!gone) this.renderer.initTexture(texture);
    }, lane);
  }

  /**
   * Sube la geometría y las texturas propias de lo que cuelga de `root`, a la vista o no: si no, cada
   * pieza las sube la primera vez que entra en el cuadro, y al llegar o girar entran decenas juntas.
   */
  tree(root: THREE.Object3D): Promise<void> {
    return this.climb(root, this.jobs);
  }

  /** Lo mismo, sin apuro. */
  treeLater(root: THREE.Object3D): Promise<void> {
    return this.climb(root, this.spare);
  }

  private async climb(root: THREE.Object3D, lane: (() => void)[]): Promise<void> {
    const jobs: Promise<void>[] = [];
    root.traverse((o) => {
      const { geometry, material } = o as Partial<THREE.Mesh>;
      if (geometry) jobs.push(...this.geometry(geometry, lane));
      for (const m of material ? [material].flat() : []) {
        for (const value of Object.values(m.userData)) if (value instanceof THREE.Texture) jobs.push(this.texture(value, lane));
      }
    });
    await Promise.all(jobs);
  }

  private geometry(geometry: THREE.BufferGeometry, lane: (() => void)[]): Promise<void>[] {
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
      this.run(() => {
        if (!gone) attributes.update(buffer, buffer === geometry.index ? INDEX : VERTEX);
      }, lane),
    );
  }
}
