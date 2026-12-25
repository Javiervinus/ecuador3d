import type { Settings } from '../core/settings';
import type { GameConfig } from '../core/types';
import type { PlayerController } from '../player/controller';
import type { Driving } from '../vehicles/driving';
import { Passage } from '../vehicles/passage';
import { newSolid, type Solid, type SolidKind, Solids, type SolidSource, type Surroundings } from '../vehicles/solids';

interface Bodies {
  settings: Settings;
  player: PlayerController;
  driving: Driving;
  /** Lo sólido alrededor de un punto. */
  around: Surroundings;
  /** Lo que además puede tener alguien encima al volver a encender los choques. */
  more: readonly SolidSource[];
  /** La gente vuelve a chocar: que mire a quién tiene al lado. */
  notice(): void;
}

/** Lo que atraviesan con los choques apagados quien va a pie y el carro. */
export class Collisions {
  readonly onFoot = new Passage();
  readonly byCar = new Passage();
  private bodies: Bodies | null = null;
  /** El jugador a pie como caja, con lo que mira hacia adelante. */
  private readonly walker: Solid;
  private readonly nearby = new Solids();

  constructor({ probeDistance, maxStride }: GameConfig['player']) {
    const half = probeDistance + maxStride;
    this.walker = { ...newSolid(), halfLength: half, halfWidth: half };
  }

  /** Desde aquí los ajustes mandan. */
  follow(bodies: Bodies): void {
    this.bodies = bodies;
    const { settings } = bodies;
    for (const { id } of settings.options()) if (!settings.on(id)) this.set(bodies, id, false);
    settings.onChange((id, on) => this.set(bodies, id, on));
  }

  /** Cada cuadro a pie: lo que se dejó atrás vuelve a ser sólido. */
  leave(): void {
    if (this.onFoot.now && this.bodies) this.onFoot.leave(this.walkerAt(this.bodies.player), null);
  }

  private walkerAt({ position }: PlayerController): Solid {
    return Object.assign(this.walker, { x: position.x, z: position.z });
  }

  /** Un ajuste de choques cambió: se nota ya mismo, y lo que alguien tenía encima lo deja salir antes de volver a ser sólido. */
  private set({ player, driving, around, more, notice }: Bodies, id: string, on: boolean): void {
    if (id === 'people') {
      if (on) notice();
      return;
    }
    if (id !== 'cars' && id !== 'props') return;
    const kind: SolidKind = id;
    const { nearby } = this;
    for (const [passage, body] of [[this.onFoot, this.walkerAt(player)], [this.byCar, driving.car?.shape ?? null]] as const) {
      if (!on) passage.open(kind);
      else {
        if (body) around.all(body.x, body.z, more, nearby);
        else nearby.clear();
        passage.close(kind, body ?? this.walker, nearby);
      }
    }
  }
}
