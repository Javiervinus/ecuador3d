import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type Node, tsl } from '../render/tsl';
import type { Uploads } from '../render/uploads';
import type { BuildingIndex } from './buildings';
import type { FindDistrict } from './relief/districts';
import { type Rgb, lerp, palette, rand } from './rings';
import type { LampData } from './streetLamps';

type WiresConfig = GameConfig['overheadWires'];
type Point = [number, number, number];

/** Azar de cada decisión de un poste. */
const SALT = { served: 301, primary: 302, bundle: 303, drops: 304, drum: 305, coil: 306, box: 307, cross: 308, cable: 320 } as const;

/** Lo que se dibuja de una celda: los cables (cintas que miran a la cámara) y los herrajes de los postes. */
class CellBuilder {
  private readonly line = { position: [] as number[], direction: [] as number[], size: [] as number[], color: [] as number[], index: [] as number[] };
  private readonly gear = { position: [] as number[], normal: [] as number[], color: [] as number[], index: [] as number[] };

  constructor(
    private readonly origin: Point,
    private readonly cfg: WiresConfig,
  ) {}

  /** Un cable de a a b que cuelga `sag` metros al medio. */
  cable(a: Point, b: Point, sag: number, width: number, color: Rgb): void {
    const { line, origin } = this;
    const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / this.cfg.segment));
    const at = (t: number): Point => [lerp(a[0], b[0], t), lerp(a[1], b[1], t) - 4 * sag * t * (1 - t), lerp(a[2], b[2], t)];
    const first = line.position.length / 3;
    for (let k = 0; k <= n; k++) {
      const p = at(k / n);
      const [q, r] = [at(Math.max(0, (k - 0.5) / n)), at(Math.min(1, (k + 0.5) / n))];
      const d = [r[0] - q[0], r[1] - q[1], r[2] - q[2]];
      const size = Math.hypot(d[0], d[1], d[2]) || 1;
      for (const side of [-1, 1]) {
        line.position.push(p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]);
        line.direction.push(d[0] / size, d[1] / size, d[2] / size);
        line.size.push(side, width);
        line.color.push(...color);
      }
      if (k < n) {
        const v = first + k * 2;
        line.index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
      }
    }
  }

  /** Prisma de `sides` caras alrededor de un eje de a a b. */
  bar(a: Point, b: Point, radius: number, sides: number, color: Rgb, caps = true): void {
    const { gear, origin } = this;
    const axis = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const u = new THREE.Vector3(0, 1, 0).cross(axis);
    if (u.lengthSq() < 1e-4) u.set(1, 0, 0);
    u.normalize();
    const v = axis.clone().cross(u);
    const push = (p: Point, r: THREE.Vector3, normal: THREE.Vector3): number => {
      gear.position.push(p[0] + r.x * radius - origin[0], p[1] + r.y * radius - origin[1], p[2] + r.z * radius - origin[2]);
      gear.normal.push(normal.x, normal.y, normal.z);
      gear.color.push(...color);
      return gear.position.length / 3 - 1;
    };
    const ring = Array.from({ length: sides }, (_, k) => {
      const angle = ((k + 0.5) / sides) * Math.PI * 2;
      return u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle));
    });
    ring.forEach((r, k) => {
      const next = ring[(k + 1) % sides];
      const [p, q, s, t] = [push(a, r, r), push(a, next, next), push(b, next, next), push(b, r, r)];
      gear.index.push(p, q, s, p, s, t);
    });
    if (!caps) return;
    for (const [end, sign] of [[a, -1], [b, 1]] as const) {
      const normal = axis.clone().multiplyScalar(sign);
      const ids = ring.map((r) => push(end, r, normal));
      for (let k = 1; k + 1 < sides; k++) gear.index.push(ids[0], ids[sign > 0 ? k : k + 1], ids[sign > 0 ? k + 1 : k]);
    }
  }

  build(wires: THREE.Material, metal: THREE.Material): THREE.Mesh[] {
    const { line, gear, origin } = this;
    const out: THREE.Mesh[] = [];
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string): THREE.Mesh => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(origin[0], origin[1], origin[2]);
      mesh.name = name;
      mesh.updateMatrixWorld();
      mesh.matrixAutoUpdate = false;
      out.push(mesh);
      return mesh;
    };
    if (line.index.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(line.position, 3));
      g.setAttribute('aDirection', new THREE.Float32BufferAttribute(line.direction, 3));
      g.setAttribute('aSize', new THREE.Float32BufferAttribute(line.size, 2));
      g.setAttribute('aColor', new THREE.BufferAttribute(Uint8Array.from(line.color), 3, true));
      g.setIndex(line.index);
      g.computeBoundingSphere();
      add(g, wires, 'wires').renderOrder = 1;
    }
    if (gear.index.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(gear.position, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(gear.normal, 3));
      g.setAttribute('color', new THREE.BufferAttribute(Uint8Array.from(gear.color), 3, true));
      g.setIndex(gear.index);
      g.computeBoundingSphere();
      const mesh = add(g, metal, 'pole-gear');
      mesh.castShadow = false;
      mesh.receiveShadow = true;
    }
    return out;
  }
}

/**
 * Cable que nunca baja de un píxel de ancho: si su grosor real es menor, se dibuja de un píxel y más
 * transparente. Así una línea lejana se apaga en vez de titilar.
 */
function wireMaterial(): THREE.Material {
  const { attribute, cameraPosition, cameraProjectionMatrix, cross, max, modelWorldMatrix, normalize, positionLocal, screenSize, varying, vec4 } = tsl;
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const size: Node = attribute('aSize', 'vec2');
  const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const ray = cameraPosition.sub(world);
  const pixel = max(ray.length(), 0.1).mul(2).div(cameraProjectionMatrix.element(1).element(1).mul(screenSize.y));
  const width = max(size.y, pixel);
  material.positionNode = positionLocal.add(normalize(cross(attribute('aDirection', 'vec3'), ray)).mul(size.x).mul(width).mul(0.5));
  material.colorNode = vec4(attribute('aColor', 'vec3'), varying(size.y.div(width)));
  return material;
}

/**
 * Tendido eléctrico y de telefonía de poste a poste: los postes son los del alumbrado, y dónde sigue la
 * línea sale de hacia dónde mira su brazo. En los datos no hay cables: cuántos lleva cada barrio es una
 * estimación hecha con fotos de la calle (config/game.json → overheadWires).
 */
export class OverheadWires {
  readonly group = new THREE.Group();
  private readonly cells = new Map<string, number[]>();
  private readonly loaded = new Map<string, THREE.Mesh[] | null>();
  private readonly wires = wireMaterial();
  private readonly metal: THREE.Material;
  private readonly color: (list: string[], v: number) => Rgb;

  constructor(
    private readonly lamps: LampData,
    private readonly cfg: WiresConfig,
    private readonly district: FindDistrict,
    private readonly buildings: BuildingIndex,
    private readonly uploads: Uploads,
    /** ¿Ya llegaron los edificios de este punto? Sin ellos no se sabe adónde va cada acometida. */
    private readonly ready: (x: number, z: number) => boolean,
  ) {
    this.group.name = 'overhead-wires';
    this.metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.1 });
    const byte = (v: number): number => Math.round(v);
    this.color = (list, v) => palette(list)[Math.min(list.length - 1, Math.floor(v * list.length))].map(byte) as Rgb;
    for (let k = 0; k < lamps.count; k++) {
      if (!lamps.pole[k] || lamps.elevated[k]) continue;
      const key = this.key(lamps.x[k], lamps.z[k]);
      const list = this.cells.get(key);
      if (list) list.push(k);
      else this.cells.set(key, [k]);
    }
  }

  private key(x: number, z: number): string {
    return `${Math.floor(x / this.cfg.cell)},${Math.floor(z / this.cfg.cell)}`;
  }

  /** El poste que sigue por la misma vereda, del lado de `sign` del brazo; −1 si ahí termina la línea. */
  private next(k: number, sign: number): number {
    const { lamps, cfg } = this;
    const [x, z, arm] = [lamps.x[k], lamps.z[k], lamps.arm[k]];
    const [tx, tz] = [-Math.sin(arm) * sign, Math.cos(arm) * sign];
    let best = -1;
    let score = Infinity;
    const reach = Math.ceil(cfg.maxSpan / cfg.cell);
    const [ci, cj] = [Math.floor(x / cfg.cell), Math.floor(z / cfg.cell)];
    for (let j = cj - reach; j <= cj + reach; j++) {
      for (let i = ci - reach; i <= ci + reach; i++) {
        for (const q of this.cells.get(`${i},${j}`) ?? []) {
          if (q === k) continue;
          const [dx, dz] = [lamps.x[q] - x, lamps.z[q] - z];
          const along = dx * tx + dz * tz;
          if (along < 6 || along > cfg.maxSpan) continue;
          const across = Math.abs(dx * tz - dz * tx);
          if (across > along * cfg.maxTurn) continue;
          // Del mismo lado de la calle: el brazo mira más o menos igual.
          if (Math.cos(lamps.arm[q] - arm) < 0.8) continue;
          const s = along + across * 3;
          if (s < score) [best, score] = [q, s];
        }
      }
    }
    return best;
  }

  /** Dónde llega una acometida que sale del poste hacia (dx, dz): la primera fachada, o null. */
  private facade(x: number, z: number, dx: number, dz: number): { x: number; z: number; top: number } | null {
    for (let d = 1.5; d <= this.cfg.drops.reach; d += 0.4) {
      const b = this.buildings.at(x + dx * d, z + dz * d);
      if (b && b.y1 - b.y0 > 2.6) return { x: x + dx * (d - 0.3), z: z + dz * (d - 0.3), top: b.y1 };
    }
    return null;
  }

  private build(key: string): THREE.Mesh[] {
    const { lamps, cfg } = this;
    const list = this.cells.get(key)!;
    const [i, j] = key.split(',').map(Number);
    const origin: Point = [(i + 0.5) * cfg.cell, lamps.y[list[0]], (j + 0.5) * cfg.cell];
    const m = new CellBuilder(origin, cfg);
    for (const k of list) {
      const seed = (Math.round(lamps.x[k] * 2) * 73856093) ^ (Math.round(lamps.z[k] * 2) * 19349663);
      const r = (salt: number): number => rand(seed, salt);
      const about = cfg.districts[this.district(lamps.x[k], lamps.z[k], 1).id as keyof typeof cfg.districts] ?? cfg.districts.default;
      if (r(SALT.served) >= about.share) continue;
      const [x, y, z, h, arm] = [lamps.x[k], lamps.y[k], lamps.z[k], lamps.h[k], lamps.arm[k]];
      const [ax, az] = [Math.cos(arm), Math.sin(arm)];
      const [tx, tz] = [-az, ax];
      const at = (p: number, up: number, out: number): Point => [x + ax * out + tx * p, y + up, z + az * out + tz * p];
      const top = h * cfg.top;
      const concrete = this.color(cfg.gear.colors, r(SALT.box));
      const follow = this.next(k, 1);
      const before = this.next(k, -1);
      if (follow < 0 && before < 0) continue;

      // Cruceta con sus aisladores.
      const wing = cfg.gear.crossarm / 2;
      m.bar(at(0, top, -wing), at(0, top, wing), 0.05, 4, concrete);
      const phases = [-wing + 0.08, -wing * 0.25, wing - 0.08];
      for (const p of phases) m.bar(at(0, top + 0.04, p), at(0, top + 0.24, p), 0.045, 6, [70, 48, 40]);
      if (r(SALT.drum) < about.drum) {
        // Transformador con sus tapas y su soporte.
        m.bar(at(0.42, top - 1.5, 0), at(0.42, top - 0.62, 0), 0.27, 10, [118, 124, 126]);
        m.bar(at(0.42, top - 0.62, 0.1), at(0.42, top - 0.42, 0.1), 0.05, 6, [70, 48, 40]);
        m.bar(at(0, top - 1.1, 0), at(0.42, top - 1.1, 0), 0.05, 4, concrete);
      }
      if (r(SALT.coil) < about.coil) {
        // Rollo de cable que sobra, amarrado al poste.
        const n = 9;
        const [cy, cr] = [h * cfg.low - 0.35, 0.32];
        for (let s = 0; s < n; s++) {
          const [a, b] = [(s / n) * Math.PI * 2, ((s + 1) / n) * Math.PI * 2];
          m.bar(at(0.17 + Math.cos(a) * cr * 0.25, cy + Math.sin(a) * cr, 0.16 + Math.cos(a) * cr), at(0.17 + Math.cos(b) * cr * 0.25, cy + Math.sin(b) * cr, 0.16 + Math.cos(b) * cr), 0.035, 5, [22, 22, 24], false);
        }
      }
      if (r(SALT.box) < about.box) m.bar(at(0.05, h * cfg.low - 1.4, 0.2), at(0.05, h * cfg.low - 0.95, 0.2), 0.17, 4, [150, 152, 150]);

      if (follow >= 0) {
        const [qx, qy, qz, qh, qa] = [lamps.x[follow], lamps.y[follow], lamps.z[follow], lamps.h[follow], lamps.arm[follow]];
        const [bx, bz] = [Math.cos(qa), Math.sin(qa)];
        const end = (up: number, out: number): Point => [qx + bx * out, qy + up, qz + bz * out];
        const span = Math.hypot(qx - x, qz - z);
        for (const p of phases) m.cable(at(0, top + 0.24, p), end(qh * cfg.top + 0.24, p), span * cfg.sag.power, cfg.width.power, this.color(cfg.colors.power, 0));
        // Red de baja tensión: cables juntos, un poco más abajo.
        const mid = h * cfg.middle;
        for (let c = 0; c < cfg.secondary; c++) m.cable(at(0, mid - c * 0.16, 0.14), end(qh * cfg.middle - c * 0.16, 0.14), span * cfg.sag.power * 1.15, cfg.width.secondary, this.color(cfg.colors.cable, r(SALT.cable + c)));
        // Telefonía e internet: un manojo que cada cable cuelga a su manera.
        const bundle = Math.round(lerp(about.bundle[0], about.bundle[1], r(SALT.bundle)));
        for (let c = 0; c < bundle; c++) {
          const [q1, q2, q3] = [r(SALT.cable + 10 + c * 3), r(SALT.cable + 11 + c * 3), r(SALT.cable + 12 + c * 3)];
          const spread = cfg.spread;
          m.cable(
            at(0, h * cfg.low + (q1 - 0.5) * spread, 0.16 + q2 * 0.06), end(qh * cfg.low + (q2 - 0.5) * spread, 0.16 + q3 * 0.06),
            span * lerp(cfg.sag.loose[0], cfg.sag.loose[1], q3 * q3), lerp(cfg.width.loose[0], cfg.width.loose[1], q1 * q1), this.color(cfg.colors.cable, q2),
          );
        }
      }
      // Acometidas: del poste a las casas de su vereda, y alguna que cruza la calle.
      const drops = Math.round(lerp(about.drops[0], about.drops[1], r(SALT.drops)));
      for (let c = 0; c < drops; c++) {
        const [q1, q2] = [r(SALT.cross + 20 + c * 2), r(SALT.cross + 21 + c * 2)];
        const across = r(SALT.cross + 60 + c) < cfg.drops.across ? 1 : -1;
        const angle = arm + (across > 0 ? 0 : Math.PI) + (q1 - 0.5) * 2 * cfg.drops.fan;
        const hit = this.facade(x, z, Math.cos(angle), Math.sin(angle));
        if (!hit) continue;
        const up = h * lerp(cfg.low, cfg.middle, q2);
        const to: Point = [hit.x, Math.min(hit.top - 0.35, y + lerp(cfg.drops.height[0], cfg.drops.height[1], q2)), hit.z];
        m.cable(at(0, up, across * 0.14), to, Math.hypot(hit.x - x, hit.z - z) * cfg.sag.drop, cfg.width.loose[0], this.color(cfg.colors.cable, q1));
      }
    }
    return m.build(this.wires, this.metal);
  }

  /** Cada cuadro: pone las celdas cercanas (una por turno) y suelta las lejanas. */
  update(x: number, z: number): void {
    const { cell, radius } = this.cfg;
    const reach = Math.ceil(radius / cell);
    const [ci, cj] = [Math.floor(x / cell), Math.floor(z / cell)];
    const distance = (i: number, j: number): number =>
      Math.hypot(Math.max(0, Math.abs((i + 0.5) * cell - x) - cell / 2), Math.max(0, Math.abs((j + 0.5) * cell - z) - cell / 2));
    for (const [key, meshes] of this.loaded) {
      const [i, j] = key.split(',').map(Number);
      if (!meshes || distance(i, j) <= radius + cell / 2) continue;
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      this.loaded.delete(key);
    }
    for (let j = cj - reach; j <= cj + reach; j++) {
      for (let i = ci - reach; i <= ci + reach; i++) {
        const key = `${i},${j}`;
        if (this.loaded.has(key) || !this.cells.has(key) || distance(i, j) > radius) continue;
        if (!this.ready((i + 0.5) * cell, (j + 0.5) * cell)) continue;
        this.loaded.set(key, null);
        void this.uploads.run(() => {
          const meshes = this.build(key);
          this.loaded.set(key, meshes);
          if (meshes.length) this.group.add(...meshes);
        });
        return;
      }
    }
  }
}
