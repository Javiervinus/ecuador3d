import type { Environment } from '../../render/environment';
import type { TimeOfDay } from '../../render/timeOfDay';
import type { Clock } from '../../ui/clock';
import type { Hud } from '../../ui/hud';
import type { PauseMenu } from '../../ui/pauseMenu';

interface Parts {
  daytime: TimeOfDay;
  env: Environment;
  clock: Clock;
  pauseMenu: PauseMenu;
  hud: Hud;
  /** Se eligió otra hora. */
  changed(): void;
}

/** La hora del juego: el cielo, el reloj y la pausa la siguen. */
export class Hours {
  constructor(private readonly parts: Parts) {
    const { daytime, env, pauseMenu, hud, changed } = parts;
    daytime.onChange((preset) => {
      pauseMenu.setTime(preset.id);
      hud.toast(preset.label);
      env.beginTransition(daytime.celestial, daytime.instant, daytime.target, daytime.destination);
      if (!daytime.moving) {
        env.apply(daytime.celestial, daytime.instant);
        env.blend(1);
      }
      changed();
    });
  }

  /** Cada cuadro. Dice si el cielo cambió: solo mientras pasa de una hora a otra. */
  advance(seconds: number): boolean {
    const { daytime, env } = this.parts;
    if (!daytime.update(seconds)) return false;
    env.apply(daytime.celestial, daytime.instant);
    env.blend(daytime.blend);
    this.show();
    return true;
  }

  /** La hora de ahora en el reloj. */
  show(): void {
    const { daytime, clock } = this.parts;
    const arc = daytime.dayArc();
    clock.update(daytime.hours, daytime.current.label, arc.day, arc.progress);
  }
}
