import type { Settings } from '../core/settings';
import type { GameConfig } from '../core/types';
import type { PlayerController } from '../player/controller';
import type { Driving } from '../vehicles/driving';
import type { TrafficObstacle } from '../world/traffic';

/** Ante qué frena el tráfico: el jugador a pie en el suelo y su carro (manejándolo o estacionado). */
export class TrafficObstacles {
  private readonly walker: TrafficObstacle;
  private readonly parked: TrafficObstacle;
  /** Siempre la misma lista: se llena en cada cuadro. */
  private readonly list: TrafficObstacle[] = [];

  constructor(
    private readonly player: PlayerController,
    private readonly driving: Driving,
    private readonly settings: Settings,
    private readonly cfg: GameConfig['traffic']['obstacles'],
  ) {
    this.walker = { x: 0, z: 0, radius: cfg.walk };
    this.parked = { x: 0, z: 0, radius: cfg.car };
  }

  now(dt: number): TrafficObstacle[] {
    const { walker, parked, list, player, cfg } = this;
    list.length = 0;
    walker.loose = parked.loose = !this.settings.on('cars');
    const wait = (o: TrafficObstacle, speed: number): number => (o.still = speed < cfg.stopped ? (o.still ?? 0) + dt : 0);
    const { car } = this.driving;
    if (car && car.model.group.visible) {
      parked.x = car.position.x;
      parked.z = car.position.z;
      parked.shape = car.shape;
      wait(parked, car.speed);
      list.push(parked);
    }
    if (player.mode === 'ground') {
      walker.x = player.position.x;
      walker.z = player.position.z;
      wait(walker, player.horizontalSpeed);
      list.push(walker);
    }
    return list;
  }
}
