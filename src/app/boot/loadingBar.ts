import type { Hud } from '../../ui/hud';

/** Lo que falta hasta la primera imagen: la barra llega a `end` (0…1), y el resto es de lo cercano (ver entryGate.ts). */
export class LoadingBar {
  private progress = 0;

  constructor(
    private readonly hud: Hud,
    private readonly end: number,
    private readonly label: string,
  ) {
    hud.setLoading(0, label);
  }

  /** `job` es `weight` de la barra (0…1): avanza cuando termina. */
  async step<T>(weight: number, job: Promise<T>): Promise<T> {
    const value = await job;
    this.progress += weight;
    this.say(this.label);
    return value;
  }

  say(label: string): void {
    this.hud.setLoading(this.progress * this.end, label);
  }
}
