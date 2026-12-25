import type { PlayerController } from '../../player/controller';
import type { CrashHint } from '../../ui/crashHint';
import type { Hud } from '../../ui/hud';
import type { Car } from '../../vehicles/car';
import type { Driving } from '../../vehicles/driving';
import type { Water } from '../../world/water';
import type { Whereabouts } from '../whereabouts';
import type { Hours } from './hours';

interface Parts {
  hud: Hud;
  player: PlayerController;
  driving: Driving;
  water: Water;
  where: Whereabouts;
  hours: Hours;
  crashHint: CrashHint;
  /** Cada cuánto se escribe (s). */
  every: number;
}

/** Lo que la pantalla dice de quien juega: a cuánto va, cómo, a qué altura y a qué hora. */
export class Status {
  private due = 0;

  constructor(private readonly parts: Parts) {}

  /** Cada cuadro. */
  update(dt: number): void {
    const { driving, hours, crashHint, every } = this.parts;
    const car = driving.active ? driving.car : null;
    if (car) crashHint.update(dt, car.hits);
    this.due -= dt;
    if (this.due > 0) return;
    this.due = every;
    this.write(car);
    hours.show();
  }

  private write(car: Car | null): void {
    const { hud, player, water, where } = this.parts;
    const { x, y, z } = player.position;
    const ground = player.groundAt(x, z, y + player.stepHeight);
    hud.setStatus({
      mode: player.mode,
      speed: where.speed(),
      speedMultiplier: car ? carBoost(car) : player.canBoost ? player.speedMultiplier : null,
      modeDetail: car ? trouble(car) : '',
      heightAboveGround: Math.max(0, y - Math.max(ground, water.levelAt(x, z))),
    });
  }
}

const carBoost = (car: Car): number | null => (car.canBoost ? car.boost : null);

/** Lo que le pasa al carro, si hay algo que decir. */
function trouble(car: Car): string {
  if (car.stalled) return 'MOTOR AHOGADO';
  if (car.reversing) return 'REVERSA';
  if (car.escActive) return 'CONTROL DE ESTABILIDAD';
  return '';
}
