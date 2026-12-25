import * as THREE from 'three/webgpu';
import { Growable } from '../core/growable';
import type { GameConfig } from '../core/types';
import { InstancedMesh, withOnePiece } from '../render/three/instancing';
import { lighting } from '../render/lightingUniforms';
import { nightLight } from '../render/nightLight';
import { sendOnce } from '../render/three/sendOnce';
import { nightShading } from '../render/shading/night';
import { type Node, tsl } from '../render/tsl';
import type { Uploads } from '../render/uploads';
import { type BuildingIndex, roofTop } from './buildings';
import type { CityShadow } from '../render/cityShadow';
import { type Rgb, lerp, palette, rand } from './rings';
import type { LampData } from './streetLamps';
import type { WireShares as District } from '../formats/districts';
import { type Post, type PostsWorld, UtilityPosts } from './utilityPosts';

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
  /** Donde no cruza ningún cable (los suelos propios: un malecón, el pie de un cerro). */
  bare: (x: number, z: number) => boolean;
  /** Altura del tablero de un puente sobre este punto (-Infinity si no hay). */
  deck: (x: number, z: number) => number;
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

/** Las listas donde se arma una celda: se prestan y se devuelven. */
interface Scratch {
  linePosition: Growable<Float32Array>;
  lineDirection: Growable<Float32Array>;
  lineSize: Growable<Float32Array>;
  lineColor: Growable<Uint8Array>;
  lineIndex: Growable<Uint32Array>;
  gearPosition: Growable<Float32Array>;
  gearNormal: Growable<Float32Array>;
  gearColor: Growable<Uint8Array>;
  gearIndex: Growable<Uint32Array>;
}

const spare: Scratch[] = [];

function borrow(): Scratch {
  const s = spare.pop();
  if (s) return s;
  const floats = (n: number): Growable<Float32Array> => new Growable(new Float32Array(n));
  return {
    linePosition: floats(3 << 14),
    lineDirection: floats(3 << 14),
    lineSize: floats(2 << 14),
    lineColor: new Growable(new Uint8Array(4 << 14)),
    lineIndex: new Growable(new Uint32Array(6 << 14)),
    gearPosition: floats(3 << 13),
    gearNormal: floats(3 << 13),
    gearColor: new Growable(new Uint8Array(4 << 13)),
    gearIndex: new Growable(new Uint32Array(6 << 13)),
  };
}

function giveBack(s: Scratch): void {
  for (const list of Object.values(s) as Growable<Float32Array>[]) list.length = 0;
  spare.push(s);
}

const _here = new Float64Array(6);

/** Caras de un prisma: el coseno y el seno de cada arista. */
const turns = new Map<number, Float64Array>();

function turnsOf(sides: number): Float64Array {
  let list = turns.get(sides);
  if (!list) {
    list = new Float64Array(sides * 2);
    for (let k = 0; k < sides; k++) {
      const angle = ((k + 0.5) / sides) * Math.PI * 2;
      list[k * 2] = Math.cos(angle);
      list[k * 2 + 1] = Math.sin(angle);
    }
    turns.set(sides, list);
  }
  return list;
}

/** Lo que se dibuja de una celda: los cables (cintas que miran a la cámara) y los herrajes de los postes. */
export class CellBuilder {
  private readonly s = borrow();

  constructor(
    private readonly origin: Point,
    private readonly cfg: WiresConfig,
  ) {}

  /** Dos vértices de una cinta: `_here` es el punto y hacia dónde va ahí (como argumentos, cada número suelto sería basura). */
  private pair(width: number, color: Rgb): void {
    const { origin, s } = this;
    const [px, py, pz] = [_here[0], _here[1], _here[2]];
    const [dx, dy, dz] = [_here[3], _here[4], _here[5]];
    const size = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const position = s.linePosition.reserve(6);
    const direction = s.lineDirection.reserve(6);
    const sizes = s.lineSize.reserve(4);
    const colors = s.lineColor.reserve(8);
    for (let side = -1; side <= 1; side += 2) {
      let o = s.linePosition.length;
      position[o] = px - origin[0];
      position[o + 1] = py - origin[1];
      position[o + 2] = pz - origin[2];
      s.linePosition.length = o + 3;
      o = s.lineDirection.length;
      direction[o] = dx / size;
      direction[o + 1] = dy / size;
      direction[o + 2] = dz / size;
      s.lineDirection.length = o + 3;
      o = s.lineSize.length;
      sizes[o] = side;
      sizes[o + 1] = width;
      s.lineSize.length = o + 2;
      o = s.lineColor.length;
      colors[o] = color[0];
      colors[o + 1] = color[1];
      colors[o + 2] = color[2];
      colors[o + 3] = 255;
      s.lineColor.length = o + 4;
    }
  }

  /** Une los `n` pedazos de la cinta que empieza en el vértice `first`. */
  private ribbon(first: number, n: number): void {
    const list = this.s.lineIndex;
    const index = list.reserve(n * 6);
    let o = list.length;
    for (let k = 0; k < n; k++) {
      const v = first + k * 2;
      index[o++] = v;
      index[o++] = v + 1;
      index[o++] = v + 2;
      index[o++] = v + 2;
      index[o++] = v + 1;
      index[o++] = v + 3;
    }
    list.length = o;
  }

  /** Un cable de a a b que cuelga `sag` metros al medio. */
  cable(a: Point, b: Point, sag: number, width: number, color: Rgb): void {
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const n = Math.max(5, Math.ceil(Math.hypot(dx, dz) / this.cfg.segment));
    const first = this.s.linePosition.length / 3;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      _here[0] = a[0] + dx * t;
      _here[1] = a[1] + dy * t - 4 * sag * t * (1 - t);
      _here[2] = a[2] + dz * t;
      _here[3] = dx;
      _here[4] = dy - 4 * sag * (1 - 2 * t);
      _here[5] = dz;
      this.pair(width, color);
    }
    this.ribbon(first, n);
  }

  /** Un cable por la curva `at` (t de 0 a 1), en `n` pedazos. */
  strand(n: number, at: (t: number) => Point, width: number, color: Rgb): void {
    const first = this.s.linePosition.length / 3;
    for (let k = 0; k <= n; k++) {
      const p = at(k / n);
      const q = at((k - 0.5) / n);
      const r = at((k + 0.5) / n);
      for (let c = 0; c < 3; c++) {
        _here[c] = p[c];
        _here[c + 3] = r[c] - q[c];
      }
      this.pair(width, color);
    }
    this.ribbon(first, n);
  }

  /** Prisma de `sides` caras alrededor de un eje de a a b. */
  bar(a: Point, b: Point, radius: number, sides: number, color: Rgb, caps = true): void {
    const { s, origin } = this;
    let [ax, ay, az] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    [ax, ay, az] = [ax / length, ay / length, az / length];
    // u = arriba × eje; en un eje vertical, x.
    let [ux, uz] = [az, -ax];
    const flat = Math.sqrt(ux * ux + uz * uz);
    if (flat < 1e-2) [ux, uz] = [1, 0];
    else [ux, uz] = [ux / flat, uz / flat];
    const [vx, vy, vz] = [ay * uz, az * ux - ax * uz, -ay * ux];
    const around = turnsOf(sides);
    const vertices = sides * (caps ? 6 : 4);
    const position = s.gearPosition.reserve(vertices * 3);
    const normal = s.gearNormal.reserve(vertices * 3);
    const colors = s.gearColor.reserve(vertices * 4);
    const index = s.gearIndex.reserve(sides * 6 + (caps ? (sides - 2) * 6 : 0));
    let v = s.gearPosition.length / 3;
    let o = s.gearIndex.length;
    // El vértice `k` de la punta `p`; su normal es la de su arista, o la de la tapa (`end` ±1).
    const push = (p: Point, k: number, end: number): number => {
      const [c, d] = [around[k * 2], around[k * 2 + 1]];
      const [rx, ry, rz] = [ux * c + vx * d, vy * d, uz * c + vz * d];
      position[v * 3] = p[0] + rx * radius - origin[0];
      position[v * 3 + 1] = p[1] + ry * radius - origin[1];
      position[v * 3 + 2] = p[2] + rz * radius - origin[2];
      normal[v * 3] = end ? ax * end : rx;
      normal[v * 3 + 1] = end ? ay * end : ry;
      normal[v * 3 + 2] = end ? az * end : rz;
      colors[v * 4] = color[0];
      colors[v * 4 + 1] = color[1];
      colors[v * 4 + 2] = color[2];
      colors[v * 4 + 3] = 255;
      return v++;
    };
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides;
      const first = push(a, k, 0);
      push(a, next, 0);
      push(b, next, 0);
      push(b, k, 0);
      for (const corner of QUAD) index[o++] = first + corner;
    }
    for (const end of caps ? ENDS : []) {
      const first = v;
      for (let k = 0; k < sides; k++) push(end > 0 ? b : a, k, end);
      for (let k = 1; k + 1 < sides; k++) {
        index[o++] = first;
        index[o++] = first + (end > 0 ? k : k + 1);
        index[o++] = first + (end > 0 ? k + 1 : k);
      }
    }
    s.gearPosition.length = s.gearNormal.length = v * 3;
    s.gearColor.length = v * 4;
    s.gearIndex.length = o;
  }

  /** Lo que se arma en la celda no se usa: devuelve sus listas. */
  drop(): void {
    giveBack(this.s);
  }

  /** Las mallas, de a una lista por paso: copiarlas todas juntas se nota. */
  *build(wires: THREE.Material, metal: THREE.Material): Generator<void, THREE.Mesh[]> {
    const { s, origin } = this;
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
    if (s.lineIndex.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(s.linePosition.cut(), 3));
      yield;
      g.setAttribute('aDirection', new THREE.BufferAttribute(s.lineDirection.cut(), 3));
      yield;
      g.setAttribute('aSize', new THREE.BufferAttribute(s.lineSize.cut(), 2));
      // De a cuatro: con tres, three.js los separa de a uno al subirlos (decenas de milisegundos).
      g.setAttribute('aColor', new THREE.BufferAttribute(s.lineColor.cut(), 4, true));
      yield;
      g.setIndex(new THREE.BufferAttribute(s.lineIndex.cut(), 1));
      yield;
      sendOnce(g);
      add(g, wires, 'wires').renderOrder = 1;
      yield;
    }
    if (s.gearIndex.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(s.gearPosition.cut(), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(s.gearNormal.cut(), 3));
      yield;
      g.setAttribute('color', new THREE.BufferAttribute(s.gearColor.cut(), 4, true));
      g.setIndex(new THREE.BufferAttribute(s.gearIndex.cut(), 1));
      yield;
      sendOnce(g);
      const mesh = add(g, metal, 'pole-gear');
      mesh.castShadow = false;
      mesh.receiveShadow = true;
    }
    this.drop();
    return out;
  }
}

/** Los dos triángulos de una cara, y las dos tapas de un prisma. */
const QUAD = [0, 1, 2, 0, 2, 3];
const ENDS = [-1, 1];

/**
 * Cable que nunca baja de un píxel de ancho: si su grosor real es menor, se dibuja de un píxel y más
 * transparente. Así una línea lejana se apaga en vez de titilar. De noche es casi negro contra el cielo y
 * solo lo aclara el farol que tiene cerca.
 */
export function wireMaterial(): THREE.Material {
  if (wire) return wire;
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
  return (wire = material);
}
let wire: THREE.Material | null = null;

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
 * con fotos de la calle (config/overhead-wires.json).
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

  /** Corre `prepare` (compilar sus shaders) con un cable, un herraje y un poste de muestra: en el centro no hay ninguno. */
  async warm(prepare: (group: THREE.Group) => Promise<void>): Promise<void> {
    const sample = new CellBuilder([0, 0, 0], this.cfg);
    sample.cable([0, 0, 0], [1, 0, 0], 0, 0, [0, 0, 0]);
    sample.bar([0, 0, 0], [1, 0, 0], 0, 3, [0, 0, 0]);
    const job = sample.build(this.wires, this.metal);
    let step = job.next();
    while (!step.done) step = job.next();
    // Quedan escondidas: al soltarlas, three.js olvida sus programas.
    for (const mesh of step.value) mesh.visible = false;
    this.group.add(...step.value);
    await withOnePiece(this.group, prepare);
    this.stand();
  }

  private color(list: string[], v: number): Rgb {
    return palette(list)[Math.min(list.length - 1, Math.floor(v * list.length))];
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

  /** ¿El tramo pasa por dentro de un edificio, o a ras de un puente, a la altura de los cables? Rozar una fachada no cuenta. */
  private blocked(a: Post, b: Post): boolean {
    const { buildings } = this.world;
    const { low, top, graze, overDeck } = this.cfg;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const [nx, nz] = [(-(b.z - a.z) / length) * graze, ((b.x - a.x) / length) * graze];
    const n = Math.ceil(length / 2);
    for (let k = 1; k < n; k++) {
      const [x, z] = [lerp(a.x, b.x, k / n), lerp(a.z, b.z, k / n)];
      if (this.world.bare(x, z)) return true;
      const under = lerp(a.y + a.h * low, b.y + b.h * low, k / n) - 1;
      const deck = this.world.deck(x, z);
      if (under < deck + overDeck[1] && lerp(a.y + a.h * top, b.y + b.h * top, k / n) > deck - overDeck[0]) return true;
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
  private *serve(m: CellBuilder, p: Post): Generator<void> {
    const about = this.line.about(p.x, p.z);
    if (random(this.root(p))(SALT.served) >= about.share) return;
    const [follow, before] = [this.next(p, 1), this.next(p, -1)];
    let used = !!before;
    if (follow && !this.blocked(p, follow)) {
      used = true;
      this.span(m, p, follow, about, p.power && follow.power);
    }
    yield;
    for (const [sign, taken] of [[1, follow], [-1, before]] as const) {
      if (taken || random(p)(SALT.corner + sign) >= about.corner) continue;
      const q = this.turn(p, sign);
      if (!q || this.blocked(p, q)) continue;
      used = true;
      this.span(m, p, q, about, false, 0.6);
      yield;
    }
    if (used || !p.lamp) this.dress(m, p, about, p.power);
  }

  /** Arma una celda de a un poste por paso, y la muestra cuando ya subió. */
  private *assemble(i: number, j: number, entry: Cell): Generator<void, THREE.Mesh[]> {
    const { cfg } = this;
    const reach = Math.ceil((cfg.maxSpan + 16) / cfg.cell);
    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        yield* this.line.prepare(i + di, j + dj);
        yield;
      }
    }
    const list = this.line.of(i, j);
    if (!list.length || entry.gone) return [];
    const m = new CellBuilder([(i + 0.5) * cfg.cell, list[0].y, (j + 0.5) * cfg.cell], cfg);
    for (const p of list) {
      if (entry.gone) {
        m.drop();
        return [];
      }
      yield* this.serve(m, p);
      yield;
    }
    return yield* m.build(this.wires, this.metal);
  }

  private async build(i: number, j: number, entry: Cell, now = false): Promise<void> {
    const { uploads } = this.world;
    const job = this.assemble(i, j, entry);
    let meshes: THREE.Mesh[];
    if (now) {
      let step = job.next();
      while (!step.done) step = job.next();
      meshes = step.value;
    } else {
      meshes = await uploads.steps(job);
      await Promise.all(meshes.map((mesh) => uploads.tree(mesh)));
    }
    if (entry.gone) {
      for (const mesh of meshes) mesh.geometry.dispose();
      return;
    }
    if (!meshes.length) return;
    entry.meshes = meshes;
    this.group.add(...meshes);
    this.stand();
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
  update(x: number, z: number, altitude: number): void {
    const { cell } = this.cfg;
    // `radius` es la distancia de verdad: desde lo alto entran menos, y muy arriba ninguna.
    const radius = Math.sqrt(Math.max(this.cfg.radius ** 2 - Math.max(altitude, 0) ** 2, 0));
    const reach = Math.ceil(radius / cell);
    const [ci, cj] = [Math.floor(x / cell), Math.floor(z / cell)];
    const distance = (i: number, j: number): number =>
      Math.hypot(Math.max(0, Math.abs((i + 0.5) * cell - x) - cell / 2), Math.max(0, Math.abs((j + 0.5) * cell - z) - cell / 2));
    let dropped = false;
    for (const [key, entry] of this.loaded) {
      const [i, j] = key.split(',').map(Number);
      if (radius > 0 && distance(i, j) <= radius + cell / 2) continue;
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
    if (!best || radius === 0 || this.working >= 2) return;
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
