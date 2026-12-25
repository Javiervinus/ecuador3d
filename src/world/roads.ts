import * as THREE from 'three/webgpu';
import { DataUtils } from 'three/webgpu';
import clutter from '../../config/clutter.json';
import pavement from '../../config/pavement.json';
import retry from '../../config/retry.json';
import verge from '../../config/avenues/samborondon-verge.json';
import suburbioVerge from '../../config/avenues/suburbio-verge.json';
import type { Course } from '../core/course';
import { download } from '../core/retry';
import { type Parcel, SteadyWorker } from '../core/steadyWorker';
import type { InFlight } from '../core/inFlight';
import type { GameConfig, WorldManifest } from '../core/types';
import { createRoadShading, ROAD_TEXTURES, type RoadShading } from '../render/materials';
import { sendTextureOnce } from '../render/sendOnce';
import type { Uploads } from '../render/uploads';
import { startFailed } from '../ui/bootNotice';
import { type CurbRequest, type CurbResult, type FlatAreas, type RaiseField, riseIn } from './curb';
import type { StreetFit } from './streets/fit';
import type { DistrictSetup } from './relief/districts';
import type { FloorField, RoadError, RoadRequest, RoadResult, WorkerSetup } from './roadWorker';
import roadWorker from './roadWorker?worker&url';

/** Texturas de calles de un chunk (contenido de cada canal en roadWorker.ts). */
export interface RoadLayer {
  textures: THREE.DataTexture[];
  /** Para preguntar qué superficie hay en un punto. */
  floor: FloorField;
  side: number;
  /** Vereda levantada (ver curb.ts). */
  raise: RaiseField;
  /** Lo que va en sus veredas (ver clutterSpots.ts). */
  spots: Float32Array;
}

/** Superficies que no son un material de calzada (ver `Roads.surfaceAt`). */
export const SURFACE = { sidewalk: 'sidewalk', park: 'park', pitch: 'pitch', offroad: 'offroad' } as const;

/** En el orden de `FloorField.kind`, después de las calzadas. */
const BESIDE = [SURFACE.sidewalk, SURFACE.pitch, SURFACE.park, SURFACE.offroad];

/**
 * Los workers de las calles. Se abren con la página, no con las calles: arrancar uno pide turnos del hilo principal,
 * que al armar la ciudad casi no los da.
 */
export const roadCrew = (count: number): SteadyWorker[] => Array.from({ length: count }, () => new SteadyWorker(roadWorker, startFailed));

type Listener = (i: number, j: number, layer: RoadLayer | null) => void;

function newTexture(side: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(null, side, side, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  sendTextureOnce(texture);
  return texture;
}

/**
 * Calles alrededor del jugador: cada chunk se rasteriza en un worker a texturas de
 * distancia, que el shader del terreno usa para dibujar calzada, veredas y marcas
 * nítidas encima de la foto satelital.
 */
export class Roads {
  readonly shading: RoadShading;
  /** Tramos con calles, y su lugar en la lista del manifest. */
  private readonly available = new Map<number, number>();
  private readonly loaded = new Map<number, RoadLayer>();
  private readonly requested = new Set<number>();
  /** Los que no llegaron, y desde cuándo se pueden pedir otra vez (ms). */
  private readonly failed = new Map<number, number>();
  private readonly wanted = new Set<number>();
  /** Quién espera las calles de cada tramo (ver `ensure`). */
  private readonly waiting = new Map<number, (() => void)[]>();
  private readonly listeners = new Set<Listener>();
  private readonly pending = new Map<number, (r: RoadResult | RoadError) => void>();
  private readonly curbs = new Map<number, (r: CurbResult) => void>();
  private readonly channelOf: number[];
  /**
   * Lo de los tramos que se fueron, para los que llegan: todos miden lo mismo (6 MB en la tarjeta y otro tanto de
   * paso). Pedirlo y soltarlo en cada tramo deja memoria sin devolver, sobre todo en Safari.
   */
  private readonly spare: { textures: THREE.DataTexture[]; buffers: ArrayBuffer[] } = { textures: [], buffers: [] };
  private nextId = 0;
  /** En cuántos segundos se llega a un tramo desde el último foco. */
  private reach: (k: number) => number = () => 0;
  /** Cuántos pedidos le faltan contestar a cada worker. */
  private readonly owed: number[];

  constructor(
    private readonly baseUrl: string,
    private readonly manifest: WorldManifest,
    private readonly cfg: GameConfig['roads'],
    private readonly stream: GameConfig['streaming'],
    private readonly uploads: Uploads,
    private readonly workers: readonly SteadyWorker[],
    private readonly flight: InFlight,
    /** Dónde termina cada calzada (null: lo que digan los datos). Los tramos se bajan sin esperarlo. */
    private readonly fit: Promise<StreetFit | null> = Promise.resolve(null),
  ) {
    const info = manifest.roads;
    info?.chunks.forEach(([i, j], at) => this.available.set(this.key(i, j), at));
    this.channelOf = (info?.materials ?? []).map((name) => {
      const channel = cfg.drawOrder.indexOf(name);
      if (channel < 0) throw new Error(`Material de calle sin orden de dibujo en config/game.json: ${name}`);
      return channel;
    });
    const cells = Math.round(manifest.chunks.size / cfg.raster.texel);
    this.shading = createRoadShading(cfg, cells, cells + 2);
    this.owed = workers.map(() => 0);
    workers.forEach((worker, w) => {
      worker.onmessage = (e: MessageEvent<RoadResult | RoadError | CurbResult>) => {
        this.owed[w]--;
        if ('positions' in e.data) {
          this.curbs.get(e.data.id)?.(e.data);
          this.curbs.delete(e.data.id);
          return;
        }
        this.pending.get(e.data.id)?.(e.data);
        this.pending.delete(e.data.id);
      };
    });
  }

  /** Los barrios deciden el estado de las calles: hay que darlos antes del primer `update`. */
  setDistricts(districts: DistrictSetup, flat: FlatAreas): void {
    const setup: WorkerSetup = { config: pavement.streets, districts, raise: pavement.raise, flat, clutter, verge: { ...verge, paint: [...verge.paint, ...suburbioVerge.paint] } };
    for (const worker of this.workers) worker.post(() => [setup]);
  }

  /** Hay datos de calles en el manifest (si no, el terreno se dibuja solo con la foto). */
  get enabled(): boolean {
    return this.workers.length > 0;
  }

  onChange(listener: Listener): void {
    this.listeners.add(listener);
  }

  current(i: number, j: number): RoadLayer | null {
    return this.loaded.get(this.key(i, j)) ?? null;
  }

  /**
   * Qué hay en el suelo en (x, z): el material de la calzada (nombre de `drawOrder`), vereda,
   * parque, cancha o fuera de calle; null si ese chunk no tiene las calles cargadas. Lee el
   * texel más cercano de lo mismo que dibuja el terreno: lo que se ve es lo que se pisa.
   */
  surfaceAt(x: number, z: number): string | null {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const i = Math.floor((x - xmin) / size);
    const j = Math.floor((z - zmin) / size);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return null;
    const layer = this.loaded.get(this.key(i, j));
    if (!layer) return this.available.has(this.key(i, j)) ? null : SURFACE.offroad;
    const t = size / (layer.side - 2);
    // Centro del texel k = origen + (k − ½)·t (hay un texel de borde por lado).
    const col = Math.min(layer.side - 1, Math.max(0, Math.round((x - (xmin + i * size)) / t + 0.5)));
    const row = Math.min(layer.side - 1, Math.max(0, Math.round((z - (zmin + j * size)) / t + 0.5)));
    const kind = layer.floor.kind[row * layer.side + col];
    return this.cfg.drawOrder[kind] ?? BESIDE[kind - this.cfg.drawOrder.length];
  }

  /**
   * Junto a la calle en (x, z): distancia con signo al borde de la calzada (negativa sobre ella), ancho de la
   * vereda y distancias al centro del paso cebra y a la esquina, a lo largo de la calle. Null si no están
   * cargadas.
   */
  edgeAt(x: number, z: number): { edge: number; walk: number; crossing: number; junction: number } | null {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const i = Math.floor((x - xmin) / size);
    const j = Math.floor((z - zmin) / size);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return null;
    const layer = this.loaded.get(this.key(i, j));
    if (!layer) return null;
    const t = size / (layer.side - 2);
    const u = (x - (xmin + i * size)) / t + 0.5;
    const v = (z - (zmin + j * size)) / t + 0.5;
    const col = Math.min(layer.side - 2, Math.floor(u));
    const row = Math.min(layer.side - 2, Math.floor(v));
    const [fx, fz] = [u - col, v - row];
    const half = DataUtils.fromHalfFloat;
    const { floor } = layer;
    let edge = 0;
    for (const [c, r, w] of [[0, 0, (1 - fx) * (1 - fz)], [1, 0, fx * (1 - fz)], [0, 1, (1 - fx) * fz], [1, 1, fx * fz]]) {
      edge += w * half(floor.edge[(row + r) * layer.side + col + c]);
    }
    const o = (row + Math.round(fz)) * layer.side + col + Math.round(fx);
    return { edge, walk: half(floor.walk[o]), crossing: half(floor.crossing[o]), junction: half(floor.junction[o]) };
  }

  /** Cuánto sube la vereda en (x, z) sobre el terreno (m): lo mismo que dibuja su malla de cerca. */
  riseAt(x: number, z: number): number {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const i = Math.floor((x - xmin) / size);
    const j = Math.floor((z - zmin) / size);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return 0;
    const layer = this.loaded.get(j * nx + i);
    if (!layer) return 0;
    const t = size / (layer.side - 2);
    const u = (x - (xmin + i * size)) / t + 0.5;
    const v = (z - (zmin + j * size)) / t + 0.5;
    const col = Math.min(layer.side - 2, Math.floor(u));
    const row = Math.min(layer.side - 2, Math.floor(v));
    return riseIn(layer.raise, layer.side, col, row, u - col, v - row);
  }

  /** Al menos ocupado. Si da igual, siempre al primero: cada uno que trabaja guarda 30 MB, y el otro los suelta. */
  private post(make: () => Parcel): void {
    const w = this.owed.indexOf(Math.min(...this.owed));
    this.owed[w]++;
    this.workers[w].post(make);
  }

  /** Pide a un worker la malla de la vereda en una parte del tramo; null si ahí no sube nada. */
  curbMesh(req: Omit<CurbRequest, 'id' | 'field'>, layer: RoadLayer, col: number, row: number): Promise<CurbResult> | null {
    const side = req.cells + 1;
    const field = { edge: new Int16Array(side * side), rise: new Uint8Array(side * side) };
    let any = 0;
    for (let r = 0; r < side; r++) {
      const from = (row + r) * layer.side + col;
      const cut = layer.raise.rise.subarray(from, from + side);
      field.edge.set(layer.raise.edge.subarray(from, from + side), r * side);
      field.rise.set(cut, r * side);
      for (let c = 0; c < side; c++) any |= cut[c];
    }
    if (!any) return null;
    const id = this.nextId++;
    const message: CurbRequest = { ...req, id, field };
    return new Promise((resolve) => {
      this.curbs.set(id, resolve);
      // Se copia en vez de entregarse: son unos pocos KB, y si hay que repetir el mensaje tienen que seguir aquí.
      this.post(() => [message]);
    });
  }

  private key(i: number, j: number): number {
    return j * this.manifest.chunks.nx + i;
  }

  private distance(k: number, x: number, z: number): number {
    const { size, nx, xmin, zmin } = this.manifest.chunks;
    const i = k % nx;
    const j = Math.floor(k / nx);
    return Math.hypot(
      Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size)),
      Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size)),
    );
  }

  /** Decide qué chunks deben tener calles y pide a los workers los que faltan (los que antes hagan falta primero). */
  update(focusX: number, focusZ: number, altitude: number, course: Course): void {
    if (!this.enabled) return;
    const { roadRadius, roadHysteresis } = this.stream;
    const { chunks } = this.manifest;
    // Desde lo alto ya no se distinguen (`fade`): esas no ocupan memoria.
    const { end } = this.cfg.fade;
    const seen = (d: number, slack: number): boolean => d <= roadRadius + slack && Math.hypot(d, Math.max(altitude, 0)) <= end + slack;
    this.wanted.clear();
    const away = new Map<number, number>();
    this.reach = (k) => course.seconds(course.toTile(chunks, k % chunks.nx, Math.floor(k / chunks.nx), focusX, focusZ, roadRadius));
    for (const k of this.available.keys()) {
      const [i, j] = [k % chunks.nx, Math.floor(k / chunks.nx)];
      const d = course.toTile(chunks, i, j, focusX, focusZ, roadRadius);
      const has = this.loaded.has(k) || this.requested.has(k);
      if (!seen(d, has ? roadHysteresis : 0)) continue;
      this.wanted.add(k);
      away.set(k, d);
    }
    for (const k of [...this.loaded.keys()]) if (!this.wanted.has(k)) this.unload(k);
    const todo = [...this.wanted]
      .filter((k) => !this.loaded.has(k) && !this.requested.has(k) && !this.resting(k))
      .sort((a, b) => away.get(a)! - away.get(b)!);
    for (const k of todo) {
      if (this.requested.size >= this.workers.length * 2) break;
      void this.request(k);
    }
  }

  /**
   * Para teletransportes: pide ya las calles a menos de `radius` m de un punto (las más cercanas primero), sin
   * soltar las demás, y espera a que estén.
   */
  async ensure(x: number, z: number, radius: number): Promise<void> {
    if (!this.enabled) return;
    const near = [...this.available.keys()]
      .filter((k) => !this.loaded.has(k) && !this.resting(k) && this.distance(k, x, z) <= radius)
      .sort((a, b) => this.distance(a, x, z) - this.distance(b, x, z));
    await Promise.all(
      near.map((k) => {
        this.wanted.add(k);
        if (!this.requested.has(k)) void this.request(k, true);
        return new Promise<void>((resolve) => {
          const list = this.waiting.get(k);
          if (list) list.push(resolve);
          else this.waiting.set(k, [resolve]);
        });
      }),
    );
  }

  /** ¿No llegó hace poco? La red puede volver: se pide otra vez, pero no en cada vuelta. */
  private resting(k: number): boolean {
    return performance.now() < (this.failed.get(k) ?? 0);
  }

  /** Terminó un pedido (o falló): sigue quien lo esperaba. */
  private settle(k: number): void {
    this.requested.delete(k);
    for (const resolve of this.waiting.get(k) ?? []) resolve();
    this.waiting.delete(k);
  }

  /** En cuántos segundos hace falta un tramo: ya, si un viaje espera por él, por lejos que quede de aquí. */
  private dueOf(k: number): number {
    return this.waiting.has(k) ? 0 : this.reach(k);
  }

  private async request(k: number, urgent = false): Promise<void> {
    this.requested.add(k);
    try {
      // Baja antes de hacer fila: lo que llena la memoria es armarlo, y con una red lenta esperarían todos los demás.
      const [file, fit] = await Promise.all([this.file(k), this.fit]);
      if (!this.wanted.has(k)) return;
      const leave = await this.flight.enter('road', urgent ? undefined : () => this.dueOf(k));
      try {
        // Esperando su turno pudo quedar atrás.
        if (!this.wanted.has(k)) return;
        const r = await this.rasterized(k, file, fit);
        if (!r.ok) throw new Error(r.error);
        await this.install(k, r);
      } finally {
        leave();
      }
    } catch (err) {
      this.failed.set(k, performance.now() + retry.restSeconds * 1000);
      console.warn('[roads] chunk', k, err);
    } finally {
      this.settle(k);
    }
  }

  private async file(k: number): Promise<ArrayBuffer> {
    const { nx } = this.manifest.chunks;
    const path = this.manifest.roads!.url.replace('{i}', String(k % nx)).replace('{j}', String(Math.floor(k / nx)));
    return (await download(new URL(path, this.baseUrl))).arrayBuffer();
  }

  /** Pide a un worker las texturas de un tramo. */
  private rasterized(k: number, file: ArrayBuffer, edges: StreetFit | null): Promise<RoadResult | RoadError> {
    const { size, nx, xmin, zmin } = this.manifest.chunks;
    const i = k % nx;
    const j = Math.floor(k / nx);
    const id = this.nextId++;
    const message: Omit<RoadRequest, 'fit' | 'spare'> = {
      id,
      file,
      x0: xmin + i * size,
      z0: zmin + j * size,
      size,
      raster: this.cfg.raster,
      channelOf: this.channelOf,
      crossing: this.cfg.crosswalk.length,
      stoneChannel: this.cfg.drawOrder.indexOf('paving'),
      slabChannel: this.cfg.drawOrder.indexOf('concrete'),
    };
    const answer = new Promise<RoadResult | RoadError>((resolve) => this.pending.set(id, resolve));
    this.post(() => {
      const fit = edges?.tile(this.available.get(k)!) ?? null;
      const spare = this.spare.buffers.splice(0, ROAD_TEXTURES);
      const lent = fit ? [fit.rows.buffer, fit.bytes.buffer, fit.pieceStart.buffer, fit.pieceAt.buffer, fit.piece.buffer] : [];
      return [{ ...message, fit, spare } satisfies RoadRequest, [...lent, ...spare]];
    });
    return answer;
  }

  /** Sube a la GPU las texturas que armó el worker y, cuando están todas, las muestra. */
  private async install(k: number, r: RoadResult): Promise<void> {
    if (!this.wanted.has(k)) return;
    const textures = r.data.map((data) => {
      const texture = this.spare.textures.pop() ?? newTexture(r.side);
      texture.image.data = data;
      texture.needsUpdate = true;
      return texture;
    });
    await this.uploads.textures(textures, this.uploads.line('roads', this.dueOf(k)));
    const { buffers } = this.spare;
    for (const { buffer } of r.data) if (buffers.length < this.stream.spareRoads * ROAD_TEXTURES) buffers.push(buffer);
    if (!this.wanted.has(k)) {
      this.keep(textures);
      return;
    }
    const layer: RoadLayer = { textures, floor: r.floor, side: r.side, raise: r.raise, spots: r.spots };
    this.loaded.set(k, layer);
    this.emit(k, layer);
  }

  private unload(k: number): void {
    const layer = this.loaded.get(k);
    if (!layer) return;
    this.loaded.delete(k);
    this.emit(k, null);
    this.keep(layer.textures);
  }

  /** Guarda para otro tramo las texturas de uno que se fue; las que sobran se sueltan. */
  private keep(textures: THREE.DataTexture[]): void {
    const { textures: spare } = this.spare;
    for (const texture of textures) {
      if (spare.length < this.stream.spareRoads * ROAD_TEXTURES) spare.push(texture);
      else texture.dispose();
    }
  }

  private emit(k: number, layer: RoadLayer | null): void {
    const { nx } = this.manifest.chunks;
    for (const fn of this.listeners) fn(k % nx, Math.floor(k / nx), layer);
  }

  get stats(): { chunks: number; queued: number } {
    return { chunks: this.loaded.size, queued: this.requested.size };
  }
}
