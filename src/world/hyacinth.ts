import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { HyacinthMaterial } from '../render/shading/hyacinth';
import type { Node } from '../render/tsl';
import { randomFrom } from './waterMaps';

type WaterConfig = GameConfig['water'];

/** Una mata: rosetas de hojas redondas y acopadas, y una espiga de flor (aPart = 1) que casi todas esconden. */
function plantGeometry(h: WaterConfig['hyacinth']): THREE.BufferGeometry {
  const { plants: p } = h;
  const random = randomFrom(h.seed + 1);
  const position: number[] = [];
  const normal: number[] = [];
  const part: number[] = [];
  const index: number[] = [];
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const e = new THREE.Euler();
  for (let k = 0; k < p.leaves; k++) {
    const turn = ((k + random() * 0.5) / p.leaves) * Math.PI * 2;
    // Las de adentro, más altas y paradas.
    const inner = k % 2 === 0 ? 0.55 : 1;
    const tilt = THREE.MathUtils.degToRad(p.tiltDeg) * inner * (0.8 + random() * 0.5);
    const y = p.height[0] + (p.height[1] - p.height[0]) * (inner < 1 ? 0.6 + random() * 0.4 : random() * 0.45);
    matrix.makeRotationFromEuler(e.set(0, -turn, -tilt, 'YXZ'));
    matrix.setPosition(Math.cos(turn) * p.reach * inner, y, Math.sin(turn) * p.reach * inner);
    n.set(0, 1, 0).transformDirection(matrix);
    const first = position.length / 3;
    const radius = p.leafRadius * (0.8 + random() * 0.4);
    v.set(0, -p.cup, 0).applyMatrix4(matrix);
    position.push(v.x, v.y, v.z);
    normal.push(n.x, n.y, n.z);
    part.push(0);
    for (let s = 0; s < p.sides; s++) {
      const a = (s / p.sides) * Math.PI * 2;
      const [x, z] = [Math.cos(a), Math.sin(a)];
      v.set(x * radius, 0, z * radius).applyMatrix4(matrix);
      position.push(v.x, v.y, v.z);
      // Bordes acopados: la normal se abre un poco hacia adentro.
      n.set(-x * 0.35, 1, -z * 0.35).normalize().transformDirection(matrix);
      normal.push(n.x, n.y, n.z);
      part.push(0);
      index.push(first, first + 1 + ((s + 1) % p.sides), first + 1 + s);
    }
  }
  for (const turn of [0, Math.PI / 2]) {
    const first = position.length / 3;
    const [x, z] = [Math.cos(turn) * 0.045, Math.sin(turn) * 0.045];
    for (const [side, y] of [[-0.5, p.flowerHeight * 0.55], [0.5, p.flowerHeight * 0.55], [1, p.flowerHeight * 0.8], [0, p.flowerHeight], [-1, p.flowerHeight * 0.8]]) {
      position.push(x * side, y, z * side);
      normal.push(0, 1, 0);
      part.push(1);
    }
    index.push(first, first + 1, first + 2, first, first + 2, first + 4, first + 4, first + 2, first + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(index);
  return g;
}

/**
 * Lechuguines con volumen alrededor de la cámara: las mismas matas que pinta el agua, en una sola llamada.
 * Viven en el marco de la deriva, así que la corriente las mueve en el shader; la lista solo se rehace
 * cuando la cámara se aleja `recenter` m de donde se armó.
 */
export class Hyacinths {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly shown: THREE.InstancedBufferAttribute;
  private readonly center = new THREE.Vector2(Infinity, Infinity);

  constructor(
    /** Matas de una baldosa: x, z, giro y tamaño. */
    private readonly plants: Float32Array,
    private readonly cfg: WaterConfig,
    readonly material: HyacinthMaterial,
  ) {
    const { max } = cfg.hyacinth.plants;
    const source = plantGeometry(cfg.hyacinth);
    for (const [name, value] of Object.entries(source.attributes)) this.geometry.setAttribute(name, value);
    this.geometry.setIndex(source.index);
    this.shown = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.geometry.setAttribute('aPlant', this.shown);
    this.geometry.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.name = 'hyacinths';
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
  }

  static create(plants: Float32Array, cfg: WaterConfig, time: Node, waterY: number): Hyacinths {
    return new Hyacinths(plants, cfg, new HyacinthMaterial(cfg, time, waterY));
  }

  update(time: number, camera: THREE.Vector3, waterY: number): void {
    const { hyacinth: h, flow } = this.cfg;
    const { distance, recenter, max } = h.plants;
    // De más arriba que `distance` ninguna queda al alcance.
    if (camera.y - waterY > distance) {
      this.mesh.visible = false;
      return;
    }
    const x = camera.x - flow[0] * time * h.drift;
    const z = camera.z - flow[1] * time * h.drift;
    if (Math.hypot(x - this.center.x, z - this.center.y) > recenter) {
      this.center.set(x, z);
      const reach = distance + recenter;
      const out = this.shown.array as Float32Array;
      const { tile } = h;
      let count = 0;
      for (let tj = Math.floor((z - reach) / tile); tj <= Math.floor((z + reach) / tile); tj++) {
        for (let ti = Math.floor((x - reach) / tile); ti <= Math.floor((x + reach) / tile); ti++) {
          for (let k = 0; k < this.plants.length && count < max; k += 4) {
            const px = this.plants[k] + ti * tile;
            const pz = this.plants[k + 1] + tj * tile;
            if ((px - x) ** 2 + (pz - z) ** 2 > reach * reach) continue;
            out[count * 4] = px;
            out[count * 4 + 1] = pz;
            out[count * 4 + 2] = this.plants[k + 2];
            out[count * 4 + 3] = this.plants[k + 3];
            count++;
          }
        }
      }
      this.geometry.instanceCount = count;
      this.shown.clearUpdateRanges();
      this.shown.addUpdateRange(0, count * 4);
      this.shown.needsUpdate = true;
    }
    this.mesh.visible = this.geometry.instanceCount > 0;
  }
}
