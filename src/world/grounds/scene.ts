import * as THREE from 'three/webgpu';
import { discardAll } from '../../render/discard';
import { markStill } from '../../render/three/observer';
import type { GameConfig } from '../../core/types';
import { pavingMaterial } from '../../render/pavingMaterial';
import { PondMaterial } from '../../render/pondMaterial';
import { sendOnce } from '../../render/three/sendOnce';
import type { Heightmap } from '../heightmap';
import type { Task } from '../../core/nearFirst';
import { buildTile, tilesOf } from './build';
import type { Floor } from './floor';
import type { GroundZoneFile } from './format';
import { GroundZone, Grounds } from './grounds';
import { zoneFiles } from './zoneFiles';

const FILES = import.meta.glob<GroundZoneFile>(['../../../config/grounds/zones/*.json', '../../../config/districts/*/ground.json'], { eager: true, import: 'default' });

/** Los suelos propios de los parques (config/grounds/zones/) y de los barrios. */
export const loadGrounds = (): Grounds => new Grounds(zoneFiles(FILES).map(([name, file]) => new GroundZone(name, file)));

/** Hasta dónde baja un muro de afuera: en la línea entre dos triángulos del relieve, hasta el más bajo de los dos. */
const deepest = (heightmap: Heightmap, x: number, z: number): number => Math.min(...[-0.1, 0.1].flatMap((d) => [heightmap.shore(x + d, z), heightmap.shore(x, z + d)]));

/** Lo que se ve de los suelos propios: pisos, muros, bordes y el agua de sus lagunas. Cada cuadro se arma al acercarse. */
export class GroundScene {
  readonly group = new THREE.Group();
  readonly water: PondMaterial;
  /** Los cuadros que faltan. */
  readonly unseen: Task[];

  /** `maps`: las ondas del río (world/water.ts), de las que sale el rizo del agua quieta; `reach`: desde dónde hace falta un cuadro (m). */
  constructor(
    private readonly heightmap: Heightmap,
    cfg: GameConfig['water'],
    maps: Record<string, unknown>,
    reach: number,
  ) {
    this.group.name = 'grounds';
    this.water = new PondMaterial(cfg, maps);
    this.unseen = (heightmap.grounds?.zones ?? []).filter((zone) => !zone.drawnApart).flatMap((zone) => tilesOf(zone).map(({ x, z, radius, floors }) => this.task(zone, floors, { x, z, radius, reach })));
  }

  private task(zone: GroundZone, floors: readonly Floor[], at: Pick<Task, 'x' | 'z' | 'radius' | 'reach'>): Task {
    const made: THREE.Object3D[] = [];
    return { ...at, steps: () => this.show(zone, floors, made), clear: () => discardAll(made) };
  }

  private *show(zone: GroundZone, floors: readonly Floor[], made: THREE.Object3D[]): Generator<void> {
    const { floor, water } = yield* buildTile(zone, floors, (x, z) => deepest(this.heightmap, x, z));
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string): void => {
      sendOnce(geometry);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `ground-${zone.name}-${name}`;
      mesh.receiveShadow = true;
      mesh.castShadow = name === 'floor';
      markStill(mesh);
      this.group.add(mesh);
      made.push(mesh);
    };
    add(floor, pavingMaterial(), 'floor');
    if (water) add(water, this.water as unknown as THREE.Material, 'water');
  }
}
