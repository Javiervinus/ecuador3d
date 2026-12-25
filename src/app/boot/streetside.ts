import overheadWiresConfig from '../../../config/overhead-wires.json';
import renderConfig from '../../../config/render.json';
import type { WorldManifest } from '../../core/types';
import type { CityShadow } from '../../render/cityShadow';
import type { Uploads } from '../../render/uploads';
import type { Bridges } from '../../world/bridges';
import type { Buildings } from '../../world/buildings';
import type { CurbSide } from '../../world/curbSide';
import type { Heightmap } from '../../world/heightmap';
import type { Monuments } from '../../world/monuments';
import { OverheadWires } from '../../world/overheadWires';
import type { FindDistrict } from '../../world/relief/districts';
import type { Roads } from '../../world/roads';
import { StreetCharacter } from '../../world/streetCharacter';
import { StreetClutter } from '../../world/streetClutter';
import { concretePole, type StreetLamps } from '../../world/streetLamps';
import type { Trees } from '../../world/trees';
import type { Late } from '../play/late';
import type { Taken } from './taken';

/** Lo que hace falta saber para poner algo en una vereda. */
export interface Sidewalk {
  curb: CurbSide;
  buildings: Buildings;
  district: FindDistrict;
  heightmap: Heightmap;
  /** La red de calles llega después. */
  late: Late;
  shadow: CityShadow;
  uploads: Uploads;
}

interface ClutterParts {
  manifest: WorldManifest;
  shadow: CityShadow;
  heightmap: Heightmap;
  buildings: Buildings;
  monuments: Monuments;
  trees: Trees;
  lamps: StreetLamps | null;
  taken: Taken;
}

/** Lo que se ve en cualquier vereda y los datos no traen: arbolitos, basura, tachos y macetas. */
export const scatterClutter = ({ manifest, shadow, heightmap, buildings, monuments, trees, lamps, taken }: ClutterParts): StreetClutter =>
  new StreetClutter({
    trees,
    index: buildings.index,
    chunks: manifest.chunks,
    shadow,
    lamps: lamps?.data ?? null,
    ground: (x, z) => heightmap.ground(x, z),
    built: (x, z) => buildings.settled(x, z) && monuments.settled(x, z, manifest.chunks.size / 2),
    taken: taken.modeled,
    bridged: taken.bridged,
  });

interface WireParts {
  lamps: StreetLamps;
  roads: Roads;
  bridges: Bridges | null;
  monuments: Monuments;
  taken: Taken;
}

/** Los postes de la calle, y los cables que van de uno a otro y a las casas. */
export const hangWires = ({ curb, buildings, district, heightmap, late, shadow, uploads }: Sidewalk, { lamps, roads, bridges, monuments, taken }: WireParts): OverheadWires => {
  const { cell, maxSpan } = overheadWiresConfig;
  return new OverheadWires(lamps.data, overheadWiresConfig, {
    buildings: buildings.index,
    district,
    uploads,
    shadow,
    concrete: concretePole(renderConfig.lighting.streetLights.poles),
    ground: (x, z) => heightmap.ground(x, z),
    curb,
    streets: () => late.traffic?.net ?? null,
    ready: (x, z) => late.streetsTried && buildings.settled(x, z) && roads.surfaceAt(x, z) !== null && monuments.settled(x, z, (cell / 2 + maxSpan) / 2),
    clear: taken.poleless,
    deck: (x, z) => bridges?.deckAt(x, z, Infinity) ?? -Infinity,
    bare: taken.wireless,
  });
};

interface CharacterParts {
  manifest: WorldManifest;
  wires: OverheadWires;
  clutter: StreetClutter;
  trees: Trees;
}

/** Paraderos, puestos con sombrilla, señales y carteles. */
export function dressCorners({ curb, buildings, district, heightmap, late, shadow, uploads }: Sidewalk, { manifest, wires, clutter, trees }: CharacterParts): StreetCharacter {
  const { size, xmin, zmin } = manifest.chunks;
  const { cell } = overheadWiresConfig;
  return new StreetCharacter({
    curb,
    buildings: buildings.index,
    district,
    streets: () => late.traffic?.net ?? null,
    posts: wires.line,
    ground: (x, z) => heightmap.ground(x, z),
    busy: (x, z, reach) => clutter.blocks(x, z) || trees.hasNear(Math.floor((x - xmin) / size), Math.floor((z - zmin) / size), x, z, reach),
    ready: (i, j) => wires.ready(i, j) && [0, 1].every((a) => [0, 1].every((b) => clutter.settled((i + a) * cell, (j + b) * cell))),
    shadow,
    uploads,
  });
}
