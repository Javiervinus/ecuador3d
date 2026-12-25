import * as THREE from 'three/webgpu';
import type { Heightmap } from '../heightmap';
import { planned } from '../monumentParts';
import type { Place, PlaceKit, PlaceType } from '../placeKit';
import { lotKit } from '../street';
import { footing } from './footing';
import { whereOf } from './list';
import { type Frame, toWorld } from './physics';
import { PlaceSolids } from './solids';

const nothing = (): void => {};
/** Lo que se ve no se guarda. */
const UNSEEN = { near: nothing, far: nothing };
/** Un material para todo, que nadie va a ver. */
export const BLANK = new THREE.MeshBasicMaterial();

/** Un lugar con su tipo, su archivo y su marco. */
export interface Standing {
  place: Place;
  type: PlaceType<unknown>;
  file: unknown;
  frame: Frame;
}

/**
 * Arma un lugar solo por lo que tiene de sólido, de a pasos: con qué se choca, qué se pisa y qué se trepa. Lo que le da a la
 * ciudad ya se sabe (world/places/summary.ts); quien lo necesite otra vez lo recibe en `more`.
 */
export function* solidPass({ place, type, file, frame }: Standing, ground: Pick<Heightmap, 'sample'>, more: Partial<PlaceKit> = {}): Generator<void, PlaceSolids> {
  const solids = new PlaceSolids(frame);
  const root = new THREE.Group();
  root.name = place.id;
  root.position.set(frame.x, 0, frame.z);
  root.rotation.y = frame.turn;
  const kit: PlaceKit = {
    ...solids.whole,
    ...UNSEEN,
    root,
    materials: { stone: BLANK, paint: BLANK },
    finish: () => BLANK,
    flood: place.flood,
    terrain: (lx, lz) => {
      const { x, z } = toWorld(frame, lx, lz);
      return ground.sample(x, z);
    },
    footing: (radius, samples) => footing(ground, frame, radius, samples),
    site: (lx, lz) => ({ ...solids.part(lx, lz), ...UNSEEN }),
    tree: nothing,
    seat: nothing,
    palm: nothing,
    car: nothing,
    get live(): never {
      throw new Error(`${whereOf(place, type)}: solo lo que se ve desde toda la ciudad se mueve o se prende`);
    },
    clock: nothing,
    signRect: () => [0, 0, 1, 1],
    signOffset: 0,
    lotKit: (site, batches, area) => lotKit(kit, batches, site, area, whereOf(place, type)),
    ...more,
  };
  yield* planned(type.build(file, kit));
  return solids;
}
