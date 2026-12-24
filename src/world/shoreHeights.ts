import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import type { BuildingRecord } from './buildings';
import type { Heightmap } from './heightmap';
import type { Lakes } from './lakes';

/**
 * Hasta qué altura tapa el cielo cada celda del mundo, para que el agua refleje la orilla: el relieve
 * más `clutter` m (casas bajas, árboles) y los edificios de los tramos que se han cargado.
 */
export class ShoreHeights {
  readonly texture: THREE.DataTexture;
  /** Esquina (x, z) y el inverso del tamaño (1/m), como el mapa del fondo. */
  readonly rect: THREE.Vector4;
  private readonly data: Uint8Array;
  private readonly width: number;
  private readonly height: number;
  private readonly cell: number;
  private dirty = false;
  private wait = 0;

  constructor(
    hm: Heightmap,
    private readonly waterLevel: number,
    lakes: Lakes,
    private readonly cfg: GameConfig['water']['reflection'],
  ) {
    const { step } = cfg;
    this.width = Math.ceil(hm.width / step);
    this.height = Math.ceil(hm.height / step);
    this.cell = hm.spacing * step;
    this.data = new Uint8Array(this.width * this.height);
    for (let r = 0, at = 0; r < this.height; r++) {
      for (let c = 0; c < this.width; c++, at++) {
        const y = hm.at(c * step, r * step) - waterLevel;
        if (y > 0) this.data[at] = this.code(y + cfg.clutter);
      }
    }
    // Un lago de loma tapa el cielo hasta su agua, no como una orilla con casas.
    lakes.nodes(hm, step, (c, r, level) => {
      if (hm.at(c * step, r * step) < level) this.data[r * this.width + c] = this.code(level - waterLevel);
    });
    const t = new THREE.DataTexture(this.data, this.width, this.height, THREE.RedFormat);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    this.texture = t;
    const half = this.cell / 2;
    this.rect = new THREE.Vector4(hm.xmin - half, hm.zmin - half, 1 / (this.width * this.cell), 1 / (this.height * this.cell));
  }

  private code(y: number): number {
    return Math.min(Math.round((y / this.cfg.range) * 255), 255);
  }

  add(records: readonly BuildingRecord[]): void {
    const { x: x0, y: z0 } = this.rect;
    for (const { minX, maxX, minZ, maxZ, y1 } of records) {
      const value = this.code(y1 - this.waterLevel);
      const last = Math.min(Math.floor((maxZ - z0) / this.cell), this.height - 1);
      for (let r = Math.max(Math.floor((minZ - z0) / this.cell), 0); r <= last; r++) {
        for (let c = Math.max(Math.floor((minX - x0) / this.cell), 0); c <= Math.min(Math.floor((maxX - x0) / this.cell), this.width - 1); c++) {
          const at = r * this.width + c;
          if (this.data[at] < value) {
            this.data[at] = value;
            this.dirty = true;
          }
        }
      }
    }
  }

  /** Sube lo nuevo, a lo más una vez cada `refreshSeconds`. */
  update(dt: number): void {
    this.wait -= dt;
    if (!this.dirty || this.wait > 0) return;
    this.dirty = false;
    this.wait = this.cfg.refreshSeconds;
    this.texture.needsUpdate = true;
  }
}
