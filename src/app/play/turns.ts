import type { LastPlace } from '../../player/lastPlace';
import type { Maps } from '../maps';
import type { Screens } from '../screens';
import type { Whereabouts } from '../whereabouts';
import type { Actions } from './actions';
import type { Body } from './body';
import type { Hours } from './hours';
import type { Status } from './status';
import type { View } from './view';
import type { World } from './world';

/** Un cuadro largo no se recupera: el mundo avanza hasta aquí (s). */
const LONGEST = 0.05;

interface Parts {
  hours: Hours;
  actions: Actions;
  body: Body;
  world: World;
  view: View;
  status: Status;
  lastPlace: LastPlace;
  ui: { maps: Maps; where: Whereabouts; screens: Screens };
}

/** Lo que pasa en un cuadro, en orden. `seconds`: lo que duró de verdad, que la hora no recorta. */
export class Turns {
  constructor(private readonly parts: Parts) {}

  /** Jugando. Falta dibujarlo. */
  played(seconds: number): void {
    const { hours, actions, body, world, status, lastPlace, ui } = this.parts;
    const dt = Math.min(seconds, LONGEST);
    hours.advance(seconds);
    actions.update();
    body.update(dt);
    world.update(dt);
    lastPlace.tick(dt, () => ui.where.place());
    status.update(dt);
    ui.maps.update(dt, ui.where.onRadar());
  }

  /**
   * En pausa: nada se mueve ni se redibuja, salvo si cambia la hora (se ve el cielo cambiar) o el tamaño de la ventana. Los
   * mapas sí (son 2D y livianos).
   */
  paused(seconds: number): void {
    const { hours, world, view, ui } = this.parts;
    if (hours.advance(seconds)) view.stale = true;
    if (view.stale) {
      view.stale = false;
      world.show();
      view.draw();
    }
    hours.show();
    ui.maps.paused(ui.where.onRadar(), ui.screens.now === 'map');
  }
}
