import type * as THREE from 'three/webgpu';
import { nextFrame } from '../../core/pace';
import { restHere } from '../../render/three/observer';
import type { Programs } from '../../render/programs';
import type { Uploads } from '../../render/uploads';
import { fleetDraw } from '../../vehicles/fleet';
import type { Aerialways } from '../../world/aerialways';
import type { ParkedCars } from '../../world/parkedCars';
import type { Pedestrians } from '../../world/pedestrians';
import type { Traffic } from '../../world/traffic';
import type { Late } from '../play/late';
import type { Errands } from './errands';

interface Parts {
  errands: Errands;
  programs: Programs;
  uploads: Uploads;
  scene: THREE.Scene;
  late: Late;
}

/** Lo que llega con la ciudad ya armada: sus programas se compilan antes de que aparezca. */
export class Arrivals {
  constructor(private readonly parts: Parts) {}

  /** Tráfico por las calles reales. `playing`: ¿llegó cuando ya se jugaba? */
  traffic(load: () => Promise<Traffic | null>, playing: () => boolean): Promise<void> {
    const { errands, late } = this.parts;
    return errands.soon('traffic', load, async (loaded) => {
      await this.park(loaded.group);
      loaded.late = playing();
      late.traffic = loaded;
    });
  }

  /** Autos estacionados junto a las veredas (con el mismo programa de los del tráfico). */
  parked(load: () => Promise<ParkedCars | null>): Promise<void> {
    const { errands, late } = this.parts;
    return errands.soon('parked', load, async (loaded) => {
      await this.park(loaded.group);
      late.parkedCars = loaded;
    });
  }

  people(load: () => Promise<Pedestrians | null>): Promise<void> {
    const { errands, programs, scene, late } = this.parts;
    return errands.soon('people', load, async (loaded) => {
      // Sus shaders (también los de sombra) se compilan antes de que aparezca el primero.
      await loaded.warm((group) => programs.compile(group));
      await nextFrame();
      await loaded.warm((group) => programs.shadows([group]));
      restHere(loaded.group);
      scene.add(loaded.group);
      late.pedestrians = loaded;
    });
  }

  aerialways(load: () => Promise<Aerialways | null>): Promise<void> {
    const { errands, programs, scene, late } = this.parts;
    return errands.later('aerialways', load, async (loaded) => {
      await programs.compile(loaded.group);
      scene.add(loaded.group);
      late.aerialways = loaded;
    });
  }

  /** Todas las carrocerías en una geometría pesan 10 MB: suben por partes. */
  private async park(group: THREE.Object3D): Promise<void> {
    const { programs, uploads, scene } = this.parts;
    if (fleetDraw.together) await uploads.tree(group);
    await programs.compile(group);
    restHere(group);
    scene.add(group);
  }
}
