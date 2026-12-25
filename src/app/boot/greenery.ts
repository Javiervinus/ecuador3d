import places from 'virtual:places';
import game from '../../../config/game.json';
import treesConfig from '../../../config/trees.json';
import type { GeoFrame } from '../../core/geo';
import type { CityShadow } from '../../render/cityShadow';
import type { AvenueWalls } from '../../world/avenueWalls';
import type { Bridges } from '../../world/bridges';
import type { Heightmap } from '../../world/heightmap';
import type { Monuments } from '../../world/monuments';
import { Palms } from '../../world/palms';
import { palmsOf, treesOf } from '../../world/places/gifts';
import type { StreetFit } from '../../world/streets/fit';
import { Trees } from '../../world/trees';
import type { Supply } from './supply';
import type { Taken } from './taken';

interface TreeParts {
  supply: Supply;
  shadow: CityShadow;
  taken: Taken;
  fit: StreetFit | null;
  avenueWalls: AvenueWalls;
  monuments: Monuments;
  geo: GeoFrame;
  heightmap: Heightmap;
}

/** Los árboles de los datos, los de las avenidas, y los de las veredas de las calles modeladas (siempre cargados). */
export function plantTrees({ supply, shadow, taken, fit, avenueWalls, monuments, geo, heightmap }: TreeParts): Trees {
  const { manifest, manifestUrl, uploads, flight } = supply;
  const trees = new Trees(manifestUrl, manifest, treesConfig, game.streaming, shadow, uploads, flight, taken.treeless, fit);
  trees.more = (i, j) => avenueWalls.trees(i, j);
  // Lo que hay ahí decide qué árboles no van.
  trees.before = (x, z, half) => monuments.stand(x, z, half);
  trees.addFixed(treesOf(places, geo, heightmap));
  return trees;
}

/**
 * Palmeras de los malecones (junto a la baranda de los muelles) y de los retiros de las calles modeladas. Una de muelle que
 * atravesaría el puente que le pasa por encima, no va.
 */
export function plantPalms(bridges: Bridges | null, { cleared }: Pick<Monuments, 'cleared'>, geo: GeoFrame, heightmap: Heightmap): Palms | null {
  const piers = (bridges?.palms ?? []).filter(([x, z, y, tall]) => !cleared(x, z) && !bridges?.pierced(x, z, tall, y));
  const list = [...piers, ...palmsOf(places, geo, heightmap)];
  return list.length ? new Palms(list, game.palms) : null;
}
