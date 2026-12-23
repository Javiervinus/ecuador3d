import type { Settings } from '../core/settings';
import type { GameConfig } from '../core/types';
import type { SolidKind } from '../vehicles/solids';

/** Varios choques seguidos con algo que se puede apagar: una sola vez por dispositivo, avisa dónde. */
export class CrashHint {
  private readonly times: number[] = [];
  private last = 0;
  private clock = 0;
  private done: boolean;

  constructor(
    private readonly cfg: GameConfig['settings']['hint'],
    private readonly settings: Settings,
    private readonly show: () => void,
  ) {
    this.done = settings.knows(cfg.options);
  }

  /** Cada cuadro manejando: `hits` son los choques que lleva el carro con cada cosa. */
  update(dt: number, hits: Readonly<Record<SolidKind, number>>): void {
    if (this.done) return;
    this.clock += dt;
    const total = hits.cars + hits.props;
    if (total === this.last) return;
    this.last = total;
    const { times, cfg } = this;
    times.push(this.clock);
    if (times.length > cfg.hits) times.shift();
    if (times.length < cfg.hits || this.clock - times[0] > cfg.seconds) return;
    this.done = true;
    // Quien ya encontró los ajustes no lo necesita.
    if (this.settings.knows(cfg.options)) return;
    this.settings.hinted();
    this.show();
  }
}
