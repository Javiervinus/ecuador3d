import type { Scene } from 'three/webgpu';
import game from '../../../config/game.json';
import { restHere } from '../../render/three/observer';
import type { Uploads } from '../../render/uploads';
import type { Monuments } from '../../world/monuments';
import type { Trips } from '../trips';
import type { City } from './city';

/** De estos nada cambia de lugar una vez puesto: lo que se mueve va en los datos de sus piezas repetidas. */
export function leaveStill(city: City): void {
  const { buildings, trees, clutter, wires, character, lamps, palms, terrain, structures, groundScene, tunnels, avenueWalls, avenuePoles, bridges, plants } = city;
  for (const it of [buildings, trees, clutter, wires, character, lamps, palms, terrain, structures, groundScene, tunnels, avenueWalls, avenuePoles, bridges, plants]) {
    if (it) restHere(it.group);
  }
}

/** Desde aquí, un lugar nuevo sube antes de mostrarse; durante la carga, eso solo haría esperar más. */
export function uploadBeforeSeen(scene: Scene, uploads: Uploads, monuments: Monuments, trips: Trips): void {
  // En un viaje alguien espera por ese lugar: va antes que lo que se carga alrededor.
  monuments.upload = (root) => uploads.tree(root, trips.underway ? uploads.line('uploads', 0) : undefined);
  if (!game.streaming.uploadAhead) return;
  // Lo que está lejos sube antes de entrar en la vista (y lo que se carga después, al aparecer en la escena).
  for (const child of scene.children) void uploads.treeLater(child);
  scene.addEventListener('childadded', ({ child }) => void uploads.treeLater(child));
}
