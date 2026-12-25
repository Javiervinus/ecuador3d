import game from '../../../config/game.json';
import treesConfig from '../../../config/trees.json';
import type { CityShadow } from '../../render/cityShadow';
import type { AvenueWalls } from '../../world/avenueWalls';
import type { Bridges } from '../../world/bridges';
import type { Monuments } from '../../world/monuments';
import { Palms } from '../../world/palms';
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
}

/** Los árboles de los datos, los de las avenidas, y los de las veredas de las calles modeladas (siempre cargados). */
export function plantTrees({ supply, shadow, taken, fit, avenueWalls, monuments }: TreeParts): Trees {
  const { manifest, manifestUrl, uploads, flight } = supply;
  const trees = new Trees(manifestUrl, manifest, treesConfig, game.streaming, shadow, uploads, flight, taken.treeless, fit);
  trees.more = (i, j) => avenueWalls.trees(i, j);
  trees.addFixed(monuments.streetTrees);
  return trees;
}

/**
 * Palmeras de los malecones (junto a la baranda de los muelles) y de los retiros de las calles modeladas. Una de muelle que
 * atravesaría el puente que le pasa por encima, no va.
 */
export function plantPalms(bridges: Bridges | null, monuments: Monuments): Palms | null {
  const piers = (bridges?.palms ?? []).filter(([x, z, y, tall]) => !monuments.cleared(x, z) && !bridges?.pierced(x, z, tall, y));
  const list = [...piers, ...monuments.streetPalms];
  return list.length ? new Palms(list, game.palms) : null;
}
