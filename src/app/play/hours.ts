import type { Environment } from '../../render/environment';
import type { TimeOfDay } from '../../render/timeOfDay';
import type { Clock } from '../../ui/clock';

/** La hora del juego: el cielo y el reloj la siguen. */
export class Hours {
  constructor(
    private readonly daytime: TimeOfDay,
    private readonly env: Environment,
    private readonly clock: Clock,
  ) {}

  /** Cada cuadro. Dice si el cielo cambió: solo mientras pasa de una hora a otra. */
  advance(seconds: number): boolean {
    const { daytime, env } = this;
    if (!daytime.update(seconds)) return false;
    env.apply(daytime.celestial, daytime.instant);
    env.blend(daytime.blend);
    this.show();
    return true;
  }

  /** La hora de ahora en el reloj. */
  show(): void {
    const { daytime } = this;
    const arc = daytime.dayArc();
    this.clock.update(daytime.hours, daytime.current.label, arc.day, arc.progress);
  }
}
