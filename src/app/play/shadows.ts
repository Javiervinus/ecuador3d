import type { CityShadow } from '../../render/cityShadow';
import type { City } from '../boot/city';
import type { Playing } from '../boot/openPlayer';

type Casting = Pick<
  City,
  'buildings' | 'trees' | 'plants' | 'groundScene' | 'structures' | 'avenueWalls' | 'avenuePoles' | 'monuments' | 'late'
>;

/** Le dice a la sombra de la ciudad qué está quieto y qué se mueve. Lo que devuelve, antes de cada dibujo. */
export function castShadows(shadow: CityShadow, city: Casting, { player, driving, figure }: Pick<Playing, 'player' | 'driving' | 'figure'>): () => void {
  const { buildings, trees, plants, groundScene, structures, avenueWalls, avenuePoles, monuments, late } = city;
  shadow.movers = () => [figure.avatar.root, driving.active ? driving.car!.model.group : null, late.traffic?.cars, late.parkedCars?.cars, late.pedestrians?.group];
  for (const { group } of [buildings, buildings.relief, trees, plants, groundScene, structures, avenueWalls, avenuePoles]) shadow.watch(group);
  for (const place of monuments.group.children) shadow.watch(place);
  return () => {
    shadow.farMoving = player.mode === 'glide' || player.mode === 'air' ? 'flyer' : late.aerialways?.casting ? 'cabins' : 'nothing';
  };
}
