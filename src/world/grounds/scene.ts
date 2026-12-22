import * as THREE from 'three/webgpu';
import { markStill } from '../../render/observer';
import { pavingMaterial } from '../../render/pavingMaterial';
import type { Heightmap } from '../heightmap';
import { buildZone } from './build';
import type { GroundZoneFile } from './format';
import { GroundZone, Grounds } from './grounds';

const FILES = import.meta.glob<GroundZoneFile>('../../../config/grounds/zones/*.json', { eager: true, import: 'default' });

/** Los suelos propios de config/grounds/zones/. */
export const loadGrounds = (): Grounds => new Grounds(Object.entries(FILES).map(([path, file]) => new GroundZone(path.replace(/^.*\/|\.json$/g, ''), file)));

/** Agua quieta de una laguna o una pileta. */
const pondMaterial = (): THREE.Material => new THREE.MeshStandardMaterial({ color: '#2f3f33', roughness: 0.08, metalness: 0, transparent: true, opacity: 0.86 });

/** Lo que se ve de los suelos propios: pisos, muros, bordes y el agua de sus lagunas. */
export class GroundScene {
  readonly group = new THREE.Group();

  constructor(heightmap: Heightmap) {
    this.group.name = 'grounds';
    const water = pondMaterial();
    for (const zone of heightmap.grounds?.zones ?? []) {
      for (const tile of buildZone(zone, (x, z) => heightmap.relief(x, z))) {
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
        if (tile.water) add(tile.water, water, 'water');
      }
    }
  }
}
