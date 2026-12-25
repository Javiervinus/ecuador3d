import type { InFlight } from '../../core/inFlight';
import type { WorldManifest } from '../../core/types';
import type { Uploads } from '../../render/uploads';

/** De dónde sale y por dónde pasa todo lo que se baja de la ciudad. */
export interface Supply {
  /** Lo que dice qué hay en la ciudad, y su dirección: los demás archivos van junto a él. */
  manifest: WorldManifest;
  manifestUrl: string;
  /** La fila de bajadas. */
  flight: InFlight;
  /** La fila para subir a la tarjeta. */
  uploads: Uploads;
}
