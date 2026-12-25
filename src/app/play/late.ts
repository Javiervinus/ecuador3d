import type { PlaceGuide } from '../../ui/places';
import type { Aerialways } from '../../world/aerialways';
import type { ParkedCars } from '../../world/parkedCars';
import type { Pedestrians } from '../../world/pedestrians';
import type { Traffic } from '../../world/traffic';

/** Lo que llega cuando ya se está jugando: hasta entonces, `null`. */
export interface Late {
  traffic: Traffic | null;
  pedestrians: Pedestrians | null;
  parkedCars: ParkedCars | null;
  aerialways: Aerialways | null;
  guide: PlaceGuide | null;
}
