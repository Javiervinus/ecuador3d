import type { Frame, Now } from './frame';

/** Lo que hace un sistema en un cuadro. */
export interface Row {
  readonly name: string;
  update(frame: Frame): void;
  /** También en pausa, cuando algo cambió a la vista (la hora, el tamaño de la ventana). */
  readonly paused?: true;
}

/** El mundo entero, fila por fila, en el orden en que se le dan. */
export class World {
  private readonly still: readonly Row[];

  constructor(
    private readonly now: Pick<Now, 'advance' | 'hold'>,
    private readonly rows: readonly Row[],
  ) {
    this.still = rows.filter((row) => row.paused);
  }

  /** Un cuadro jugando, de `dt` segundos. */
  update(dt: number): void {
    const frame = this.now.advance(dt);
    for (const row of this.rows) row.update(frame);
  }

  /** En pausa: solo la luz y lo que depende de la hora. */
  show(): void {
    const frame = this.now.hold();
    for (const row of this.still) row.update(frame);
  }
}
