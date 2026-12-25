import type { Controls } from '../core/controls';
import type { Settings } from '../core/settings';
import type { TimeOfDay } from '../render/timeOfDay';
import type { Hud } from '../ui/hud';
import type { PauseMenu } from '../ui/pauseMenu';
import type { Screens } from './screens';

/** Las teclas de la pausa, el mapa, la hora y los ajustes: funcionan en cualquier pantalla. */
export class ScreenKeys {
  private readonly shortcuts: ReturnType<Settings['shortcuts']>;

  constructor(
    private readonly controls: Controls,
    private readonly screens: Screens,
    private readonly pauseMenu: PauseMenu,
    private readonly daytime: TimeOfDay,
    private readonly settings: Settings,
    private readonly hud: Hud,
  ) {
    this.shortcuts = settings.shortcuts();
  }

  /** Cada cuadro. */
  update(): void {
    const { controls, screens, pauseMenu } = this;
    if (controls.consume('pause')) screens.pauseKey();
    if (controls.consume('map')) screens.mapKey();
    if (controls.consume('timeOfDay')) this.daytime.cycle();
    if (controls.consume('settings')) {
      if (screens.now === 'pause' && pauseMenu.tab === 'settings') screens.set('play');
      else {
        screens.set('pause');
        pauseMenu.open('settings');
      }
    }
    this.toggles();
  }

  /** Los ajustes que tienen su propia tecla. */
  private toggles(): void {
    const { settings } = this;
    for (const { id, action, on, off } of this.shortcuts) {
      if (this.screens.now === 'map' || !this.controls.consume(action)) continue;
      settings.set(id, !settings.on(id));
      this.hud.toast(settings.on(id) ? on : off);
    }
  }
}
