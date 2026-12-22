import * as THREE from 'three/webgpu';
import { markStill } from '../../render/observer';
import type { GameConfig } from '../../core/types';
import { pavingMaterial } from '../../render/pavingMaterial';
import { PondMaterial } from '../../render/pondMaterial';
import type { Heightmap } from '../heightmap';
import { buildZone } from './build';
import type { GroundZoneFile } from './format';
import { GroundZone, Grounds } from './grounds';

const FILES = import.meta.glob<GroundZoneFile>('../../../config/grounds/zones/*.json', { eager: true, import: 'default' });

/** Los suelos propios de config/grounds/zones/. */
export const loadGrounds = (): Grounds => new Grounds(Object.entries(FILES).map(([path, file]) => new GroundZone(path.replace(/^.*\/|\.json$/g, ''), file)));

/** Hasta dónde baja un muro de afuera: en la línea entre dos triángulos del relieve, hasta el más bajo de los dos. */
const deepest = (heightmap: Heightmap, x: number, z: number): number => Math.min(...[-0.1, 0.1].flatMap((d) => [heightmap.shore(x + d, z), heightmap.shore(x, z + d)]));

/** Lo que se ve de los suelos propios: pisos, muros, bordes y el agua de sus lagunas. */
export class GroundScene {
  readonly group = new THREE.Group();

  readonly water: PondMaterial;

  /** `maps`: las ondas del río (world/water.ts), de las que sale el rizo del agua quieta. */
  constructor(heightmap: Heightmap, cfg: GameConfig['water'], maps: Record<string, unknown>) {
    this.group.name = 'grounds';
    const water = (this.water = new PondMaterial(cfg, maps));
    for (const zone of heightmap.grounds?.zones ?? []) {
      for (const tile of buildZone(zone, (x, z) => deepest(heightmap, x, z))) {
        const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string): void => {
          const mesh = new THREE.Mesh(geometry, material);
          mesh.name = `ground-${zone.name}-${name}`;
          mesh.receiveShadow = true;
          mesh.castShadow = name === 'floor';
          mesh.matrixAutoUpdate = false;
          markStill(mesh);
          this.group.add(mesh);
        };
        add(tile.geometry, pavingMaterial(), 'floor');
        if (tile.water) add(tile.water, water as unknown as THREE.Material, 'water');
      }
    }
  }
}
