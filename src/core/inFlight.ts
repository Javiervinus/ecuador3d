import type { GameConfig } from './types';

type AtOnce = GameConfig['streaming']['atOnce'];
type Piece = Exclude<keyof AtOnce, 'megabytes'>;

/**
 * Bajar, descomprimir, armar y subir ocupan varias veces lo que la pieza ocupa después, y si coinciden muchas, el
 * teléfono cierra la página. Aquí hacen fila: pasan juntas las que suman hasta `megabytes`, en el orden en que
 * llegaron, y una que no cabe pasa sola. Mientras se entra al juego no hay fila, que ahí manda el tiempo.
 */
export class InFlight {
  private used = 0;
  private readonly line: { megabytes: number; go: () => void }[] = [];

  constructor(
    private readonly cfg: AtOnce,
    private readonly playing = () => document.querySelector('.loading.done') !== null,
  ) {}

  /** Espera su turno y devuelve cómo dejarlo. `urgent`: entra ya, que alguien espera por ella (un viaje). */
  async enter(piece: Piece, urgent = false): Promise<() => void> {
    const megabytes = this.cfg[piece];
    if (urgent || !this.playing() || (!this.line.length && this.fits(megabytes))) this.used += megabytes;
    else await new Promise<void>((go) => this.line.push({ megabytes, go }));
    return () => {
      this.used -= megabytes;
      while (this.line.length && this.fits(this.line[0].megabytes)) {
        const next = this.line.shift()!;
        this.used += next.megabytes;
        next.go();
      }
    };
  }

  private fits(megabytes: number): boolean {
    return !this.used || this.used + megabytes <= this.cfg.megabytes;
  }
}
