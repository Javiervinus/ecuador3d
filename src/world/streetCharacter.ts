import * as THREE from 'three/webgpu';
import config from '../../config/character.json';
import type { CityShadow } from '../render/cityShadow';
import { InstancedMesh, withOnePiece } from '../render/instancing';
import { nightLight } from '../render/nightLight';
import { PlateAtlas, type PlateRect } from '../render/plateAtlas';
import { type Node, tsl } from '../render/tsl';
import type { Uploads } from '../render/uploads';
import type { BuildingIndex } from './buildings';
import { MODELS, type ModelName, characterModels, plateGeometry } from './characterModels';
import type { Solids } from '../vehicles/solids';
import type { CurbNeeds, CurbSide, CurbSpot } from './curbSide';
import type { StandingPlace } from './pedestrians';
import type { FindDistrict } from './relief/districts';
import { lerp, rand } from './rings';
import type { TrafficNetwork } from './traffic';
import { type Post, type UtilityPosts, edgeFrom, pointOn } from './utilityPosts';

export interface CharacterWorld {
  curb: CurbSide;
  buildings: BuildingIndex;
  district: FindDistrict;
  streets: () => TrafficNetwork | null;
  /** Los postes de la calle: ahí se cuelgan señales y carteles. */
  posts: UtilityPosts | null;
  ground: (x: number, z: number) => number;
  /** ¿Hay un árbol a menos de `reach` m, o algo puesto en la vereda en ese punto? */
  busy: (x: number, z: number, reach: number) => boolean;
  /** ¿Ya están las calles y los edificios de esa celda y de su borde? */
  ready: (i: number, j: number) => boolean;
  shadow: CityShadow;
  uploads: Uploads;
}

/** Un puesto y dónde se para quien atiende (rad: hacia dónde mira, atan2(z, x)). */
export interface VendorPlace {
  kind: string;
  x: number;
  z: number;
  person: { x: number; z: number; face: number };
}

interface Item {
  model: ModelName;
  x: number;
  y: number;
  z: number;
  turn: number;
  /** Alto (1 = el del modelo). */
  tall: number;
  tint: THREE.Color;
}

interface Plate {
  x: number;
  y: number;
  z: number;
  turn: number;
  w: number;
  h: number;
  rect: PlateRect;
}

interface Cell {
  items: Item[];
  plates: Plate[];
  vendors: VendorPlace[];
  /** Dónde se espera el bus, de pie o en la banca. */
  waiting: StandingPlace[];
  /** Lo que ocupa lugar: x, z y radio. */
  solids: number[];
  done: boolean;
}

/** Un lugar de un tramo, visto en un sentido de la marcha. */
interface Side {
  spot: CurbSpot;
  /** Hacia dónde avanzan los carros de ese lado. */
  dx: number;
  dz: number;
}

/** Alto (m) de lo que ocupa lugar. */
const SOLID_HEIGHT = 2;
/** Hasta cuánto fuera de su celda puede quedar algo puesto en ella, con su radio (m). */
const SOLID_REACH = 3;

type District = keyof typeof config.vendors.districts;
const WHITE = new THREE.Color('#ffffff');

/** Azar de cada decisión. */
const SALT = { stop: 11, shelter: 13, roof: 14, vendor: 20, kind: 21, cloth: 22, at: 23, way: 40, pare: 44, parking: 46, poster: 60 } as const;

/**
 * Lo que da carácter a una vereda de Guayaquil: paraderos, puestos con sombrilla, señales y carteles de
 * papel. Los datos no traen paraderos, puestos ni señales: el lugar sale de la red de calles (sentido, clase
 * y cruces) y cuántos hay es una estimación por barrio hecha con fotos (config/character.json). Todo se
 * apoya en `CurbSide`: lo que no cabe en la vereda dejando paso, no se pone. Una malla instanciada por
 * modelo y otra para todas las láminas.
 */
export class StreetCharacter {
  readonly group = new THREE.Group();
  private readonly cells = new Map<string, Cell>();
  private readonly meshes: Record<ModelName, InstancedMesh>;
  private readonly tints: Record<ModelName, THREE.InstancedBufferAttribute>;
  private readonly plates: InstancedMesh;
  private readonly rects: THREE.InstancedBufferAttribute;
  private readonly atlas = new PlateAtlas(config.atlas);
  private readonly center = new THREE.Vector2(Infinity, Infinity);
  private readonly edges: number[] = [];
  private readonly seen = new Set<number>();
  private dirty = true;
  private working = false;

  constructor(private readonly world: CharacterWorld) {
    this.group.name = 'street-character';
    const material = bodyMaterial();
    const models = characterModels(config.stops.shelter.length);
    const tints: Partial<Record<ModelName, THREE.InstancedBufferAttribute>> = {};
    const meshes: Partial<Record<ModelName, InstancedMesh>> = {};
    for (const name of MODELS) {
      const max = config.capacity[name];
      const tint = (tints[name] = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3));
      models[name].setAttribute('aTint', tint);
      meshes[name] = this.mesh(new InstancedMesh(models[name], material, max), name, true);
    }
    this.tints = tints as Record<ModelName, THREE.InstancedBufferAttribute>;
    this.meshes = meshes as Record<ModelName, InstancedMesh>;
    const plate = plateGeometry();
    this.rects = new THREE.InstancedBufferAttribute(new Float32Array(config.capacity.plate * 4), 4);
    plate.setAttribute('aRect', this.rects);
    this.plates = this.mesh(new InstancedMesh(plate, plateMaterial(this.atlas.texture), config.capacity.plate), 'plate', false);
  }

  private mesh(mesh: InstancedMesh, name: string, casts: boolean): InstancedMesh {
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = casts;
    mesh.receiveShadow = true;
    mesh.name = `character-${name}`;
    if (casts) this.world.shadow.limitFar(mesh, 0);
    this.group.add(mesh);
    return mesh;
  }

  /** Corre `prepare` (compilar sus shaders) aunque todavía no haya nada puesto. */
  async warm(prepare: (group: THREE.Group) => Promise<void>): Promise<void> {
    await withOnePiece(this.group, prepare);
    this.dirty = true;
  }

  /** Los puestos cargados, para poner a alguien detrás. */
  vendors(): VendorPlace[] {
    return [...this.cells.values()].flatMap((c) => c.vendors);
  }

  /** Dónde se para o se sienta la gente: quien atiende cada puesto y quienes esperan el bus. */
  *places(): Generator<StandingPlace> {
    for (const { vendors, waiting } of this.cells.values()) {
      for (const { person } of vendors) yield { kind: 'vendor', ...person };
      yield* waiting;
    }
  }

  /** ¿Hay en el punto algo que quien camina debe rodear? */
  blocks(x: number, z: number, margin = 0.25): boolean {
    const cell = this.cells.get(`${Math.floor(x / config.cell)},${Math.floor(z / config.cell)}`);
    return !!cell && hits(cell.solids, x, z, margin);
  }

  /** Paraderos, tubos y puestos cercanos, para chocar con ellos (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    const { cell } = config;
    for (let j = Math.floor((z - reach) / cell); j <= Math.floor((z + reach) / cell); j++) {
      for (let i = Math.floor((x - reach) / cell); i <= Math.floor((x + reach) / cell); i++) {
        const solids = this.cells.get(`${i},${j}`)?.solids;
        for (let o = 0; solids && o < solids.length; o += 3) {
          if (Math.abs(solids[o] - x) > reach || Math.abs(solids[o + 1] - z) > reach) continue;
          const y = this.world.ground(solids[o], solids[o + 1]);
          out.round(solids[o], solids[o + 1], solids[o + 2], y, y + SOLID_HEIGHT);
        }
      }
    }
  }

  update(camera: THREE.Camera, altitude: number): void {
    this.group.visible = altitude < config.maxAltitude;
    if (!this.group.visible) return;
    const { x, z } = camera.position;
    this.load(x, z);
    if (!this.dirty && Math.hypot(x - this.center.x, z - this.center.y) < config.refresh) return;
    this.center.set(x, z);
    this.dirty = false;
    this.gather(x, z);
  }

  /** Prepara de a una las celdas cercanas y olvida las que quedaron lejos. */
  private load(x: number, z: number): void {
    const { cell, radius } = config;
    const away = (i: number, j: number): number => Math.hypot(Math.max(i * cell - x, 0, x - (i + 1) * cell), Math.max(j * cell - z, 0, z - (j + 1) * cell));
    for (const key of this.cells.keys()) {
      const [i, j] = key.split(',').map(Number);
      if (away(i, j) > radius + cell) this.cells.delete(key);
    }
    if (this.working || !this.world.streets()) return;
    let best: [number, number] | null = null;
    let nearest = radius + 20;
    for (let j = Math.floor((z - nearest) / cell); j <= Math.floor((z + radius + 20) / cell); j++) {
      for (let i = Math.floor((x - radius - 20) / cell); i <= Math.floor((x + radius + 20) / cell); i++) {
        const d = away(i, j);
        if (d < nearest && !this.cells.has(`${i},${j}`) && this.world.ready(i, j)) [best, nearest] = [[i, j], d];
      }
    }
    if (!best) return;
    const [i, j] = best;
    const entry: Cell = { items: [], plates: [], vendors: [], waiting: [], solids: [], done: false };
    this.cells.set(`${i},${j}`, entry);
    this.working = true;
    const { uploads, posts } = this.world;
    const fill = function* (this: StreetCharacter): Generator<void> {
      if (posts) yield* posts.prepare(i, j);
      for (const part of [this.stops, this.signs, this.stands, this.posters]) {
        part.call(this, i, j, entry);
        yield;
      }
      entry.done = this.dirty = true;
    };
    void uploads.steps(fill.call(this)).finally(() => (this.working = false));
  }

  private about(x: number, z: number): District {
    const id = this.world.district(x, z, 1).id as District;
    return id in config.vendors.districts ? id : 'default';
  }

  /** Los tramos que pasan cerca de una celda, en orden fijo. */
  private near(net: TrafficNetwork, i: number, j: number, extra = 0): number[] {
    const { cell } = config;
    net.near((i + 0.5) * cell, (j + 0.5) * cell, cell * 0.71 + extra, this.edges, this.seen);
    return this.edges.filter((e) => !net.flags[e]).sort((a, b) => a - b);
  }

  /** La vereda a la derecha de quien avanza por el tramo en el sentido `back`, a `s` m de donde arranca; null si no cabe. */
  private right(net: TrafficNetwork, e: number, back: number, s: number, needs: CurbNeeds, side = 1): Side | null {
    const p = pointOn(net, e, back ? net.length[e] - s : s);
    const [dx, dz] = back ? [-p.dx, -p.dz] : [p.dx, p.dz];
    const [nx, nz] = [-dz * side, dx * side];
    const d = edgeFrom(this.world.curb, p.x, p.z, nx, nz, 18);
    const spot = this.world.curb.stand(p.x + nx * d, p.z + nz * d, needs);
    // Del bordillo de esta calle, no del de la que cruza.
    return spot && -(Math.cos(spot.arm) * nx + Math.sin(spot.arm) * nz) > 0.85 ? { spot, dx, dz } : null;
  }

  private within(i: number, j: number, x: number, z: number): boolean {
    return Math.floor(x / config.cell) === i && Math.floor(z / config.cell) === j;
  }

  /** Las celdas ya puestas a menos de `reach` m de un punto: una esquina puede quedar justo en el borde entre dos. */
  private around(x: number, z: number, reach: number): Cell[] {
    const { cell } = config;
    const list: Cell[] = [];
    for (let j = Math.floor((z - reach) / cell); j <= Math.floor((z + reach) / cell); j++) {
      for (let i = Math.floor((x - reach) / cell); i <= Math.floor((x + reach) / cell); i++) {
        const found = this.cells.get(`${i},${j}`);
        if (found) list.push(found);
      }
    }
    return list;
  }

  /** ¿Está libre de postes, árboles y de lo ya puesto, también en las celdas vecinas? */
  private open(x: number, z: number, radius: number): boolean {
    const { posts, busy } = this.world;
    if (busy(x, z, radius + 0.35) || this.around(x, z, radius + SOLID_REACH).some((c) => hits(c.solids, x, z, radius + 0.3))) return false;
    for (const q of posts?.around(x, z, radius + 1) ?? []) if (Math.hypot(q.x - x, q.z - z) < radius + 0.3) return false;
    return true;
  }

  private item(cell: Cell, model: ModelName, spot: CurbSpot, tint: THREE.Color, tall = 1): Item {
    const it: Item = { model, x: spot.x, y: this.world.ground(spot.x, spot.z), z: spot.z, turn: Math.atan2(Math.cos(spot.arm), Math.sin(spot.arm)), tall, tint };
    cell.items.push(it);
    return it;
  }

  /** Una lámina pegada a algo: corrida (`along`, `up`, `out`) en su marco y girada `turn` más. */
  private plateOn(cell: Cell, it: Item, name: string | PlateRect, along: number, up: number, out: number, height: number, turn: number): void {
    const rect = typeof name === 'string' ? this.atlas.rect(name) : name;
    const [c, s] = [Math.cos(it.turn), Math.sin(it.turn)];
    cell.plates.push({ x: it.x + along * c + out * s, y: it.y + up, z: it.z - along * s + out * c, turn: it.turn + turn, w: height * rect.aspect, h: height, rect });
  }

  /** Paraderos: antes de un cruce, a la derecha de la marcha, nunca dos seguidos muy juntos. */
  private stops(i: number, j: number, cell: Cell): void {
    const net = this.world.streets()!;
    const cfg = config.stops;
    const wanted = new Set(cfg.classes);
    type Candidate = { e: number; back: number; s: number; x: number; z: number; dx: number; dz: number; rank: number };
    const all: Candidate[] = [];
    for (const e of this.near(net, i, j, cfg.apart)) {
      if (!wanted.has(net.info.classes[net.kind[e]]) || net.length[e] < cfg.minLength) continue;
      for (const back of [0, 1]) {
        if (!net.lanes(e, back)) continue;
        const s = net.length[e] - cfg.before;
        const p = pointOn(net, e, back ? net.length[e] - s : s);
        all.push({ e, back, s, x: p.x, z: p.z, dx: back ? -p.dx : p.dx, dz: back ? -p.dz : p.dz, rank: rand(e * 2 + back, SALT.stop) });
      }
    }
    for (const a of all) {
      if (!this.within(i, j, a.x, a.z) || a.rank > cfg.share) continue;
      // De los que compiten en la misma avenida queda uno: el mismo desde cualquier celda.
      if (all.some((b) => b !== a && b.rank < a.rank && a.dx * b.dx + a.dz * b.dz > 0.7 && Math.hypot(a.x - b.x, a.z - b.z) < cfg.apart)) continue;
      const seed = a.e * 2 + a.back;
      if (rand(seed, SALT.shelter) < cfg.shelter.chance && this.shelter(net, a.e, a.back, a.s, cell)) continue;
      const at = this.right(net, a.e, a.back, a.s, cfg.post.needs);
      if (!at || !this.open(at.spot.x, at.spot.z, 0.15)) continue;
      const it = this.item(cell, 'pole', at.spot, WHITE, cfg.post.height);
      cell.solids.push(it.x, it.z, 0.12);
      for (const u of cfg.post.waiting) this.wait(cell, at.spot, at.dx, at.dz, u, 0.35);
      this.facing(cell, it, 'bus', cfg.post.height - 0.34, 0.6, -at.dx, -at.dz);
      this.facing(cell, it, 'bus', cfg.post.height - 0.34, 0.6, at.dx, at.dz);
    }
  }

  /** Alguien de pie a `along` m de la parada, un paso más adentro, mirando a la calle y a por dónde viene el bus. */
  private wait(cell: Cell, spot: CurbSpot, dx: number, dz: number, along: number, inward: number): void {
    const [nx, nz] = [Math.cos(spot.arm), Math.sin(spot.arm)];
    cell.waiting.push({ kind: 'wait', x: spot.x + dx * along - nx * inward, z: spot.z + dz * along - nz * inward, face: Math.atan2(nz - dz * 0.7, nx - dx * 0.7) });
  }

  private shelter(net: TrafficNetwork, e: number, back: number, s: number, cell: Cell): boolean {
    const cfg = config.stops.shelter;
    const at = this.right(net, e, back, s, cfg.needs);
    if (!at) return false;
    const { spot, dx, dz } = at;
    const half = cfg.length / 2 - 0.4;
    // Los dos extremos también en la vereda, a la misma distancia del bordillo.
    for (const side of [-1, 1]) {
      const end = this.world.curb.stand(spot.x + dx * half * side, spot.z + dz * half * side, { ...cfg.needs, slack: 0.4 });
      if (!end || Math.cos(end.arm - spot.arm) < 0.98 || !this.open(end.x, end.z, cfg.needs.radius)) return false;
    }
    if (!this.open(spot.x, spot.z, cfg.needs.radius)) return false;
    const { roofs } = config.stops;
    const it = this.item(cell, 'shelter', spot, new THREE.Color(roofs[Math.floor(rand(e * 2 + back, SALT.roof) * roofs.length)]));
    for (const u of [-1, -0.5, 0, 0.5, 1]) cell.solids.push(spot.x + dx * u * half, spot.z + dz * u * half, 0.62);
    const [cos, sin] = [Math.cos(it.turn), Math.sin(it.turn)];
    for (const [along, out] of cfg.seats) cell.waiting.push({ kind: 'seat', x: it.x + along * cos + out * sin, z: it.z - along * sin + out * cos, face: Math.atan2(cos, sin), seat: cfg.seat });
    for (const u of cfg.waiting) this.wait(cell, spot, dx, dz, u, 0.3);
    const { posters } = this.atlas;
    const panel = cfg.length / 2 - 0.06;
    const pick = Math.floor(rand(e, SALT.poster) * posters.length);
    for (const side of [-1, 1]) this.plateOn(cell, it, posters[(pick + (side > 0 ? 3 : 0)) % posters.length], panel + side * 0.05, 1.22, -0.02, 1.24, (side * Math.PI) / 2);
    this.plateOn(cell, it, 'bus', -panel + 0.3, 3, 0.8, 0.52, 0);
    return true;
  }

  /** Una lámina en un tubo o poste, mirando hacia (nx, nz). */
  private facing(cell: Cell, at: { x: number; y: number; z: number }, name: string | PlateRect, up: number, height: number, nx: number, nz: number, off = 0.035): void {
    const rect = typeof name === 'string' ? this.atlas.rect(name) : name;
    cell.plates.push({ x: at.x + nx * off, y: at.y + up, z: at.z + nz * off, turn: Math.atan2(nx, nz), w: height * rect.aspect, h: height, rect });
  }

  /** Señal en el poste de la calle más cercano; si no hay, en su propio tubo. */
  private sign(cell: Cell, at: Side, name: string, height: number, nx: number, nz: number): void {
    const { signs } = config;
    const { spot } = at;
    let post: Post | null = null;
    let reach = signs.borrow;
    for (const q of this.world.posts?.around(spot.x, spot.z, reach) ?? []) {
      const d = Math.hypot(q.x - spot.x, q.z - spot.z);
      if (d < reach && Math.cos(q.arm - spot.arm) > 0.7) [post, reach] = [q, d];
    }
    // Dos señales en el mismo poste, una sobre otra.
    const stack = (x: number, z: number): number => cell.plates.filter((p) => Math.hypot(p.x - x, p.z - z) < 0.3).length * 0.42;
    if (post) {
      this.facing(cell, post, name, signs.plate + 0.1 + stack(post.x, post.z), height, nx, nz, 0.15);
      return;
    }
    if (!this.open(spot.x, spot.z, 0.15)) return;
    const it = this.item(cell, 'pole', spot, WHITE, signs.pole);
    cell.solids.push(it.x, it.z, 0.1);
    this.facing(cell, it, name, signs.plate, height, nx, nz);
  }

  /** Sentido de la calle, PARE y no estacionar. */
  private signs(i: number, j: number, cell: Cell): void {
    const net = this.world.streets()!;
    const cfg = config.signs;
    const avenues = new Set(cfg.avenues);
    const rank = (e: number): number => net.kind[e];
    for (const e of this.near(net, i, j)) {
      const L = net.length[e];
      if (L < 24) continue;
      const name = net.info.classes[net.kind[e]];
      for (const back of [0, 1]) {
        const seed = e * 2 + back;
        const [start, end] = [net.endNode(e, 1 - back), net.endNode(e, back)];
        const from = pointOn(net, e, back ? L : 0);
        const mine = this.within(i, j, from.x, from.z);
        const single = !net.lanes(e, 1 - back);
        // Al entrar a la cuadra: una vía o doble vía, de cara a quien cruza por la esquina.
        if (mine && net.lanes(e, back) && net.degree[start] >= 3 && rand(seed, SALT.way) < (single ? cfg.oneWay : cfg.twoWay)) {
          const side = single && rand(seed, SALT.way + 1) < 0.5 ? -1 : 1;
          const at = this.right(net, e, back, 5, cfg.needs, side);
          if (at) this.sign(cell, at, single ? (side > 0 ? 'left' : 'right') : 'both', 0.27, Math.cos(at.spot.arm), Math.sin(at.spot.arm));
        }
        if (!net.lanes(e, back)) continue;
        // Al llegar a una calle mayor: PARE, de cara a los carros.
        const to = pointOn(net, e, back ? 0 : L);
        if (this.within(i, j, to.x, to.z) && net.degree[end] >= 3 && !avenues.has(name) && rand(seed, SALT.pare) < cfg.stop) {
          let major = false;
          for (let k = net.outStart[end]; k < net.outStart[end + 1]; k++) major ||= rank(net.outEdge[k] >> 1) < rank(e);
          const at = major ? this.right(net, e, back, L - 5, cfg.needs) : null;
          if (at) this.sign(cell, at, 'pare', 0.62, -at.dx, -at.dz);
        }
        // No estacionar, a lo largo de las avenidas y del centro.
        for (let s = cfg.noParking.every * 0.5; s < L - 12; s += cfg.noParking.every) {
          const p = pointOn(net, e, back ? L - s : s);
          if (!this.within(i, j, p.x, p.z)) continue;
          const share = this.about(p.x, p.z) === 'centro' ? cfg.noParking.centro : avenues.has(name) ? cfg.noParking.avenue : 0;
          if (rand(seed + Math.floor(s) * 7, SALT.parking) >= share) continue;
          const at = this.right(net, e, back, s, cfg.needs);
          if (at) this.sign(cell, at, 'parking', 0.52, -at.dx, -at.dz);
        }
      }
    }
  }

  /** Puestos: cerca de las esquinas y, en menor cantidad, a media cuadra. */
  private stands(i: number, j: number, cell: Cell): void {
    const net = this.world.streets()!;
    const cfg = config.vendors;
    for (const e of this.near(net, i, j)) {
      const weight = (cfg.classes as Record<string, number>)[net.info.classes[net.kind[e]]] ?? 0;
      const L = net.length[e];
      if (!weight || L < 30) continue;
      const n = Math.max(1, Math.floor((L - 24) / cfg.every));
      for (const back of [0, 1]) {
        for (let k = 0; k <= n; k++) {
          const seed = (e * 2 + back) * 31 + k;
          const corner = k === 0 && net.degree[net.endNode(e, 1 - back)] >= 3;
          const s = k === 0 ? lerp(cfg.corner[0], cfg.corner[1], rand(seed, SALT.at)) : 12 + (k - 0.5 + (rand(seed, SALT.at) - 0.5) * 0.6) * cfg.every;
          if (s > L - 9) continue;
          const p = pointOn(net, e, back ? L - s : s);
          if (!this.within(i, j, p.x, p.z)) continue;
          const share = cfg.districts[this.about(p.x, p.z)] * weight * (corner ? 1 : cfg.middle);
          const luck = rand(seed, SALT.vendor);
          if (luck >= share * cfg.arcade) continue;
          this.stand(net, e, back, s, seed, luck < share, cell);
        }
      }
    }
  }

  private stand(net: TrafficNetwork, e: number, back: number, s: number, seed: number, anywhere: boolean, cell: Cell): void {
    const cfg = config.vendors;
    let pick = rand(seed, SALT.kind);
    const kinds = Object.entries(cfg.kinds) as [keyof typeof cfg.kinds, number][];
    let kind = kinds[0][0];
    for (const [name, part] of kinds) {
      kind = name;
      if ((pick -= part) < 0) break;
    }
    let at = this.right(net, e, back, s, cfg.needs[kind]);
    if (!at && kind !== 'chips' && rand(seed, SALT.kind + 5) < cfg.squeeze) at = this.right(net, e, back, s, cfg.needs[(kind = 'chips')]);
    if (!at) return;
    const { spot, dx, dz } = at;
    const { radius } = cfg.needs[kind];
    // Junto a un portal (hay tiendas y paso) hay más puestos que frente a una casa.
    if (!anywhere && !this.shops(spot)) return;
    if (this.around(spot.x, spot.z, cfg.apart).some((c) => c.vendors.some((v) => Math.hypot(v.x - spot.x, v.z - spot.z) < cfg.apart))) return;
    for (const u of [-1, 0, 1]) if (!this.open(spot.x + dx * u * (cfg.clear / 2), spot.z + dz * u * (cfg.clear / 2), radius * 0.8)) return;
    const it = this.item(cell, kind, spot, new THREE.Color(cfg.cloth[Math.floor(rand(seed, SALT.cloth) * cfg.cloth.length)]));
    for (const u of [-0.5, 0, 0.5]) cell.solids.push(spot.x + dx * u, spot.z + dz * u, radius * 0.75);
    const [up, out, height] = { fruit: [0.58, 0.34, 0.2], juice: [0.58, 0.325, 0.27], stew: [0.63, 0.372, 0.17], chips: [0.55, 0.262, 0.2] }[kind];
    this.plateOn(cell, it, kind, 0, up, out, height, 0);
    if (kind !== 'chips') this.plateOn(cell, it, kind, 0, up, -out, height, Math.PI);
    // Quien atiende, en la punta del puesto, mirando a la vereda.
    const face = Math.atan2(-Math.sin(spot.arm), -Math.cos(spot.arm));
    cell.vendors.push({ kind, x: spot.x, z: spot.z, person: { x: spot.x - dx * cfg.behind, z: spot.z - dz * cfg.behind, face } });
  }

  private shops({ x, z, arm }: CurbSpot): boolean {
    for (let d = 1.5; d < 6; d += 0.75) if (this.world.buildings.at(x - Math.cos(arm) * d, z - Math.sin(arm) * d)?.arcade) return true;
    return false;
  }

  /** Carteles amarrados a los postes, a la altura de los ojos. */
  private posters(i: number, j: number, cell: Cell): void {
    const cfg = config.posters;
    for (const p of this.world.posts?.of(i, j) ?? []) {
      const seed = Math.round(p.x * 2) * 7919 + Math.round(p.z * 2) * 104729;
      const r = (salt: number): number => rand(seed % 1e6, SALT.poster + salt);
      if (r(0) >= cfg.districts[this.about(p.x, p.z) as keyof typeof cfg.districts]) continue;
      for (let k = 0; k < (r(1) < cfg.second ? 2 : 1); k++) {
        const rect = this.atlas.posters[Math.floor(r(2 + k * 5) * this.atlas.posters.length)];
        const angle = p.arm + Math.PI / 2 + (k ? Math.PI : 0) + Math.PI * Math.floor(r(9) * 2) + (r(3 + k * 5) - 0.5) * 0.5;
        const width = lerp(cfg.width[0], cfg.width[1], r(4 + k * 5));
        this.facing(cell, p, rect, lerp(cfg.height[0], cfg.height[1], r(5 + k * 5)), width / rect.aspect, Math.cos(angle), Math.sin(angle), cfg.offset);
      }
    }
  }

  private gather(x: number, z: number): void {
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const [place, size, up] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(0, 1, 0)];
    const counts = Object.fromEntries(MODELS.map((m) => [m, 0])) as Record<ModelName, number>;
    let plates = 0;
    const close = (px: number, pz: number): boolean => Math.hypot(px - x, pz - z) < config.radius;
    for (const cell of this.cells.values()) {
      if (!cell.done) continue;
      for (const it of cell.items) {
        const n = counts[it.model];
        if (n >= config.capacity[it.model] || !close(it.x, it.z)) continue;
        matrix.compose(place.set(it.x, it.y, it.z), turn.setFromAxisAngle(up, it.turn), size.set(1, it.tall, 1));
        this.meshes[it.model].setMatrixAt(n, matrix);
        this.tints[it.model].setXYZ(n, it.tint.r, it.tint.g, it.tint.b);
        counts[it.model]++;
      }
      for (const p of cell.plates) {
        if (plates >= config.capacity.plate || !close(p.x, p.z)) continue;
        matrix.compose(place.set(p.x, p.y, p.z), turn.setFromAxisAngle(up, p.turn), size.set(p.w, p.h, 1));
        this.plates.setMatrixAt(plates, matrix);
        this.rects.setXYZW(plates++, ...p.rect.uv);
      }
    }
    const show = (mesh: InstancedMesh, count: number, extra: THREE.InstancedBufferAttribute): void => {
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      extra.needsUpdate = true;
    };
    for (const m of MODELS) show(this.meshes[m], counts[m], this.tints[m]);
    show(this.plates, plates, this.rects);
  }
}

function hits(solids: number[], x: number, z: number, margin: number): boolean {
  for (let o = 0; o < solids.length; o += 3) if (Math.hypot(solids[o] - x, solids[o + 1] - z) < solids[o + 2] + margin) return true;
  return false;
}

/** Los modelos: color por vértice, lo de tela con el color de la instancia, y los focos de noche. */
function bodyMaterial(): THREE.Material {
  const { attribute, mix, vec3 } = tsl;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.68 });
  const look: Node = attribute('aLook', 'vec2');
  const color = attribute('color', 'vec3').mul(mix(vec3(1), attribute('aTint', 'vec3'), look.x)).toVar();
  material.colorNode = color;
  material.emissiveNode = color.mul(look.y).mul(nightLight.uLightsOn).mul(config.vendors.glow);
  return material;
}

function plateMaterial(atlas: THREE.Texture): THREE.Material {
  const { attribute, mix, texture, uv, varying, vec2, vec3, vec4 } = tsl;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, alphaTest: 0.5 });
  const rect: Node = attribute('aRect', 'vec4');
  const at = varying(vec2(rect.x, rect.y).add(uv().mul(vec2(rect.z, rect.w))));
  const drawn = texture(atlas, at);
  material.colorNode = vec4(mix(drawn.rgb, vec3(0.42, 0.43, 0.44), attribute('aBack', 'float')), drawn.a);
  return material;
}
