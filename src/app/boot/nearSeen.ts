import type { PerspectiveCamera } from 'three/webgpu';
import game from '../../../config/game.json';
import { heldDraws } from '../../render/three/firstDraws';
import { compilingAny, putOffDraws } from '../../render/three/shortcuts';
import type { City } from './city';
import type { Tools } from './tools';

interface Parts {
  city: City;
  tools: Pick<Tools, 'imagery' | 'sky'>;
  camera: PerspectiveCamera;
}

/** ¿Están puestos el relieve de las casas, las fachadas y las fotos de lo que se ve desde la cámara? */
export function nearSettled({ city, tools: { imagery }, camera: { position } }: Parts): boolean {
  const { buildings, facades } = city;
  return buildings.relief.settled && facades.settled && imagery.settled(position.x, position.z, game.prewarm.gate.photos);
}

/** Lo mismo, con los árboles y la sombra del cielo, y que al último dibujo no le haya faltado ningún programa. */
export function nearWhole(parts: Parts): () => boolean {
  const { city, tools, camera } = parts;
  const { photos: within } = game.prewarm.gate;
  let before = -1;
  return () => {
    const missed = heldDraws() + putOffDraws();
    const drawn = missed === before && !compilingAny();
    before = missed;
    const { x, z } = camera.position;
    return drawn && nearSettled(parts) && city.trees.settledAround(x, z, within) && tools.sky.settled(x, z, within);
  };
}
