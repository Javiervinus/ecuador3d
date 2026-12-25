import { wait } from '../core/retry';
import { element } from './element';

/** Lo que tarda en cerrarse y en abrirse (s). */
const FADE = 0.18;

/** El telón de los viajes: tapa el juego mientras se cambia de sitio, y dice a dónde se va. */
export class Curtain {
  private readonly veil = element('curtain');
  private readonly place = element('curtain-place');

  /** `hold`: mientras está cerrado, las teclas y los dedos no llegan al juego. */
  constructor(private readonly hold: (on: boolean) => void) {
    this.veil.style.transitionDuration = `${FADE}s`;
  }

  async close(label = ''): Promise<void> {
    this.place.textContent = label;
    this.hold(true);
    if (this.veil.classList.contains('closed')) return;
    this.veil.classList.add('closed');
    await wait(FADE);
  }

  open(): void {
    this.hold(false);
    this.veil.classList.remove('closed');
  }
}
