import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GameConfig } from '../core/types';
import type { Solids } from '../vehicles/solids';
import { InstancedMesh } from '../render/three/instancing';
import { type Node, tsl } from '../render/tsl';

export type SignalsConfig = GameConfig['traffic']['signals'];

/** Un semáforo: dónde se para el poste, hacia dónde avanzan los carros que lo miran y qué muestra. */
export interface Signal {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  /** Hasta dónde llega el brazo sobre la calzada (m). */
  reach: number;
  /** De los postes negros de brazo curvo (config: `hooks`), que traen su propio alcance. */
  hook: boolean;
  /** Luz encendida ahora: 0 = rojo, 1 = amarillo, 2 = verde. */
  light: () => number;
}

function painted(g: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex);
  const colors = new Float32Array(out.getAttribute('position').count * 3);
  for (let k = 0; k < colors.length; k += 3) colors.set([c.r, c.g, c.b], k);
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.deleteAttribute('uv');
  return out;
}

/**
 * Poste con brazo y dos cabezas (una sobre la calzada y otra a la altura de la vista). En su marco, +z
 * mira a los carros que llegan y el brazo sale hacia −x, con un metro de largo: la malla lo estira.
 */
function geometries(cfg: SignalsConfig): { post: THREE.BufferGeometry; head: THREE.BufferGeometry; lenses: THREE.BufferGeometry } {
  const { post: p, head: h } = cfg;
  const shaft = new THREE.CylinderGeometry(p.radius * 0.8, p.radius, p.height, 10).translate(0, p.height / 2, 0);
  const foot = new THREE.CylinderGeometry(p.radius * 1.9, p.radius * 2.1, 0.22, 10).translate(0, 0.11, 0);
  const post = mergeGeometries([painted(shaft, p.color), painted(foot, p.color)]);
  const [w, tall, deep] = h.size;
  const parts = [
    painted(new THREE.BoxGeometry(w, tall, deep), h.color),
    painted(new THREE.BoxGeometry(w * 1.45, tall * 1.18, 0.02).translate(0, 0, -deep / 2), h.plate),
  ];
  const step = tall / 3;
  const discs: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const y = tall / 2 - step * (k + 0.5);
    // Visera sobre cada luz.
    const visor = new THREE.CylinderGeometry(h.lens * 1.18, h.lens * 1.18, 0.16, 10, 1, true, -Math.PI / 2, Math.PI);
    visor.rotateX(Math.PI / 2).translate(0, y, deep / 2 + 0.08);
    const flipped = visor.clone();
    const index = flipped.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      index.setX(i, index.getX(i + 1));
      index.setX(i + 1, a);
    }
    parts.push(painted(visor, h.plate), painted(flipped, h.plate));
    const disc = new THREE.CircleGeometry(h.lens, 14).translate(0, y, deep / 2 + 0.006).toNonIndexed();
    disc.deleteAttribute('uv');
    disc.setAttribute('aLamp', new THREE.BufferAttribute(new Float32Array(disc.getAttribute('position').count).fill(k), 1));
    discs.push(disc);
  }
  return { post, head: mergeGeometries(parts), lenses: mergeGeometries(discs) };
}

/** El poste negro de una pieza: derecho hasta donde se dobla y, de ahí, un arco hacia −x que termina sobre la calzada. */
function hookGeometry({ hook: h }: SignalsConfig): THREE.BufferGeometry {
  const line = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, h.bend, 0)];
  for (let k = 1; k <= h.parts; k++) {
    const a = ((k / h.parts) * Math.PI) / 2;
    line.push(new THREE.Vector3((Math.cos(a) - 1) * h.reach, h.bend + Math.sin(a) * (h.height - h.bend), 0));
  }
  const tubes = line.slice(1).map((to, k) => {
    const from = line[k];
    const long = from.distanceTo(to);
    const thin = (n: number): number => h.radius[0] + ((h.radius[1] - h.radius[0]) * n) / (line.length - 1);
    const g = new THREE.CylinderGeometry(thin(k + 1), thin(k), long, 8, 1, true).translate(0, long / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()));
    return painted(g.translate(from.x, from.y, from.z), h.color);
  });
  const foot = new THREE.CylinderGeometry(h.radius[0] * 1.5, h.radius[0] * 2.3, h.foot, 8).translate(0, h.foot / 2, 0);
  return mergeGeometries([...tubes, painted(foot, h.color)]);
}

/** Los semáforos de los cruces cercanos, con la misma luz que obedece el tráfico. */
export class TrafficSignals {
  readonly group = new THREE.Group();
  private readonly posts: InstancedMesh;
  private readonly hooks: InstancedMesh;
  private readonly heads: InstancedMesh;
  private readonly lenses: InstancedMesh;
  private readonly lit: THREE.InstancedBufferAttribute;
  private list: Signal[] = [];

  constructor(private readonly cfg: SignalsConfig) {
    const { post, head, lenses } = geometries(cfg);
    const metal = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.1 });
    const max = cfg.max;
    // El brazo es otra copia del poste, acostada: una sola malla y un solo dibujo.
    this.posts = new InstancedMesh(post, metal, max * 2);
    this.hooks = new InstancedMesh(hookGeometry(cfg), metal, cfg.hook.max);
    this.heads = new InstancedMesh(head, metal, max * 2);
    this.lit = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 1);
    lenses.setAttribute('aLit', this.lit);
    const lens = new THREE.MeshStandardNodeMaterial({ roughness: 0.35 });
    const { attribute, vec3, step, abs, float } = tsl;
    const lamp: Node = attribute('aLamp', 'float');
    const tones = cfg.lights.map((hex) => new THREE.Color(hex)).map((c) => vec3(c.r, c.g, c.b));
    const tone = tones[0].mul(step(lamp, 0.5)).add(tones[1].mul(step(abs(lamp.sub(1)), 0.5))).add(tones[2].mul(step(1.5, lamp)));
    const on = step(abs(lamp.sub(attribute('aLit', 'float'))), float(0.5));
    lens.colorNode = tone.mul(cfg.off);
    lens.emissiveNode = tone.mul(on).mul(cfg.glow);
    this.lenses = new InstancedMesh(lenses, lens, max * 2);
    this.lenses.instanceMatrix = this.heads.instanceMatrix;
    for (const mesh of [this.posts, this.hooks, this.heads, this.lenses]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.posts.castShadow = true;
    this.hooks.castShadow = true;
    this.heads.castShadow = true;
    this.group.name = 'traffic-signals';
  }

  /** Cambia los que se ven: los del último lugar por donde pasó el jugador. */
  place(signals: Signal[]): void {
    const { post: p, head: h, hook, max } = this.cfg;
    this.list = signals.slice(0, max);
    let [posts, hooks] = [0, 0];
    const m = new THREE.Matrix4();
    const turn = new THREE.Matrix4();
    const piece = new THREE.Matrix4();
    const place = (mesh: InstancedMesh, at: number, local: THREE.Matrix4): void => {
      mesh.setMatrixAt(at, piece.multiplyMatrices(m, local));
    };
    const arm = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    this.list.forEach((s, k) => {
      m.makeTranslation(s.x, s.y, s.z).multiply(turn.makeRotationY(Math.atan2(-s.dx, -s.dz)));
      if (s.hook && hooks < hook.max) {
        place(this.hooks, hooks++, local.identity());
        place(this.heads, k * 2, local.makeTranslation(-hook.reach, hook.height - h.size[1] * 0.5, 0.09));
        place(this.heads, k * 2 + 1, local.makeTranslation(0, p.eye, hook.radius[0] + h.size[2] / 2 + 0.03));
        return;
      }
      place(this.posts, posts++, local.identity());
      const reach = s.reach;
      arm.makeRotationZ(Math.PI / 2 - p.rise).setPosition(0, p.height - 0.12, 0);
      place(this.posts, posts++, arm.multiply(local.makeScale(0.75, reach / p.height, 0.75)));
      const tip = p.height - 0.12 + Math.tan(p.rise) * reach;
      place(this.heads, k * 2, local.makeTranslation(-reach + 0.1, tip - h.size[1] * 0.35, 0.09));
      place(this.heads, k * 2 + 1, local.makeTranslation(0, p.eye, p.radius + h.size[2] / 2 + 0.03));
    });
    this.heads.count = this.lenses.count = this.list.length * 2;
    [this.posts.count, this.hooks.count] = [posts, hooks];
    this.posts.instanceMatrix.needsUpdate = this.hooks.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
    this.lit.array.fill(-1);
    this.update();
  }

  /** Los postes cercanos, para chocar con ellos (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    const { radius, height } = this.cfg.post;
    // El pie es más ancho que el tubo.
    for (const s of this.list) if (Math.abs(s.x - x) < reach && Math.abs(s.z - z) < reach) out.round(s.x, s.z, radius * 2, s.y, s.y + height);
  }

  /** Cada cuadro: enciende la luz que toca. */
  update(): void {
    let changed = false;
    this.list.forEach((s, k) => {
      const light = s.light();
      if (this.lit.array[k * 2] === light) return;
      this.lit.array[k * 2] = this.lit.array[k * 2 + 1] = light;
      changed = true;
    });
    if (changed) this.lit.needsUpdate = true;
  }
}
