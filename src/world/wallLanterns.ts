import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { fogTransmittance } from '../render/fog';
import { Halos } from '../render/halos';
import { nightLight } from '../render/nightLight';
import { tsl } from '../render/tsl';
import { LANTERN_STRIDE } from '../formats/relief';
import type { LampPoints } from './lampWorker';

type LightsConfig = GameConfig['render']['lighting']['streetLights'];

const { attribute, dot, max, positionWorld, smoothstep, vec4 } = tsl;

/**
 * La luz de los faroles de fachada (la pieza la arma relief/build.ts): el halo de cada uno y la mancha que
 * deja en su muro, que el mapa de los postes no puede dar (alumbra desde arriba). El charco en el suelo sí
 * sale de ese mapa (`points`). Dos dibujos en total, y ninguno de día.
 */
export class WallLanterns {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<number, readonly number[]>();
  private readonly tint: THREE.Color;
  private readonly halos: Halos;
  private readonly glow: THREE.Mesh<THREE.BufferGeometry, THREE.NodeMaterial>;

  constructor(
    private readonly cfg: LightsConfig,
    fog: GameConfig['render']['fog'],
  ) {
    this.group.name = 'wall-lanterns';
    const c = new THREE.Color(cfg.lantern.color);
    this.tint = c.multiplyScalar(cfg.lantern.power / (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b));
    const { radius, spread, strength } = cfg.lantern.glow;
    const material = new THREE.NodeMaterial();
    material.name = 'lantern-glow';
    material.fog = false;
    material.transparent = true;
    material.depthWrite = false;
    material.side = THREE.DoubleSide;
    material.blending = THREE.AdditiveBlending;
    const at = attribute('aSpot', 'vec2');
    const r2 = dot(at, at);
    // Luz de un punto a `spread` m del muro, apagada del todo en el borde de su cuadro.
    const fall = r2.div(spread * spread).add(1).pow(-1.5).mul(smoothstep(radius * radius, 0, r2));
    const { r, g, b } = this.tint;
    material.colorNode = vec4(tsl.vec3(r, g, b).mul(strength).mul(max(fall, 0)).mul(nightLight.uLightsOn).mul(fogTransmittance(fog)(positionWorld)), 1);
    this.halos = new Halos(
      { center: new THREE.InstancedBufferAttribute(new Float32Array(3), 3), tint: new THREE.InstancedBufferAttribute(new Float32Array(3), 3) },
      { ...cfg.halo, ...cfg.lantern.halo },
      fog,
    );
    this.halos.name = 'lantern-halos';
    this.halos.visible = false;
    this.glow = new THREE.Mesh(glowGeometry(1), material);
    this.glow.name = 'lantern-glow';
    this.glow.frustumCulled = false;
    this.glow.visible = false;
    this.group.add(this.glow, this.halos);
  }

  /** Cambia los faroles de un tramo. Devuelve si algo cambió. */
  set(chunk: number, list: readonly number[]): boolean {
    if (!list.length && !this.chunks.has(chunk)) return false;
    if (list.length) this.chunks.set(chunk, list);
    else this.chunks.delete(chunk);
    this.rebuild();
    return true;
  }

  private all(): number[] {
    return [...this.chunks.values()].flat();
  }

  /** Para el worker de los postes: cada farol alumbra la calle que tiene delante. */
  points(): LampPoints {
    const all = this.all();
    const n = all.length / LANTERN_STRIDE;
    const of = (value: (o: number) => number): Float32Array => Float32Array.from({ length: n }, (_, k) => value(k * LANTERN_STRIDE));
    const color = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const h = all[k * LANTERN_STRIDE + 5];
      this.tint.toArray(color, k * 3);
      for (let c = 0; c < 3; c++) color[k * 3 + c] *= this.cfg.underLamp * h * h;
    }
    return {
      x: of((o) => all[o]), z: of((o) => all[o + 2]), y: of((o) => all[o + 1] - all[o + 5]), h: of((o) => all[o + 5]), arm: of((o) => Math.atan2(all[o + 4], all[o + 3])), color,
    };
  }

  private rebuild(): void {
    const all = this.all();
    const n = all.length / LANTERN_STRIDE;
    if (!n) return;
    const geometry = glowGeometry(n);
    const center = new Float32Array(n * 3);
    const tint = new Float32Array(n * 3);
    const positions = geometry.attributes.position.array;
    const spots = geometry.attributes.aSpot.array;
    const { radius, lift } = this.cfg.lantern.glow;
    for (let k = 0; k < n; k++) {
      const [x, y, z, nx, nz, h, left, right, reach] = all.slice(k * LANTERN_STRIDE, (k + 1) * LANTERN_STRIDE);
      center.set([x, y, z], k * 3);
      this.tint.toArray(tint, k * 3);
      // El cuadro no pasa de las puntas del muro ni del suelo.
      const [a, b, low] = [-Math.min(radius, left), Math.min(radius, right), -Math.min(radius, h)];
      const back = reach - lift;
      [[a, low], [b, low], [b, radius], [a, radius]].forEach(([u, v], q) => {
        positions.set([x - nx * back + nz * u, y + v, z - nz * back - nx * u], (k * 4 + q) * 3);
        spots.set([u, v], (k * 4 + q) * 2);
      });
    }
    this.glow.geometry.dispose();
    this.glow.geometry = geometry;
    // La misma forma y el mismo material con otras luces: nada se recompila.
    const old = this.halos.geometry;
    const halos = new THREE.InstancedBufferGeometry();
    halos.setAttribute('position', old.attributes.position.clone());
    halos.setIndex(old.index!.clone());
    halos.setAttribute('aCenter', new THREE.InstancedBufferAttribute(center, 3));
    halos.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
    halos.instanceCount = n;
    this.halos.geometry = halos;
    old.dispose();
  }

  show(on: boolean): void {
    this.glow.visible = this.halos.visible = on && this.chunks.size > 0;
  }

  dispose(): void {
    this.halos.geometry.dispose();
    this.halos.material.dispose();
    this.glow.geometry.dispose();
    this.glow.material.dispose();
  }
}

/** `n` cuadros vacíos con su lugar respecto de la luz (`aSpot`, m). */
function glowGeometry(n: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const index = Array.from({ length: n }, (_, k) => [0, 1, 2, 0, 2, 3].map((q) => k * 4 + q)).flat();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 12), 3));
  geometry.setAttribute('aSpot', new THREE.BufferAttribute(new Float32Array(n * 8), 2));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
  return geometry;
}
