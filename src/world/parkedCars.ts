import * as THREE from 'three/webgpu';
import type { GameConfig, WorldManifest } from '../core/types';
import { Pace } from '../core/pace';
import { contentOf } from '../core/packed';
import { download } from '../core/retry';
import type { Heightmap } from './heightmap';
import { nudge, type StreetFit } from './streets/fit';
import { detailAt, Fleet, prepareVehicles } from '../vehicles/fleet';
import { vehicleType } from '../vehicles/models';
import type { Pass } from '../vehicles/passage';
import { newSolid, type Solid, type Solids, touch, type Touch } from '../vehicles/solids';
import { ZoneMix } from '../vehicles/zones';

type ParkingConfig = GameConfig['parking'];
type ParkingInfo = NonNullable<WorldManifest['parking']>;
type TrafficConfig = GameConfig['traffic'];
type VehicleKind = TrafficConfig['kinds'][number];
type ChunkGrid = WorldManifest['chunks'];

/** Lo calculado de un chunk cercano: cómo se dibuja cada auto y dónde está, para chocar. */
interface ChunkReady {
  /** Matriz de cada auto (16 floats, asentado en la pendiente). */
  matrices: Float32Array;
  /** Centro de cada auto (x, y, z). */
  centers: Float32Array;
  /** Autos del chunk ordenados por celda (índices locales) y dónde empieza cada celda. */
  items: Uint32Array;
  cellStart: Uint32Array;
  cells: number;
  /** Altura media de sus autos y cuánto se apartan de ella (con el alto de un auto), para el recorte. */
  middle: number;
  relief: number;
}

interface ParkingChunk {
  i: number;
  j: number;
  first: number;
  count: number;
  ready: ChunkReady | null;
  /** Su suelo cambió: se vuelve a preparar, y mientras tanto sigue como está. */
  stale: boolean;
}

/**
 * Puestos que no vienen de parking.bin (los parqueaderos y carriles de las calles modeladas,
 * world/monuments.ts → parkingSpots): posición, rumbo (atan2(z, x) de la trompa, en el mundo),
 * semilla (tipo y color) y cuánto quedan sobre el terreno (el piso del parqueadero).
 */
export interface ExtraSpots {
  x: Float32Array;
  z: Float32Array;
  heading: Float32Array;
  seed: Uint8Array;
  lift: Float32Array;
}

/** Medidas de un tipo de vehículo en su marco (x adelante, y arriba, z al costado). */
interface KindSize {
  halfLength: number;
  halfWidth: number;
  height: number;
  radius: number;
}

const _frustum = new THREE.Frustum();
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _f = new THREE.Vector3();
const _s = new THREE.Vector3();
const _u = new THREE.Vector3();

/** Pseudoaleatorio estable en [0, 1) a partir de dos enteros. */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

/** Cuánto puede torcerse el suelo bajo un carro estacionado (m). */
const ASTRIDE = 0.3;
/** Más allá, un auto estacionado no puede tocar el carro del jugador (m). */
const ROOM = 12;

/**
 * Autos estacionados (pipeline, paso `roads`: parking.bin) junto al bordillo, en los carriles de
 * estacionamiento de las calles, más los de los parqueaderos y carriles de las calles modeladas
 * (`ExtraSpots`, cada uno sobre su piso). Tipo y color salen de la semilla de cada puesto (tipos y
 * pesos en `parking.kinds`, y cuáles abundan según el barrio, con los modelos y pinturas del tráfico);
 * de noche no llevan luces: los alumbran los postes. Van con más polvo que los que circulan.
 *
 * - Cada chunk a menos de `radius` m de la cámara se prepara una vez (a lo sumo uno por
 *   cuadro): cada auto asentado en la pendiente (cuatro muestras del relieve) y una grilla de
 *   `cell` m para chocar. Los chunks que quedan lejos se sueltan.
 * - Se dibujan como el tráfico (vehicles/fleet.ts: una malla por tipo y nivel de detalle). Solo los que
 *   entran en la vista, y se rearma solo cuando la cámara se mueve.
 * - Son obstáculos: `topAt` da el techo del auto en (x, z) para el jugador y su carro.
 */
export class ParkedCars {
  readonly group = new THREE.Group();
  /** Los carros: el detalle de cada uno, y con él su sombra, cambia con la distancia a la cámara. */
  get cars(): THREE.Object3D {
    return this.fleet.group;
  }
  private readonly x: Float32Array;
  private readonly z: Float32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly kind: Uint8Array;
  private readonly paint: Uint8Array;
  /** Cuánto queda cada auto sobre el terreno (los de los parqueaderos, sobre su piso). */
  private readonly lift: Float32Array;
  /** Puestos que se quedan sin auto (ver untangle). */
  private readonly gone: Uint8Array;
  private readonly chunks: ParkingChunk[];
  private readonly byKey = new Map<number, ParkingChunk[]>();
  private readonly kinds: VehicleKind[];
  private readonly sizes: KindSize[];
  private readonly palettes: THREE.Color[][];
  private readonly fleet: Fleet;
  /** Nivel de detalle con que se dibujó cada uno, más 1 (0 = todavía ninguno). */
  private readonly level: Uint8Array;
  private readonly lastCamera = new THREE.Matrix4();
  private readonly lastProjection = new THREE.Matrix4();
  private dirty = true;
  private readonly box = newSolid();
  private readonly hit: Touch = { nx: 0, nz: 0, depth: 0, x: 0, z: 0 };

  private constructor(
    buffer: ArrayBuffer,
    info: ParkingInfo,
    private readonly cfg: ParkingConfig,
    private readonly traffic: TrafficConfig,
    private readonly grid: ChunkGrid,
    private readonly heightmap: Heightmap,
    extra: ExtraSpots,
    fit: StreetFit | null,
  ) {
    this.group.name = 'parked-cars';
    const count = info.count;
    if (buffer.byteLength !== count * info.stride) {
      throw new Error(`parking.bin inválido: ${buffer.byteLength} bytes, se esperaban ${count * info.stride}`);
    }
    const view = new DataView(buffer);
    const all = count + extra.x.length;
    this.x = new Float32Array(all);
    this.z = new Float32Array(all);
    this.cos = new Float32Array(all);
    this.sin = new Float32Array(all);
    this.kind = new Uint8Array(all);
    this.paint = new Uint8Array(all);
    this.lift = new Float32Array(all);
    this.level = new Uint8Array(all);
    this.gone = new Uint8Array(all);

    const weights = cfg.kinds as Record<string, number>;
    this.kinds = Object.keys(weights).map((name) => {
      const k = traffic.kinds.find((t) => t.name === name);
      if (!k) throw new Error(`parking.kinds en config/game.json: "${name}" no es un tipo de config/traffic.json → kinds`);
      return k;
    });
    const names = Object.keys(weights);
    const zones = new ZoneMix(names);
    const cumulative = new Float32Array(names.length);
    /** Reparto de tipos en el barrio de (x, z). */
    const settle = (x: number, z: number): void => {
      const mix = zones.at(x, z);
      let acc = 0;
      names.forEach((name, k) => (cumulative[k] = acc += weights[name] * mix[k]));
      for (let k = 0; k < cumulative.length; k++) cumulative[k] /= acc;
    };
    this.palettes = this.kinds.map((k) => k.paint.map((hex) => new THREE.Color(hex)));

    const step = 65535;
    const spot = { x: 0, z: 0 };
    // Tipo y pintura: de la semilla del puesto y su lugar en la lista (estables).
    const choose = (c: number, seed: number): void => {
      const r = hash01(seed, c);
      let k = 0;
      while (k < cumulative.length - 1 && r >= cumulative[k]) k++;
      this.kind[c] = k;
      this.paint[c] = Math.floor(hash01(c, seed) * this.palettes[k].length);
    };
    this.chunks = info.chunks.map(([i, j, first, n]) => {
      const x0 = grid.xmin + i * grid.size;
      const z0 = grid.zmin + j * grid.size;
      settle(x0 + grid.size / 2, z0 + grid.size / 2);
      for (let c = first; c < first + n; c++) {
        const o = c * info.stride;
        spot.x = x0 + (view.getUint16(o, true) / step) * grid.size;
        spot.z = z0 + (view.getUint16(o + 2, true) / step) * grid.size;
        // Donde la calzada se angostó, el auto se corre con ella; si se quedó sin su carril, no va.
        if (fit && !nudge(fit.columns.parking, c, spot)) this.gone[c] = 1;
        // Frente a un lugar que no se tapa (`none`), tampoco.
        if (cfg.none.some(([nx, nz, r]) => Math.hypot(spot.x - nx, spot.z - nz) < r)) this.gone[c] = 1;
        this.x[c] = spot.x;
        this.z[c] = spot.z;
        const heading = (view.getUint8(o + 4) / 256) * Math.PI * 2;
        this.cos[c] = Math.cos(heading);
        this.sin[c] = Math.sin(heading);
        choose(c, view.getUint8(o + 5));
      }
      return { i, j, first, count: n, ready: null, stale: false };
    });
    // Los puestos de afuera van después de los de parking.bin, agrupados en sus propios chunks.
    const groups = new Map<number, number[]>();
    for (let k = 0; k < extra.x.length; k++) {
      const i = Math.floor((extra.x[k] - grid.xmin) / grid.size);
      const j = Math.floor((extra.z[k] - grid.zmin) / grid.size);
      const key = j * grid.nx + i;
      groups.set(key, [...(groups.get(key) ?? []), k]);
    }
    let next = count;
    for (const [key, list] of groups) {
      const first = next;
      settle(extra.x[list[0]], extra.z[list[0]]);
      for (const k of list) {
        this.x[next] = extra.x[k];
        this.z[next] = extra.z[k];
        this.cos[next] = Math.cos(extra.heading[k]);
        this.sin[next] = Math.sin(extra.heading[k]);
        this.lift[next] = extra.lift[k];
        choose(next, extra.seed[k]);
        next++;
      }
      this.chunks.push({ i: key % grid.nx, j: Math.floor(key / grid.nx), first, count: list.length, ready: null, stale: false });
    }
    this.sizes = names.map((name) => {
      const { length, width, height } = vehicleType(name);
      const [halfLength, halfWidth] = [length / 2, width / 2];
      return { halfLength, halfWidth, height, radius: Math.hypot(halfLength, halfWidth, height / 2) };
    });
    for (const chunk of this.chunks) {
      const key = chunk.j * grid.nx + chunk.i;
      this.byKey.set(key, [...(this.byKey.get(key) ?? []), chunk]);
    }

    this.fleet = new Fleet('parked', names, [traffic.detail.nearest, cfg.maxMiddle, cfg.maxVisible]);
    this.group.add(this.fleet.group);
  }

  /** ¿Quedó a caballo de un muro o una grada, donde una zona tiene su propio suelo? */
  private astride(a: number): boolean {
    const { grounds } = this.heightmap;
    if (!grounds?.near(this.x[a], this.z[a], 4)) return false;
    const { halfLength, halfWidth } = this.sizes[this.kind[a]];
    const [ux, uz] = [this.cos[a] * halfLength, this.sin[a] * halfLength];
    const [vx, vz] = [-this.sin[a] * halfWidth, this.cos[a] * halfWidth];
    const at = (u: number, v: number): number => this.heightmap.ground(this.x[a] + ux * u + vx * v, this.z[a] + uz * u + vz * v);
    const [front, back, middle] = [
      [at(1, -1), at(1, 1)],
      [at(-1, -1), at(-1, 1)],
      [at(0, -1), at(0, 1)],
    ];
    if ([-1, 0, 1].some((u) => [-1, 1].some((v) => grounds.sunken(this.x[a] + ux * u + vx * v * 1.3, this.z[a] + uz * u + vz * v * 1.3)))) return true;
    const uneven = Math.abs(front[0] + back[1] - front[1] - back[0]);
    const bent = Math.max(...[0, 1].map((k) => Math.abs(front[k] + back[k] - 2 * middle[k])));
    return Math.max(uneven, bent) > ASTRIDE || Math.abs(front[0] - back[0]) > halfLength || Math.abs(front[0] - front[1]) > halfWidth;
  }

  /**
   * Los puestos se reparten sin saber qué auto les toca: si dos quedan a menos de `apart` m, uno pasa a ser
   * del tipo más corto y, si ni así cabe, no va.
   */
  private async untangle(names: readonly string[], pace: Pace): Promise<void> {
    const { apart } = this.cfg;
    const cell = 8;
    const buckets = 1 << 18;
    const head = new Int32Array(buckets).fill(-1);
    const next = new Int32Array(this.x.length);
    const bucket = (i: number, j: number): number => (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) & (buckets - 1);
    const sizes = this.sizes;
    const small = names.indexOf(this.cfg.compact);
    /** ¿Se tocan? Ejes separadores de dos rectángulos girados. */
    const touches = (a: number, b: number): boolean => {
      const [dx, dz] = [this.x[b] - this.x[a], this.z[b] - this.z[a]];
      const [ha, hb] = [sizes[this.kind[a]], sizes[this.kind[b]]];
      if (Math.hypot(dx, dz) > ha.radius + hb.radius + apart || Math.abs(this.lift[a] - this.lift[b]) > 2) return false;
      const [ca, sa, cb, sb] = [this.cos[a], this.sin[a], this.cos[b], this.sin[b]];
      const c = Math.abs(ca * cb + sa * sb);
      const s = Math.abs(ca * sb - sa * cb);
      return (
        Math.abs(dx * ca + dz * sa) < ha.halfLength + hb.halfLength * c + hb.halfWidth * s + apart &&
        Math.abs(dz * ca - dx * sa) < ha.halfWidth + hb.halfLength * s + hb.halfWidth * c + apart * 0.5 &&
        Math.abs(dx * cb + dz * sb) < hb.halfLength + ha.halfLength * c + ha.halfWidth * s + apart &&
        Math.abs(dz * cb - dx * sb) < hb.halfWidth + ha.halfLength * s + ha.halfWidth * c + apart * 0.5
      );
    };
    for (let a = 0; a < this.x.length; a++) {
      const [i, j] = [Math.floor(this.x[a] / cell), Math.floor(this.z[a] / cell)];
      const free = (): boolean => {
        for (let u = i - 1; u <= i + 1; u++) {
          for (let w = j - 1; w <= j + 1; w++) for (let b = head[bucket(u, w)]; b >= 0; b = next[b]) if (touches(a, b)) return false;
        }
        return true;
      };
      if (this.gone[a]) continue;
      if ((a & 255) === 0 && pace.spent) await pace.rest();
      if (this.astride(a)) {
        this.gone[a] = 1;
        continue;
      }
      if (!free()) {
        if (small >= 0 && sizes[small].halfLength < sizes[this.kind[a]].halfLength) {
          this.kind[a] = small;
          this.paint[a] %= this.palettes[small].length;
        }
        if (!free()) {
          this.gone[a] = 1;
          continue;
        }
      }
      const at = bucket(i, j);
      next[a] = head[at];
      head[at] = a;
    }
  }

  static async load(
    baseUrl: string,
    manifest: WorldManifest,
    cfg: ParkingConfig,
    traffic: TrafficConfig,
    heightmap: Heightmap,
    extra: ExtraSpots,
    fit: StreetFit | null,
    /** Cuánto se puede ocupar de cada cuadro mientras se arma. */
    budgetMs: number,
  ): Promise<ParkedCars | null> {
    const info = manifest.parking;
    if (!info) return null;
    await fit?.whole();
    const buffer = await contentOf(await download(new URL(info.url, baseUrl)), info.packed);
    await prepareVehicles(Object.keys(cfg.kinds));
    const cars = new ParkedCars(buffer, info, cfg, traffic, manifest.chunks, heightmap, extra, fit);
    await cars.untangle(Object.keys(cfg.kinds), new Pace(budgetMs));
    return cars;
  }

  /** Cuánto se dibuja ahora (para depurar). */
  get drawn(): Fleet['drawn'] {
    return this.fleet.drawn;
  }

  get visible(): number {
    return this.drawn.vehicles;
  }

  /**
   * Prepara los chunks cercanos, suelta los lejanos y, si la cámara se movió, rearma lo que se dibuja.
   * `mine`: el carro del jugador, para que ninguno aparezca encima de él.
   */
  update(camera: THREE.PerspectiveCamera, mine?: Solid): void {
    const cfg = this.cfg;
    const cx = camera.position.x;
    const cz = camera.position.z;
    let prepared = false;
    for (const chunk of this.chunks) {
      const d = this.chunkDistance(chunk, cx, cz);
      if (d < cfg.radius) {
        if ((!chunk.ready || chunk.stale) && !prepared) {
          if (!chunk.ready && mine) this.makeRoom(chunk, mine);
          chunk.ready = this.prepare(chunk);
          chunk.stale = false;
          prepared = true;
          this.dirty = true;
        }
      } else if (chunk.ready && d > cfg.radius + this.grid.size) {
        chunk.ready = null;
      }
    }
    camera.updateMatrixWorld();
    if (!this.dirty && this.lastCamera.equals(camera.matrixWorld) && this.lastProjection.equals(camera.projectionMatrix)) return;
    this.lastCamera.copy(camera.matrixWorld);
    this.lastProjection.copy(camera.projectionMatrix);
    this.dirty = false;
    this.draw(camera);
  }

  /** El puesto donde ya está el carro del jugador se queda sin auto. */
  private makeRoom(chunk: ParkingChunk, mine: Solid): void {
    for (let car = chunk.first; car < chunk.first + chunk.count; car++) {
      if (this.gone[car] || Math.hypot(this.x[car] - mine.x, this.z[car] - mine.z) > ROOM) continue;
      const { halfLength, halfWidth } = this.sizes[this.kind[car]];
      Object.assign(this.box, { x: this.x[car], z: this.z[car], dirX: this.cos[car], dirZ: this.sin[car], halfLength, halfWidth });
      if (touch(mine, this.box, 0, this.hit)) this.gone[car] = 1;
    }
  }

  /** Las veredas de un tramo acaban de llegar (o de irse): sus autos se vuelven a apoyar. */
  settle(i: number, j: number): void {
    for (const chunk of this.byKey.get(j * this.grid.nx + i) ?? []) chunk.stale = true;
    this.dirty = true;
  }

  /**
   * Techo del auto estacionado en (x, z) (m, altura del mundo), o -Infinity si no hay ninguno:
   * con él, el jugador no lo atraviesa (ver WorldQuery.wallTop), salvo que `pass` lo deje.
   */
  topAt(x: number, z: number, pass: Pass | null = null): number {
    let top = -Infinity;
    const reach = this.cfg.cell;
    const { size, nx, xmin, zmin } = this.grid;
    const i0 = Math.floor((x - reach - xmin) / size);
    const i1 = Math.floor((x + reach - xmin) / size);
    const j0 = Math.floor((z - reach - zmin) / size);
    const j1 = Math.floor((z + reach - zmin) / size);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (const chunk of this.byKey.get(j * nx + i) ?? []) {
          const ready = chunk.ready;
          if (!ready) continue;
          const col = Math.floor((x - (xmin + i * size)) / this.cfg.cell);
          const row = Math.floor((z - (zmin + j * size)) / this.cfg.cell);
          for (let r = row - 1; r <= row + 1; r++) {
            if (r < 0 || r >= ready.cells) continue;
            for (let c = col - 1; c <= col + 1; c++) {
              if (c < 0 || c >= ready.cells) continue;
              const cell = r * ready.cells + c;
              for (let k = ready.cellStart[cell]; k < ready.cellStart[cell + 1]; k++) {
                const local = ready.items[k];
                const car = chunk.first + local;
                if (this.gone[car] || pass?.lets('cars', ready.centers[local * 3], ready.centers[local * 3 + 2])) continue;
                const dims = this.sizes[this.kind[car]];
                const dx = x - ready.centers[local * 3];
                const dz = z - ready.centers[local * 3 + 2];
                const along = dx * this.cos[car] + dz * this.sin[car];
                const across = -dx * this.sin[car] + dz * this.cos[car];
                if (Math.abs(along) <= dims.halfLength && Math.abs(across) <= dims.halfWidth) {
                  top = Math.max(top, ready.centers[local * 3 + 1] + dims.height);
                }
              }
            }
          }
        }
      }
    }
    return top;
  }

  /** Los autos cercanos como cajas, para chocar con ellos (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const chunk of this.chunks) {
      const { ready } = chunk;
      if (!ready || this.chunkDistance(chunk, x, z) > reach) continue;
      for (let local = 0; local < chunk.count; local++) {
        const car = chunk.first + local;
        const [cx, y, cz] = [ready.centers[local * 3], ready.centers[local * 3 + 1], ready.centers[local * 3 + 2]];
        if (this.gone[car] || Math.abs(cx - x) > reach || Math.abs(cz - z) > reach) continue;
        const { halfLength, halfWidth, height } = this.sizes[this.kind[car]];
        out.box('cars', cx, cz, this.cos[car], this.sin[car], halfLength, halfWidth, y, y + height);
      }
    }
  }

  private chunkDistance(chunk: ParkingChunk, x: number, z: number): number {
    const { size, xmin, zmin } = this.grid;
    const x0 = xmin + chunk.i * size;
    const z0 = zmin + chunk.j * size;
    const dx = Math.max(x0 - x, 0, x - (x0 + size));
    const dz = Math.max(z0 - z, 0, z - (z0 + size));
    return Math.sqrt(dx * dx + dz * dz);
  }

  /** Matrices (cada auto sobre la pendiente, con cuatro muestras del relieve) y grilla de un chunk. */
  private prepare(chunk: ParkingChunk): ChunkReady {
    const hm = this.heightmap;
    const n = chunk.count;
    const matrices = new Float32Array(n * 16);
    const centers = new Float32Array(n * 3);
    const cellSize = this.cfg.cell;
    const cells = Math.ceil(this.grid.size / cellSize);
    const x0 = this.grid.xmin + chunk.i * this.grid.size;
    const z0 = this.grid.zmin + chunk.j * this.grid.size;
    const cellOf = new Uint32Array(n);
    const cellStart = new Uint32Array(cells * cells + 1);
    for (let local = 0; local < n; local++) {
      const c = chunk.first + local;
      const size = this.sizes[this.kind[c]];
      const x = this.x[c];
      const z = this.z[c];
      const dx = this.cos[c];
      const dz = this.sin[c];
      // Al costado (+z del vehículo): (−dz, dx).
      const hl = size.halfLength;
      const hw = size.halfWidth;
      const front = hm.ground(x + dx * hl, z + dz * hl);
      const back = hm.ground(x - dx * hl, z - dz * hl);
      const side = hm.ground(x - dz * hw, z + dx * hw);
      const other = hm.ground(x + dz * hw, z - dx * hw);
      _f.set(2 * hl * dx, front - back, 2 * hl * dz).normalize();
      _s.set(-2 * hw * dz, side - other, 2 * hw * dx).normalize();
      _u.crossVectors(_s, _f).normalize();
      _s.crossVectors(_f, _u);
      const y = (front + back + side + other) / 4 + this.lift[c];
      _matrix.makeBasis(_f, _u, _s).setPosition(x, y, z);
      _matrix.toArray(matrices, local * 16);
      centers[local * 3] = x;
      centers[local * 3 + 1] = y;
      centers[local * 3 + 2] = z;
      const col = Math.min(cells - 1, Math.max(0, Math.floor((x - x0) / cellSize)));
      const row = Math.min(cells - 1, Math.max(0, Math.floor((z - z0) / cellSize)));
      cellOf[local] = row * cells + col;
      cellStart[cellOf[local] + 1]++;
    }
    for (let k = 0; k < cells * cells; k++) cellStart[k + 1] += cellStart[k];
    const fill = cellStart.slice(0, cells * cells);
    const items = new Uint32Array(n);
    for (let local = 0; local < n; local++) items[fill[cellOf[local]]++] = local;
    let low = Infinity;
    let high = -Infinity;
    for (let local = 0; local < n; local++) {
      low = Math.min(low, centers[local * 3 + 1]);
      high = Math.max(high, centers[local * 3 + 1]);
    }
    const tallest = Math.max(...this.sizes.map((s) => s.height));
    return { matrices, centers, items, cellStart, cells, middle: (low + high) / 2, relief: (high - low) / 2 + tallest };
  }

  /** Los autos cercanos que entran en la vista, en la malla de su tipo y detalle. */
  private draw(camera: THREE.PerspectiveCamera): void {
    const cfg = this.cfg;
    _frustum.setFromProjectionMatrix(_matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    this.fleet.begin();
    const { detail } = this.traffic;
    const zoom = Math.tan((camera.fov * Math.PI) / 360) / Math.tan((detail.fov * Math.PI) / 360);
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    const radius2 = cfg.radius * cfg.radius;
    const half = this.grid.size / 2;
    for (const chunk of this.chunks) {
      const ready = chunk.ready;
      if (!ready) continue;
      // Todo el chunk (con holgura para lo que sube o baja el relieve dentro de él).
      _sphere.center.set(this.grid.xmin + chunk.i * this.grid.size + half, ready.middle, this.grid.zmin + chunk.j * this.grid.size + half);
      _sphere.radius = Math.hypot(half * Math.SQRT2, ready.relief);
      if (!_frustum.intersectsSphere(_sphere)) continue;
      for (let local = 0; local < chunk.count; local++) {
        const x = ready.centers[local * 3];
        const y = ready.centers[local * 3 + 1];
        const z = ready.centers[local * 3 + 2];
        const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz);
        const car = chunk.first + local;
        if (d2 > radius2 || this.gone[car]) continue;
        const kind = this.kind[car];
        _sphere.center.set(x, y, z);
        _sphere.radius = this.sizes[kind].radius;
        const distance = Math.sqrt(d2);
        // Los de al lado, aunque no se vean: su sombra sí puede verse.
        if (distance > detail.shadows && !_frustum.intersectsSphere(_sphere)) continue;
        const level = detailAt(distance * zoom, this.level[car] - 1, detail);
        this.level[car] = level + 1;
        // Cada uno con sus ruedas como quedaron, y su polvo.
        const chance = hash01(car, 7);
        const steer = chance < cfg.turned ? (hash01(car, 11) * 2 - 1) * this.traffic.driving.maxSteer : 0;
        const wear = Math.floor(chance * 60) + cfg.dust[0] + (cfg.dust[1] - cfg.dust[0]) * hash01(car, 13) ** 2;
        this.fleet.add(kind, level, ready.matrices, local * 16, this.palettes[kind][this.paint[car]], chance * 6.28, steer, 0, wear);
      }
    }
    this.fleet.end();
  }
}
