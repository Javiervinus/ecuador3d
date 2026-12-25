import type { WebGPURenderer } from 'three/webgpu';
import { again } from '../../core/retry';
import { Signal } from '../../core/signal';
import { loadMaterials, type MaterialStep } from '../../render/materialArray';
import type { Uploads } from '../../render/uploads';

const steps = (): Record<MaterialStep, Signal> => ({ color: new Signal(), surface: new Signal(), fine: new Signal() });

/** El dibujo del suelo y de las casas llega por pasos, y cada uno espera su turno. */
export class MaterialTurns {
  private readonly turn = steps();
  private readonly done = steps();
  /** Terminó del todo, o ya no va a llegar más. */
  private readonly over: Promise<void>;

  constructor(renderer: WebGPURenderer, uploads: Uploads) {
    const { color, surface, fine } = this.turn;
    this.over = again(() => loadMaterials(renderer, uploads, { color: color.given, surface: surface.given, fine: fine.given }, (step) => this.done[step].give())).catch(
      (err: unknown) => console.error('Materiales:', err),
    );
  }

  /** Da su turno a un paso, y espera a que termine (o a que ya no vaya a llegar). */
  bring(step: MaterialStep): Promise<void> {
    this.turn[step].give();
    return Promise.race([this.done[step].given, this.over]);
  }
}
