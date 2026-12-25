import type { Controls } from '../core/controls';
import type { PlayerController } from '../player/controller';
import type { BigMap } from '../ui/bigMap';
import type { PauseMenu } from '../ui/pauseMenu';
import type { TouchControls } from '../ui/touch';
import type { Sharing } from './sharing';
import type { Whereabouts } from './whereabouts';

export type Screen = 'play' | 'pause' | 'map';

interface Parts {
  pauseMenu: PauseMenu;
  bigMap: BigMap;
  controls: Controls;
  touch: TouchControls;
  player: PlayerController;
  at: Whereabouts;
  sharing: Sharing;
}

/**
 * Pausa (Esc o P; también cuando el navegador suelta el mouse con Esc) y mapa grande (M): el mundo se congela y deja de
 * dibujarse (la GPU descansa) hasta volver al juego.
 */
export class Screens {
  now: Screen = 'play';
  /** A dónde vuelve el mapa grande al cerrarse (se abre jugando o desde la pausa). */
  private back: Screen = 'play';
  /** Cuándo el navegador soltó el mouse: si además llega la tecla Esc, no es para seguir. */
  private lockLostAt = -Infinity;

  constructor(
    private readonly parts: Parts,
    container: HTMLElement,
    private readonly lockGraceMs: number,
  ) {
    parts.controls.input.onLockLost(() => {
      if (this.now !== 'play') return;
      this.lockLostAt = performance.now();
      this.set('pause');
    });
    // Un clic en la ciudad (el velo de la pausa lo deja pasar) sigue el juego y vuelve a capturar el mouse.
    container.addEventListener('pointerdown', () => {
      if (this.now === 'pause') this.set('play');
    });
  }

  set(next: Screen): void {
    if (next === this.now) return;
    const { pauseMenu, bigMap, controls, touch, player, at, sharing } = this.parts;
    if (next === 'map') this.back = this.now;
    this.now = next;
    document.body.classList.toggle('paused', next !== 'play');
    document.body.classList.toggle('map-open', next === 'map');
    pauseMenu.show(next === 'pause');
    if (next === 'pause') {
      pauseMenu.refresh(player.position.x, player.position.z);
      pauseMenu.setShare(sharing.info(player.position));
    }
    if (next === 'map') bigMap.show(at.onMap());
    else if (bigMap.isOpen) bigMap.hide();
    // Con el menú o el mapa, el mouse queda libre para usarlos (y se sueltan los controles táctiles).
    if (next !== 'play') controls.input.release();
    touch.setActive(next === 'play');
  }

  /** Cierra el mapa grande: se vuelve a donde se abrió. */
  closeMap(): void {
    this.set(this.back);
  }

  /** La tecla de la pausa. Si el navegador acaba de soltar el mouse con Esc (y ya pausó), esa misma Esc no cuenta para seguir. */
  pauseKey(): void {
    if (performance.now() - this.lockLostAt <= this.lockGraceMs) return;
    this.set(this.now === 'map' ? this.back : this.now === 'play' ? 'pause' : 'play');
  }

  mapKey(): void {
    this.set(this.now === 'map' ? this.back : 'map');
  }
}
