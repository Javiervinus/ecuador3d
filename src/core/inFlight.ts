import type { GameConfig } from './types';

type AtOnce = GameConfig['streaming']['atOnce'];
type Piece = Exclude<keyof AtOnce, 'megabytes'>;

/**
 * Bajar, descomprimir, armar y subir ocupan varias veces lo que la pieza ocupa después, y si coinciden muchas, el
 * teléfono cierra la página. Aquí hacen fila: pasan juntas las que suman hasta `megabytes`, primero la que antes
 * hará falta, y una que no cabe pasa sola. Mientras se entra al juego no hay fila, que ahí manda el tiempo.
 */
export class InFlight {
  private used = 0;
  private readonly line = new Set<{ megabytes: number; due: () => number; go: () => void }>();

  constructor(
    private readonly cfg: AtOnce,
    private readonly playing = () => document.querySelector('.loading.done') !== null,
  ) {}

  /** Espera su turno y devuelve cómo dejarlo. `due`: en cuántos segundos hará falta; sin él entra ya, que alguien espera por ella (un viaje). */
  async enter(piece: Piece, due?: () => number): Promise<() => void> {
    const megabytes = this.cfg[piece];
    if (!due || !this.playing() || (!this.line.size && this.fits(megabytes))) this.used += megabytes;
    else await new Promise<void>((go) => this.line.add({ megabytes, due, go }));
    return () => {
      this.used -= megabytes;
      for (let next = this.first(); next && this.fits(next.megabytes); next = this.first()) {
        this.line.delete(next);
        this.used += next.megabytes;
        next.go();
      }
    };
  }

  private first() {
    let best = null;
    let least = Infinity;
    for (const item of this.line) {
      const due = item.due();
      if (!best || due < least) [best, least] = [item, due];
    }
    return best;
  }

  private fits(megabytes: number): boolean {
    return !this.used || this.used + megabytes <= this.cfg.megabytes;
  }
}
