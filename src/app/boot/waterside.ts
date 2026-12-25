import * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import waterConfig from '../../../config/water.json';
import renderConfig from '../../../config/render.json';
import monumentsConfig from '../../../config/monuments.json';
import type { GeoFrame } from '../../core/geo';
import type { WorldManifest } from '../../core/types';
import type { Bridges } from '../../world/bridges';
import type { Heightmap } from '../../world/heightmap';
import type { Monuments } from '../../world/monuments';
import { exclusions } from '../../world/places/city';
import type { StreetLamps } from '../../world/streetLamps';
import type { Water } from '../../world/water';
import { WaterGlints } from '../../world/waterGlints';

/** Lo que sale del agua: ahí no hay lechuguines. */
export const inWater = (manifest: WorldManifest, geo: GeoFrame, bridges: Bridges | null): Parameters<Water['setBed']>[1] => [
  ...(bridges?.columns ?? []),
  ...exclusions(monumentsConfig, geo).map(({ x, z, radius }) => ({ x, z, r: radius })),
  ...(manifest.aerialways?.lines ?? []).flatMap((line) => line.points.map(([, x, z]) => ({ x, z, r: waterConfig.hyacinth.towerRadius }))),
];

/** Reflejos en el río de noche: los postes de las orillas y los puentes, y los LED de La Perla (que giran y cambian de color). */
export function openGlints(lamps: StreetLamps, heightmap: Heightmap, water: Water, waterLevel: number, monuments: Monuments): WaterGlints {
  const { fog, lighting } = renderConfig;
  return new WaterGlints(lamps.data, heightmap, waterLevel + waterConfig.offset, { cfg: waterConfig, maps: water.maps }, lighting.streetLights, fog, monuments.reflectedCount);
}

/** El suelo de más allá de la ciudad, que se ve entre la niebla. */
export function outerGround(waterLevel: number): THREE.Mesh {
  const { size, color, depthBelowWater } = game.terrain.outerGround;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color, roughness: 1 }));
  ground.position.y = waterLevel - depthBelowWater;
  ground.receiveShadow = true;
  return ground;
}
