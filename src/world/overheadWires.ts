import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { InstancedMesh } from '../render/instancing';
import { lighting } from '../render/lightingUniforms';
import { nightLight } from '../render/nightLight';
import { sendOnce } from '../render/sendOnce';
import { nightShading } from '../render/shading/night';
import { type Node, tsl } from '../render/tsl';
import type { Uploads } from '../render/uploads';
import { type BuildingIndex, roofTop } from './buildings';
import type { CityShadow } from '../render/cityShadow';
import { type Rgb, lerp, palette, rand } from './rings';
import type { LampData } from './streetLamps';
import { type Post, type PostsWorld, UtilityPosts, type WireDistrict as District } from './utilityPosts';

type WiresConfig = GameConfig['overheadWires'];
type Point = [number, number, number];

/** Azar de cada decisión de un poste. */
const SALT = { served: 301, facing: 302, bundle: 303, drops: 304, drum: 305, coil: 306, box: 307, corner: 308, trunk: 309, hang: 310, cable: 320, drop: 500 } as const;

/** Lo que el tendido pregunta del mundo. */
export interface WiresWorld extends PostsWorld {
  buildings: BuildingIndex;
  uploads: Uploads;
  shadow: CityShadow;
  /** Material de los postes que se agregan. */
  concrete: THREE.Material;
  /** ¿Ya llegaron los edificios y las calles de este punto? Sin ellos no se sabe adónde va cada cable. */
  ready: (x: number, z: number) => boolean;
}

interface Cell {
  meshes: THREE.Mesh[];
  gone: boolean;
}

/** Un punto de una fachada, hacia dónde mira (nx, nz) y la altura de su techo. */
interface Wall {
  x: number;
  z: number;
  nx: number;
  nz: number;
  top: number;
}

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
    const n = Math.max(5, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / this.cfg.segment));
    this.strand(n, (t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t) - 4 * sag * t * (1 - t), lerp(a[2], b[2], t)], width, color);
  }

  /** Un cable por la curva `at` (t de 0 a 1), en `n` pedazos. */
  strand(n: number, at: (t: number) => Point, width: number, color: Rgb): void {
    const { line, origin } = this;
    const first = line.position.length / 3;
    for (let k = 0; k <= n; k++) {
      const p = at(k / n);
      const [q, r] = [at((k - 0.5) / n), at((k + 0.5) / n)];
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
      sendOnce(geometry);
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
 * transparente. Así una línea lejana se apaga en vez de titilar. De noche es casi negro contra el cielo y
 * solo lo aclara el farol que tiene cerca.
 */
function wireMaterial(): THREE.Material {
  const { attribute, cameraPosition, cameraProjectionMatrix, cross, float, max, modelWorldMatrix, normalize, positionLocal, positionWorld, screenSize, varying, vec3, vec4 } = tsl;
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  const size: Node = attribute('aSize', 'vec2');
  const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const ray = cameraPosition.sub(world);
  const pixel = max(ray.length(), 0.1).mul(2).div(cameraProjectionMatrix.element(1).element(1).mul(screenSize.y));
  const width = max(size.y, pixel);
  material.positionNode = positionLocal.add(normalize(cross(attribute('aDirection', 'vec3'), ray)).mul(size.x).mul(width).mul(0.5));
  const lamps = nightShading(nightLight).gyeNightLight(positionWorld, vec3(0, 1, 0), float(0)).mul(nightLight.uNightSurface.z);
  material.colorNode = vec4(attribute('aColor', 'vec3').mul(lighting.uSelfLight.add(lamps)), varying(size.y.div(width)));
  return material;
}

/** Poste de hormigón liso de 10 m, con el pie en el origen. */
function postGeometry(cfg: WiresConfig['post']): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(cfg.radius[1], cfg.radius[0], cfg.reference, 10).translate(0, cfg.reference / 2, 0);
  const c = new THREE.Color(cfg.color);
  const n = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, k) => [c.r, c.g, c.b][k % 3]), 3));
  return g;
}

/**
 * Tendido eléctrico y de telefonía de poste a poste (utilityPosts.ts): hacia dónde mira el brazo de cada uno
 * dice por dónde va la calle. En los datos no hay cables: cuántos lleva cada barrio es una estimación hecha
 * con fotos de la calle (config/game.json → overheadWires).
 */
export class OverheadWires {
  readonly group = new THREE.Group();
  readonly line: UtilityPosts;
  private readonly loaded = new Map<string, Cell>();
  /** Celdas que se están armando. */
  private working = 0;
  private readonly roots = new Map<Post, Post>();
  private readonly wires = wireMaterial();
  private readonly metal: THREE.Material;
  private readonly posts: InstancedMesh;

  constructor(
    lamps: LampData,
    private readonly cfg: WiresConfig,
    private readonly world: WiresWorld,
  ) {
    this.line = new UtilityPosts(lamps, cfg, world);
    this.group.name = 'overhead-wires';
    this.metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.1 });
    this.posts = new InstancedMesh(postGeometry(cfg.post), world.concrete, cfg.post.max);
    this.posts.count = 0;
    this.posts.visible = false;
    this.posts.frustumCulled = false;
    this.posts.castShadow = true;
    this.posts.receiveShadow = true;
    this.posts.name = 'wire-posts';
    world.shadow.limitFar(this.posts, 0);
    this.group.add(this.posts);
  }

  private color(list: string[], v: number): Rgb {
    return palette(list)[Math.min(list.length - 1, Math.floor(v * list.length))].map(Math.round) as Rgb;
  }

  /** El poste que sigue por la misma vereda, del lado de `sign` del brazo; null si ahí termina la línea. */
  private next(p: Post, sign: number): Post | null {
    const { cfg } = this;
    const [tx, tz] = [-Math.sin(p.arm) * sign, Math.cos(p.arm) * sign];
    let best: Post | null = null;
    let score = Infinity;
    for (const q of this.line.around(p.x, p.z, cfg.maxSpan)) {
      const [dx, dz] = [q.x - p.x, q.z - p.z];
      const along = dx * tx + dz * tz;
      if (q === p || along < 6 || along > cfg.maxSpan) continue;
      const across = Math.abs(dx * tz - dz * tx);
      if (across > along * cfg.maxTurn) continue;
      // Del mismo lado de la calle: el brazo mira más o menos igual.
      if (Math.cos(q.arm - p.arm) < 0.8) continue;
      const s = along + across * 3;
      if (s < score) [best, score] = [q, s];
    }
    return best;
  }

  /** Al terminar una línea en la esquina: el poste de otra calle al que cruza, o null. */
  private turn(p: Post, sign: number): Post | null {
    const [tx, tz] = [-Math.sin(p.arm) * sign, Math.cos(p.arm) * sign];
    let best: Post | null = null;
    let reach = this.cfg.corner;
    for (const q of this.line.around(p.x, p.z, reach)) {
      const [dx, dz] = [q.x - p.x, q.z - p.z];
      const d = Math.hypot(dx, dz);
      if (q === p || d < 8 || d > reach || dx * tx + dz * tz < d * 0.35) continue;
      [best, reach] = [q, d];
    }
    return best;
  }

  /** Dónde empieza la línea de un poste: lo que se decide por calle sale de ahí. */
  private root(p: Post): Post {
    const known = this.roots.get(p);
    if (known) return known;
    const path = [p];
    for (let q = this.next(p, -1); q && path.length < 14 && !path.includes(q); q = this.next(q, -1)) {
      const end = this.roots.get(q);
      path.push(end ?? q);
      if (end) break;
    }
    const root = path[path.length - 1];
    for (const q of path) this.roots.set(q, root);
    return root;
  }

  /** ¿El tramo pasa por dentro de un edificio, a la altura de los cables? Rozar una fachada no cuenta. */
  private blocked(a: Post, b: Post): boolean {
    const { buildings } = this.world;
    const { low, graze } = this.cfg;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const [nx, nz] = [(-(b.z - a.z) / length) * graze, ((b.x - a.x) / length) * graze];
    const n = Math.ceil(length / 2);
    for (let k = 1; k < n; k++) {
      const [x, z] = [lerp(a.x, b.x, k / n), lerp(a.z, b.z, k / n)];
      const under = lerp(a.y + a.h * low, b.y + b.h * low, k / n) - 1;
      const wall = (px: number, pz: number): boolean => (buildings.at(px, pz)?.y1 ?? -Infinity) > under;
      if (wall(x, z) && wall(x + nx, z + nz) && wall(x - nx, z - nz)) return true;
    }
    return false;
  }

  /** Dónde llega una acometida que sale hacia (dx, dz): el punto de la primera fachada, hacia dónde mira y su alto; o null. */
  private facade(x: number, z: number, dx: number, dz: number, reach: number): Wall | null {
    for (let d = 1.2; d <= reach; d += 0.3) {
      const b = this.world.buildings.at(x + dx * d, z + dz * d);
      // Los tramos de reja y de muro también están en el índice: la acometida va a la casa de atrás.
      if (!b || (b.maxX - b.minX) * (b.maxZ - b.minZ) < this.cfg.drops.minArea || (b.rings[0] && ringArea(b.rings[0]) < this.cfg.drops.minArea)) continue;
      if (b.y1 - b.y0 <= 2.4) return null;
      const [px, pz] = [x + dx * (d - 0.15), z + dz * (d - 0.15)];
      let best: Wall | null = null;
      let nearest = 1;
      for (const ring of b.rings) {
        for (let k = 0, m = ring.length - 2; k < ring.length; m = k, k += 2) {
          const [ex, ez] = [ring[k] - ring[m], ring[k + 1] - ring[m + 1]];
          const length = Math.hypot(ex, ez);
          if (length < 0.8) continue;
          // Ni en el filo de la esquina.
          const t = Math.min(length - 0.3, Math.max(0.3, ((px - ring[m]) * ex + (pz - ring[m + 1]) * ez) / length));
          const [wx, wz] = [ring[m] + (ex / length) * t, ring[m + 1] + (ez / length) * t];
          const gap = Math.hypot(wx - px, wz - pz);
          if (gap >= nearest) continue;
          const out = dx * ez - dz * ex > 0 ? -1 : 1;
          const [nx, nz] = [(ez / length) * out, (-ex / length) * out];
          nearest = gap;
          // De refilo no llega ningún cable.
          best = -(nx * dx + nz * dz) > 0.3 ? { x: wx, z: wz, nx, nz, top: roofTop(b, wx, wz) } : null;
        }
      }
      return best;
    }
    return null;
  }

  /** La llegada a un muro: el soporte con su aislador, y a veces la caja debajo. Devuelve dónde se amarra el cable. */
  private bracket(m: CellBuilder, w: Wall, y: number, q: number, color: Rgb): Point {
    const { arm, box } = this.cfg.drops;
    const off = (d: number, up: number): Point => [w.x + w.nx * d, y + up, w.z + w.nz * d];
    m.bar(off(-0.05, 0), off(arm, 0), 0.02, 4, [96, 97, 96], false);
    m.bar(off(arm, -0.03), off(arm, 0.1), 0.04, 6, [70, 48, 40]);
    if (q < box.share) {
      m.bar(off(-0.05, -box.below), off(box.depth, -box.below), box.size * Math.SQRT1_2, 4, this.color(this.cfg.gear.colors, q / box.share));
      m.strand(6, (t) => off(lerp(arm, box.depth * 0.5, t), lerp(0, box.size / 2 - box.below, t) - 0.25 * t * (1 - t)), 0.016, color);
    }
    return off(arm, 0.05);
  }

  /** Herrajes, rollos y acometidas de un poste. */
  private dress(m: CellBuilder, p: Post, about: District, power: boolean): void {
    const { cfg } = this;
    const r = random(p);
    const at = local(p);
    const { x, y, z, h, arm } = p;
    const low = h * cfg.low;
    const metal = this.color(cfg.gear.colors, r(SALT.box));
    if (power) {
      // Cruceta con sus aisladores.
      const top = h * cfg.top;
      const wing = cfg.gear.crossarm / 2;
      m.bar(at(0, top, -wing), at(0, top, wing), 0.05, 4, metal);
      for (const w of phases(cfg)) m.bar(at(0, top + 0.04, w), at(0, top + 0.24, w), 0.045, 6, [70, 48, 40]);
      if (r(SALT.drum) < about.drum) {
        // Transformador con sus tapas y su soporte.
        m.bar(at(0.42, top - 1.5, 0), at(0.42, top - 0.62, 0), 0.27, 10, [118, 124, 126]);
        m.bar(at(0.42, top - 0.62, 0.1), at(0.42, top - 0.42, 0.1), 0.05, 6, [70, 48, 40]);
        m.bar(at(0, top - 1.1, 0), at(0.42, top - 1.1, 0), 0.05, 4, metal);
      }
    }
    // Rollos de cable que sobran, amarrados al poste.
    for (let c = 0; c < 2; c++) {
      if (r(SALT.coil + c * 7) >= about.coil) continue;
      const [cy, cr] = [low - 0.3 - c * 0.55 - r(SALT.hang) * 0.3, lerp(0.2, 0.3, r(SALT.hang + 1 + c))];
      const side = c ? -0.17 : 0.17;
      for (let loop = 0; loop < cfg.gear.loops; loop++) {
        const [q1, q2] = [r(SALT.hang + 40 + loop * 2 + c * 20), r(SALT.hang + 41 + loop * 2 + c * 20)];
        const size = cr * lerp(0.86, 1.12, q1);
        const tilt = lerp(0.2, 0.45, q2);
        m.strand(18, (t) => {
          const a = t * Math.PI * 2;
          return at(side + Math.cos(a) * size * tilt, cy - (size - cr) + Math.sin(a) * size, 0.12 + (q2 - 0.5) * 0.08 + Math.cos(a) * size);
        }, lerp(0.014, 0.03, q1), this.color(cfg.colors.cable, q2));
      }
    }
    if (r(SALT.box) < about.box) m.bar(at(0.05, low - 1.4, 0.2), at(0.05, low - 0.95, 0.2), 0.17, 4, [150, 152, 150]);
    // Puntas sueltas que cuelgan del poste.
    for (let c = 0; c < Math.round(about.coil * cfg.loose); c++) {
      const [q1, q2] = [r(SALT.hang + 10 + c), r(SALT.hang + 20 + c)];
      m.cable(at((q1 - 0.5) * 0.3, low + q2 * 0.4, 0.15), at((q2 - 0.5) * 1.3, low - 0.3 - q1 * 1.1, 0.2 + q2 * 0.3), 0.18, cfg.width.loose[0], this.color(cfg.colors.cable, q1));
    }
    // Acometidas: del poste a las casas de su vereda, y alguna que cruza la calle.
    const D = cfg.drops;
    const drops = Math.round(lerp(about.drops[0], about.drops[1], r(SALT.drops)));
    for (let c = 0; c < drops; c++) {
      const [q1, q2, q3] = [r(SALT.drop + c * 4), r(SALT.drop + 1 + c * 4), r(SALT.drop + 2 + c * 4)];
      const across = r(SALT.drop + 3 + c * 4) < D.across;
      // Repartidas en abanico, para que no lleguen todas a la misma casa.
      const angle = arm + (across ? 0 : Math.PI) + (((c + q1) / drops) * 2 - 1) * (across ? D.fan * 0.6 : D.fan);
      const hit = this.facade(x, z, Math.cos(angle), Math.sin(angle), across ? D.reachAcross : D.reach);
      if (!hit) continue;
      const color = this.color(cfg.colors.cable, q1);
      const out = across ? 0.15 : -0.15;
      const from = at(0, h * lerp(cfg.low, cfg.middle, q2), out);
      const wall = hit.top - y;
      let to: Point;
      if (wall < D.mast.below) {
        // Casa baja: el cable llega a un tubo pegado al muro que sube del medidor y pasa el techo.
        const up = (d: number, h: number): Point => [hit.x + hit.nx * d, h, hit.z + hit.nz * d];
        to = up(0.05, hit.top + lerp(D.mast.rise[0], D.mast.rise[1], q3));
        m.bar(up(0.05, y + 1.7), to, D.mast.radius, 5, this.color(cfg.gear.colors, q1));
        m.bar(up(-0.05, y + 1.6), up(D.box.depth, y + 1.6), D.box.size * Math.SQRT1_2, 4, [150, 152, 150]);
      } else {
        // Bajo el alero; en un edificio alto, en la franja lisa entre los letreros y el primer piso.
        to = this.bracket(m, hit, wall < D.eaves ? hit.top - lerp(D.under[0], D.under[1], q3) : y + lerp(D.height[0], D.height[1], q3), q2, color);
      }
      const sag = Math.hypot(hit.x - x, hit.z - z) * D.sag * lerp(0.6, 1.6, q1);
      m.cable(from, to, sag, lerp(cfg.width.loose[0], cfg.width.drop, q2), color);
    }
  }

  /** Los cables de un tramo entre dos postes seguidos. */
  private span(m: CellBuilder, a: Post, b: Post, about: District, power: boolean, share = 1): void {
    const { cfg } = this;
    const r = random(a);
    const [from, to] = [local(a), local(b)];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (power) {
      const lift = 0.24;
      for (const w of phases(cfg)) m.cable(from(0, a.h * cfg.top + lift, w), to(0, b.h * cfg.top + lift, w), length * cfg.sag.power, cfg.width.power, this.color(cfg.colors.power, 0));
      // Red de baja tensión: cables juntos, un poco más abajo.
      for (let c = 0; c < (about.secondary ?? cfg.secondary); c++) {
        m.cable(from(0, a.h * cfg.middle - c * 0.16, 0.14), to(0, b.h * cfg.middle - c * 0.16, 0.14), length * cfg.sag.power * (1.1 + c * 0.12), cfg.width.secondary, this.color(cfg.colors.cable, r(SALT.cable + c)));
      }
    }
    const bundle = (salt: number, count: number, width: number[], sag: number[], spread: number, splice: number): void => {
      for (let c = 0; c < count; c++) {
        const [q1, q2, q3, q4] = [r(salt + c * 4), r(salt + 1 + c * 4), r(salt + 2 + c * 4), r(salt + 3 + c * 4)];
        const start = from((q4 - 0.5) * 0.2, a.h * cfg.low + (q1 - 0.5) * spread, 0.14 + q2 * 0.1);
        const end = to((q4 - 0.5) * 0.2, b.h * cfg.low + (q2 - 0.5) * spread, 0.14 + q3 * 0.1);
        const drop = length * lerp(sag[0], sag[1], q3 * q3);
        const color = this.color(cfg.colors.cable, q2);
        const thick = lerp(width[0], width[1], q1 * q1);
        m.cable(start, end, drop, thick, color);
        if (q4 >= splice) continue;
        // Manga de empalme colgada del cable, cerca de un poste.
        const [t0, half] = [lerp(0.05, 0.13, q2), 0.22 / length];
        const point = (t: number): Point => [lerp(start[0], end[0], t), lerp(start[1], end[1], t) - 4 * drop * t * (1 - t) - 0.07, lerp(start[2], end[2], t)];
        m.bar(point(t0 - half), point(t0 + half), 0.055, 7, [26, 27, 29]);
      }
    };
    // Telefonía e internet: unos pocos mazos gruesos y muchos cables que cuelgan cada uno a su manera.
    const count = (range: number[], salt: number): number => Math.max(1, Math.round(lerp(range[0], range[1], r(salt)) * share));
    bundle(SALT.cable + 100, about.trunk[1] ? Math.round(lerp(about.trunk[0], about.trunk[1], r(SALT.trunk)) * share) : 0, cfg.width.trunk, cfg.sag.trunk, cfg.spread * 0.4, cfg.splice);
    bundle(SALT.cable + 10, count(about.bundle, SALT.bundle), cfg.width.loose, cfg.sag.loose, cfg.spread, cfg.splice * 0.25);
  }

  /** Lo que sale de un poste: el tramo hasta el que sigue, los cruces de esquina y lo que cuelga de él. */
  private serve(m: CellBuilder, p: Post): void {
    const about = this.line.about(p.x, p.z);
    if (random(this.root(p))(SALT.served) >= about.share) return;
    const [follow, before] = [this.next(p, 1), this.next(p, -1)];
    let used = !!before;
    if (follow && !this.blocked(p, follow)) {
      used = true;
      this.span(m, p, follow, about, p.power && follow.power);
    }
    for (const [sign, taken] of [[1, follow], [-1, before]] as const) {
      if (taken || random(p)(SALT.corner + sign) >= about.corner) continue;
      const q = this.turn(p, sign);
      if (!q || this.blocked(p, q)) continue;
      used = true;
      this.span(m, p, q, about, false, 0.6);
    }
    if (used || !p.lamp) this.dress(m, p, about, p.power);
  }

  /** Arma una celda de a pocos postes por turno. */
  private async build(i: number, j: number, entry: Cell, now = false): Promise<void> {
    const { cfg, world } = this;
    const turn = (job: () => void): Promise<void> | void => (now ? job() : world.uploads.run(job));
    const reach = Math.ceil((cfg.maxSpan + 16) / cfg.cell);
    for (let dj = -reach; dj <= reach; dj++) {
      await turn(() => {
        for (let di = -reach; di <= reach; di++) this.line.prepare(i + di, j + dj);
      });
    }
    const list = this.line.of(i, j);
    if (!list.length || entry.gone) return;
    const m = new CellBuilder([(i + 0.5) * cfg.cell, list[0].y, (j + 0.5) * cfg.cell], cfg);
    for (let k = 0; k < list.length && !entry.gone; k += cfg.perTurn) {
      await turn(() => {
        for (const p of list.slice(k, k + cfg.perTurn)) this.serve(m, p);
      });
    }
    await turn(() => {
      if (entry.gone) return;
      entry.meshes = m.build(this.wires, this.metal);
      if (entry.meshes.length) this.group.add(...entry.meshes);
      this.stand();
    });
  }

  /** Los postes agregados de todas las celdas cargadas, en una sola malla. */
  private stand(): void {
    const matrix = new THREE.Matrix4();
    const { reference, max } = this.cfg.post;
    let n = 0;
    for (const [key, { meshes }] of this.loaded) {
      if (!meshes.length) continue;
      const [i, j] = key.split(',').map(Number);
      for (const p of this.line.of(i, j)) if (!p.lamp && n < max) this.posts.setMatrixAt(n++, matrix.makeScale(1, p.h / reference, 1).setPosition(p.x, p.y, p.z));
    }
    this.posts.count = n;
    this.posts.visible = n > 0;
    this.posts.instanceMatrix.needsUpdate = true;
  }

  /** ¿Están las calles y los edificios de la celda y de lo que alcanza un tramo a su alrededor? */
  ready(i: number, j: number): boolean {
    const { cell, maxSpan } = this.cfg;
    const [x, z] = [(i + 0.5) * cell, (j + 0.5) * cell];
    for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) if (!this.world.ready(x + dx * (cell / 2 + maxSpan), z + dz * (cell / 2 + maxSpan))) return false;
    return true;
  }

  /** Al llegar de un viaje: arma ya la celda de destino, si se puede. */
  async arrive(x: number, z: number): Promise<void> {
    const [i, j] = [Math.floor(x / this.cfg.cell), Math.floor(z / this.cfg.cell)];
    const key = `${i},${j}`;
    if (this.loaded.has(key) || !this.ready(i, j)) return;
    const entry: Cell = { meshes: [], gone: false };
    this.loaded.set(key, entry);
    await this.build(i, j, entry, true);
  }

  /** Cada cuadro: pone las celdas cercanas (la más próxima primero, una por turno) y suelta las lejanas. */
  update(x: number, z: number): void {
    const { cell, radius } = this.cfg;
    const reach = Math.ceil(radius / cell);
    const [ci, cj] = [Math.floor(x / cell), Math.floor(z / cell)];
    const distance = (i: number, j: number): number =>
      Math.hypot(Math.max(0, Math.abs((i + 0.5) * cell - x) - cell / 2), Math.max(0, Math.abs((j + 0.5) * cell - z) - cell / 2));
    let dropped = false;
    for (const [key, entry] of this.loaded) {
      const [i, j] = key.split(',').map(Number);
      if (distance(i, j) <= radius + cell / 2) continue;
      entry.gone = dropped = true;
      for (const mesh of entry.meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      this.loaded.delete(key);
    }
    if (dropped) this.stand();
    let best: string | null = null;
    let nearest = radius;
    for (let j = cj - reach; j <= cj + reach; j++) {
      for (let i = ci - reach; i <= ci + reach; i++) {
        const key = `${i},${j}`;
        const d = distance(i, j);
        if (d > nearest || this.loaded.has(key) || !this.ready(i, j)) continue;
        [best, nearest] = [key, d];
      }
    }
    if (!best || this.working >= 2) return;
    const entry: Cell = { meshes: [], gone: false };
    this.loaded.set(best, entry);
    const [i, j] = best.split(',').map(Number);
    this.working++;
    void this.build(i, j, entry).finally(() => this.working--);
  }
}

/** Área de un anillo x, z, x, z… (m²). */
function ringArea(ring: ArrayLike<number>): number {
  let sum = 0;
  for (let k = 0, m = ring.length - 2; k < ring.length; m = k, k += 2) sum += ring[m] * ring[k + 1] - ring[k] * ring[m + 1];
  return Math.abs(sum) / 2;
}

/** Azar propio de un poste: siempre el mismo en el mismo lugar. */
function random(p: Post): (salt: number) => number {
  const seed = (Math.round(p.x * 2) * 73856093) ^ (Math.round(p.z * 2) * 19349663);
  return (salt) => rand(seed, salt);
}

/** Puntos en el marco de un poste: a lo largo de la calle, hacia arriba y hacia la calle. */
function local(p: Post): (along: number, up: number, out: number) => Point {
  const [ax, az] = [Math.cos(p.arm), Math.sin(p.arm)];
  return (along, up, out) => [p.x + ax * out - az * along, p.y + up, p.z + az * out + ax * along];
}

/** Dónde van las tres fases en la cruceta. */
function phases(cfg: WiresConfig): number[] {
  const wing = cfg.gear.crossarm / 2;
  return [-wing + 0.08, -wing * 0.25, wing - 0.08];
}
