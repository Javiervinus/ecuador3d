import * as THREE from 'three/webgpu';
import type { Course } from '../core/course';
import type { FrameBudget, Line, Steps } from '../core/frameBudget';
import type { GameConfig, WorldManifest } from '../core/types';
import { SteadyWorker } from '../core/steadyWorker';
import { measure } from '../render/bounds';
import type { CityShadow } from '../render/cityShadow';
import { isSharedShopTable, shopKindIndex, shopTableBytes, shopTableTexture, signLetters } from '../render/facade';
import { StaticBatch } from '../render/three/instancing';
import { createBuildingMaterial, createReliefMaterials, forgetReliefMaps, type PhotoImage, setRoofImage, setSkyMap } from '../render/materials';
import { sendOnce } from '../render/three/sendOnce';
import { reliefTableTexture } from '../render/shading/relief';
import type { SurfaceMaterial } from '../render/surfaceMaterial';
import type { Uploads } from '../render/uploads';
import { startFailed } from '../core/failures';
import { META_STRIDE, ROOF_KIND, packShopMix } from '../formats/buildings';
import { RELIEF_TABLE } from '../formats/relief';
import type { Heightmap, HeightPatch } from './heightmap';
import type { ArcadeShape, BuildError, BuildRequest, BuildResult, BuildingStyle, DetailRequest, DetailResult, ForgetRequest, SetupRequest, SkylineResult } from './buildingWorker';
import buildingWorker from './buildingWorker?worker&url';
import type { Imagery } from './imagery';
import type { RoadwayTest } from './relief/awnings';
import { type ReliefChunk, ReliefView, reliefSample } from './relief/view';
import type { StreetSources } from './relief/streets';
import { insideRing } from './rings';
import type { SkyOcclusion } from './skyOcclusion';
import type { SkylinePart } from './skylineParts';

/** Techo inclinado: centro, dirección de la cumbrera, medio ancho/largo, pendiente y altura del borde. */
export interface RoofShape {
  hip: boolean;
  cx: number;
  cz: number;
  ax: number;
  az: number;
  halfWidth: number;
  halfLength: number;
  slope: number;
  edge: number;
}

/** Datos mínimos de un edificio para colisiones y para trepar. */
export interface BuildingRecord {
  y0: number;
  /** Punto más alto (losa o cumbrera). */
  y1: number;
  rings: Float32Array[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  chunk: number;
  /** null = losa plana a la altura y1. */
  roof: RoofShape | null;
  /** Portal por el que se camina debajo del edificio; sin él, es macizo desde el suelo. */
  arcade?: ArcadeShape;
  /** Volumen en voladizo: hasta esta altura se pasa libre por debajo de toda su planta. */
  open?: number;
}

/** ¿Se pasa por (x, z) a la altura y, debajo del edificio? Si está en el aire, o en su portal y no por sus columnas. */
function passes({ arcade, open }: BuildingRecord, x: number, z: number, y: number): boolean {
  if (open !== undefined) return y <= open;
  if (!arcade || y > arcade.top || insideRing(arcade.ring, x, z)) return false;
  const c = arcade.columns;
  for (let k = 0; k < c.length; k += 3) if (Math.abs(x - c[k]) < c[k + 2] && Math.abs(z - c[k + 1]) < c[k + 2]) return false;
  return true;
}

/** Altura del techo del edificio en (x, z): la losa, o la superficie de las aguas si es de teja. */
export function roofTop(b: BuildingRecord, x: number, z: number): number {
  const r = b.roof;
  if (!r) return b.y1;
  const dx = x - r.cx;
  const dz = z - r.cz;
  const across = r.halfWidth - Math.abs(dz * r.ax - dx * r.az);
  const run = r.hip ? Math.min(across, r.halfLength - Math.abs(dx * r.ax + dz * r.az)) : across;
  return Math.min(b.y1, r.edge + r.slope * Math.max(0, run));
}

/** Grilla espacial para preguntar "¿qué edificio hay en (x, z)?"; admite quitar chunks enteros. */
export class BuildingIndex {
  private readonly cells = new Map<number, BuildingRecord[]>();
  private readonly chunkCells = new Map<number, number[]>();
  private readonly cols: number;

  constructor(
    private readonly xmin: number,
    private readonly zmin: number,
    width: number,
    private readonly cell: number,
  ) {
    this.cols = Math.ceil(width / cell) + 1;
  }

  /** Quien quiere saber de los edificios que llegan (el reflejo del agua). */
  onAdd: ((records: BuildingRecord[]) => void) | null = null;

  addChunk(chunk: number, records: BuildingRecord[]): void {
    this.chunkCells.set(chunk, this.keep(records));
  }

  /** Suma edificios que no se van con ningún tramo (los lugares modelados). Dice en qué celdas quedaron. */
  keep(records: BuildingRecord[]): number[] {
    this.onAdd?.(records);
    const touched = new Set<number>();
    for (const record of records) {
      const c0 = Math.floor((record.minX - this.xmin) / this.cell);
      const c1 = Math.floor((record.maxX - this.xmin) / this.cell);
      const r0 = Math.floor((record.minZ - this.zmin) / this.cell);
      const r1 = Math.floor((record.maxZ - this.zmin) / this.cell);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = r * this.cols + c;
          const list = this.cells.get(key);
          if (list) list.push(record);
          else this.cells.set(key, [record]);
          touched.add(key);
        }
      }
    }
    return [...touched];
  }

  removeChunk(chunk: number): void {
    for (const key of this.chunkCells.get(chunk) ?? []) {
      const kept = (this.cells.get(key) ?? []).filter((r) => r.chunk !== chunk);
      if (kept.length) this.cells.set(key, kept);
      else this.cells.delete(key);
    }
    this.chunkCells.delete(chunk);
  }

  private static inside(record: BuildingRecord, x: number, z: number): boolean {
    let hit = false;
    for (const ring of record.rings) {
      const n = ring.length / 2;
      for (let k = 0, m = n - 1; k < n; m = k++) {
        const xk = ring[k * 2];
        const zk = ring[k * 2 + 1];
        const xm = ring[m * 2];
        const zm = ring[m * 2 + 1];
        if (zk > z !== zm > z && x < ((xm - xk) * (z - zk)) / (zm - zk) + xk) hit = !hit;
      }
    }
    return hit;
  }

  /** Cielo raso del portal abierto en (x, z) a la altura y, o Infinity. */
  ceilingAt(x: number, z: number, y: number): number {
    const b = this.at(x, z);
    return b && passes(b, x, z, y) ? (b.open ?? b.arcade!.top) : Infinity;
  }

  /** Arranque del edificio en cuyo portal abierto está (x, z) a la altura y (el piso del portal va sobre él), o −Infinity. */
  arcadeBase(x: number, z: number, y: number): number {
    const b = this.at(x, z);
    return b?.arcade && passes(b, x, z, y) ? b.y0 : -Infinity;
  }

  /** Edificio más alto que contiene el punto, o null. Con `y`, no cuenta el que tiene ahí su portal abierto. */
  at(x: number, z: number, y = Infinity): BuildingRecord | null {
    const c = Math.floor((x - this.xmin) / this.cell);
    const r = Math.floor((z - this.zmin) / this.cell);
    const list = this.cells.get(r * this.cols + c);
    if (!list) return null;
    let best: BuildingRecord | null = null;
    for (const b of list) {
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (BuildingIndex.inside(b, x, z) && !passes(b, x, z, y) && (!best || b.y1 > best.y1)) best = b;
    }
    return best;
  }
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

interface LoadedChunk {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** Tabla de locales del chunk (ver render/facade.ts → shopTableTexture). */
  shops: THREE.DataTexture;
  count: number;
  /** Edificios con locales y negocios con letrero (para el banco de pruebas). */
  shopStats: BuildResult['shopStats'];
  /** El archivo del tramo y el worker que lo armó (recuerda sus edificios con volumen). */
  url: string;
  worker: SteadyWorker;
  /** Altura de su suelo, cuánto subieron sus casas (0…1) y hacia dónde van: 0 = se está yendo. */
  ground: number;
  grown: number;
  goal: number;
}

/** Lo que armó un worker, y cuál fue. */
type Built = BuildResult & { url: string; worker: SteadyWorker };

/** Un tramo armado que todavía no está en la escena. */
interface MadeChunk {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  shops: THREE.DataTexture;
  records: BuildingRecord[];
  ground: number;
  relief: ReliefChunk | null;
  /** La foto y el cielo que había al armarlo. */
  image: PhotoImage;
  sky: THREE.Texture;
}

/** Los medianos de un cuadro de `streaming.skylineCell` tramos de un grupo del horizonte. */
interface SkylineCell {
  group: SkylineGroup;
  id: number;
  chunks: number[];
  mesh: THREE.BatchedMesh | null;
}

interface SkylineGroup {
  gi: number;
  gj: number;
  material: THREE.Material;
}

/** Edificios (o cercas) que pasan al índice de choques en cada turno. */
const RECORDS_PER_TURN = 200;

/** Terreno (m) que se le manda al worker más allá del tramo: hasta ahí se asoma una huella que cruza su borde. */
const TERRAIN_MARGIN = 120;

/** Los workers de los edificios: se abren con la página, como los de las calles (ver `roadCrew`). */
export const buildingCrew = (count: number): SteadyWorker[] => Array.from({ length: count }, () => new SteadyWorker(buildingWorker, startFailed));

/** Zonas de paleta, edificios medidos en fotos, y círculos y polígonos donde un monumento reemplaza al edificio (marco local). */
export type Placement = Pick<BuildingStyle, 'zones' | 'exclude' | 'excludeAreas' | 'seats' | 'quiet' | 'blocks' | 'portales' | 'measured' | 'relief' | 'districts'>;

/**
 * Edificios por chunk alrededor del jugador. La geometría se arma en workers; aquí se hacen los
 * meshes y se suben por turnos (core/frameBudget.ts), y se ponen cuando ya están enteros en la tarjeta.
 * Más allá, el horizonte lejano: los edificios altos de toda la ciudad (paso `skyline`), con
 * el mismo material (no se nota el cambio al acercarse). Cada grupo es un BatchedMesh con un
 * trozo por chunk: se apaga el trozo donde ya están los de cerca y la GPU no lo procesa.
 */
export class Buildings {
  readonly group = new THREE.Group();
  readonly index: BuildingIndex;
  private readonly skyline = new THREE.Group();
  /** Trozos del horizonte de cada chunk: su BatchedMesh, la instancia y si son los altos. */
  private readonly skylineParts = new Map<number, { mesh: THREE.BatchedMesh; instance: number; tall: boolean }[]>();
  /** Los medianos del horizonte por cuadros, donde van y vienen con la distancia (`streaming.skylineAhead`; en 0, siempre en memoria). */
  private readonly skylineCells: SkylineCell[] = [];
  private skylineBusy = false;
  private prepareSkyline?: (mesh: THREE.Mesh) => Promise<unknown>;
  /** Último foco de la carga (los medianos del horizonte se ven hasta `skylineMidRadius` de él). */
  private readonly focus = { x: 0, z: 0 };
  private readonly counts = new Map<number, number>();
  private readonly loaded = new Map<number, LoadedChunk>();
  private readonly requests = new Map<number, Promise<Built | null>>();
  /** Los que se están pidiendo, armando o subiendo; `whole`: se ponen ya crecidos, estén donde estén. */
  private readonly arrivals = new Map<number, { line: Line; done: Promise<void>; whole: boolean }>();
  private readonly wanted = new Set<number>();
  private readonly pending = new Map<number, (r: BuildResult | SkylineResult | BuildError | DetailResult) => void>();
  /** Edificios con volumen. */
  readonly relief: ReliefView;
  /** Llegaron (o se fueron, con una lista vacía) los faroles de las fachadas de un tramo. */
  onLanterns: (chunk: number, lanterns: readonly number[]) => void = () => {};
  private readonly style: BuildingStyle;
  private nextId = 0;
  private nextWorker = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly manifest: WorldManifest,
    private readonly imagery: Imagery,
    private readonly sky: SkyOcclusion,
    private readonly shadow: CityShadow,
    private readonly cfg: GameConfig['buildings'],
    private readonly stream: GameConfig['streaming'],
    collisionCell: number,
    private readonly heightmap: Heightmap,
    private readonly uploads: Uploads,
    private readonly budget: FrameBudget,
    private readonly workers: readonly SteadyWorker[],
    placement: Placement = {
      zones: [],
      exclude: [],
      excludeAreas: [],
      seats: [],
      quiet: [],
      blocks: null,
      portales: { polygon: [], minHeight: Infinity, minArea: Infinity, probability: 0 },
      measured: [],
      relief: null,
      districts: null,
    },
    /** Dónde hay calzada: los toldos no llegan a su franja de postes. */
    roadway: RoadwayTest | null = null,
  ) {
    this.group.name = 'buildings';
    this.relief = new ReliefView(cfg.relief, shadow, uploads, budget, (x, z) => heightmap.ground(x, z), roadway);
    this.group.add(this.relief.group);
    const { size, nx, xmin, zmin } = manifest.chunks;
    this.index = new BuildingIndex(xmin, zmin, nx * size, collisionCell);
    this.skyline.name = 'skyline';
    this.group.add(this.skyline);
    for (const [i, j, count] of manifest.buildings.chunks) this.counts.set(this.key(i, j), count);
    // Locales: los tipos del pipeline (manifest) con los de la config del juego, por nombre.
    const shops = cfg.facade.shops;
    const kindIndex = shopKindIndex(shops);
    const missing = (manifest.shops?.kinds ?? []).filter((id) => !kindIndex.has(id));
    if (missing.length) console.warn('[buildings] tipos de local sin aspecto en config/buildings.json → facade.shops.kinds:', missing);
    const fallback = shops.fallback.kinds.map((id) => kindIndex.get(id) ?? 0);
    this.style = {
      highRiseThreshold: cfg.highRiseThreshold,
      glassMinHeight: cfg.glassMinHeight,
      glassProbability: cfg.glassProbability,
      lowRisePalette: cfg.lowRisePalette,
      highRisePalette: cfg.highRisePalette,
      industrial: cfg.industrial,
      stands: cfg.stands,
      pitchedRoofs: cfg.pitchedRoofs,
      waterTanks: cfg.waterTanks,
      farShadowMinHeight: cfg.farShadowMinHeight,
      zones: placement.zones,
      exclude: placement.exclude,
      excludeAreas: placement.excludeAreas,
      seats: placement.seats,
      quiet: placement.quiet,
      blocks: placement.blocks,
      portales: placement.portales,
      measured: placement.measured,
      relief: placement.relief,
      districts: placement.districts,
      shops: {
        width: shops.width,
        maxShift: shops.maxShift,
        letters: signLetters(shops),
        longest: shops.lettering.longest,
        kinds: (manifest.shops?.kinds ?? []).map((id) => kindIndex.get(id) ?? -1),
        fallback: packShopMix(fallback[0], fallback[1] ?? fallback[0], shops.fallback.share),
        scarce: Object.fromEntries(Object.entries(shops.scarce.kinds).map(([id, share]) => [kindIndex.get(id) ?? -1, share])),
        filler: kindIndex.get(shops.scarce.filler) ?? 0,
      },
    };
    for (const worker of workers) {
      worker.onmessage = (e: MessageEvent<BuildResult | SkylineResult | BuildError | DetailResult>) => {
        this.pending.get(e.data.id)?.(e.data);
        this.pending.delete(e.data.id);
      };
      const setup: SetupRequest = { setup: this.style, grid: { size, xmin, zmin } };
      worker.post(() => [setup]);
    }
    imagery.onChange((i, j, image) => {
      const chunk = this.loaded.get(this.key(i, j));
      if (!chunk) return false;
      for (const material of [chunk.material, ...this.relief.materialsOf(this.key(i, j))]) setRoofImage(material, image);
      return true;
    });
    sky.onChange((i, j, texture) => {
      const chunk = this.loaded.get(this.key(i, j));
      if (!chunk) return;
      for (const material of [chunk.material, ...this.relief.materialsOf(this.key(i, j))]) setSkyMap(material, texture);
    });
  }

  /** El número de un tramo; −1 fuera del mapa: si no, el vecino del borde oeste sería el último tramo de la fila de antes. */
  private key(i: number, j: number): number {
    const { nx } = this.manifest.chunks;
    return i < 0 || i >= nx ? -1 : j * nx + i;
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

  private fileOf(template: string, i: number, j: number): string {
    return new URL(template.replace('{i}', String(i)).replace('{j}', String(j)), this.baseUrl).href;
  }

  /** Los tramos vecinos: sin ellos, un muro del borde no sabe que tiene un edificio pegado. */
  private beside(i: number, j: number): string[] | undefined {
    if (!this.style.relief) return undefined;
    const urls: string[] = [];
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if ((di || dj) && this.counts.has(this.key(i + di, j + dj))) urls.push(this.fileOf(this.manifest.buildings.url, i + di, j + dj));
      }
    }
    return urls;
  }

  /** ¿Ya están puestos los edificios de este punto (o no hay)? */
  settled(x: number, z: number): boolean {
    const { size, xmin, zmin } = this.manifest.chunks;
    const k = this.key(Math.floor((x - xmin) / size), Math.floor((z - zmin) / size));
    return !this.counts.has(k) || this.loaded.has(k);
  }

  /** Las calles del tramo y de sus vecinos, para que ninguna cerca las pise. */
  private streets(i: number, j: number): StreetSources | undefined {
    const { roads, walks, bridges, lamps } = this.manifest;
    if (!this.style.relief || !roads) return undefined;
    const has = new Set(roads.chunks.map(([a, b]) => this.key(a, b)));
    const near = [-1, 0, 1].flatMap((dj) => [-1, 0, 1].map((di) => [i + di, j + dj])).filter(([a, b]) => has.has(this.key(a, b)));
    const urlOf = (url: string): string => new URL(url, this.baseUrl).href;
    return {
      roads: near.map(([a, b]) => this.fileOf(roads.url, a, b)),
      walks: walks ? { url: urlOf(walks.url), info: walks } : null,
      bridges: bridges ? urlOf(bridges.url) : null,
      lamps: lamps ? { url: urlOf(lamps.url), info: lamps } : null,
      areas: this.style.excludeAreas,
      circles: this.style.exclude,
    };
  }

  /** Arma en un worker los edificios del tramo (i, j). */
  private work(i: number, j: number, beside?: string[], streets?: StreetSources, terrain?: HeightPatch): Promise<Built | null> {
    const url = this.fileOf(this.manifest.buildings.url, i, j);
    const worker = this.workers[this.nextWorker++ % this.workers.length];
    return this.ask({ id: this.nextId++, url, beside, streets, terrain }, worker).then((r) => (r && 'meta' in r ? { ...r, url, worker } : null));
  }

  /** Manda un pedido a un worker y espera su respuesta (null si falló). */
  private ask(message: BuildRequest | DetailRequest, worker: SteadyWorker): Promise<BuildResult | SkylineResult | DetailResult | null> {
    return new Promise((resolve) => {
      this.pending.set(message.id, (r) => {
        if (!r.ok) console.warn('[buildings]', message.url, r.error);
        resolve(r.ok ? r : null);
      });
      worker.post(() => [message]);
    });
  }

  private async detail(url: string, worker: SteadyWorker, cell: string, level: DetailRequest['level']): Promise<DetailResult | null> {
    const r = await this.ask({ id: this.nextId++, url, cell, level }, worker);
    return r && 'detail' in r ? r : null;
  }

  private request(k: number): Promise<Built | null> {
    const existing = this.requests.get(k);
    if (existing) return existing;
    const { nx, size, xmin, zmin } = this.manifest.chunks;
    const [i, j] = [k % nx, Math.floor(k / nx)];
    const terrain = this.style.relief ? this.heightmap.patch(xmin + i * size, zmin + j * size, size, TERRAIN_MARGIN) : undefined;
    const job = this.work(i, j, this.beside(i, j), this.streets(i, j), terrain).finally(() => this.requests.delete(k));
    this.requests.set(k, job);
    return job;
  }

  /**
   * Arma el horizonte lejano, un grupo a la vez (el otro worker sigue libre para los chunks de
   * cerca), empezando por los grupos con más edificios altos (el centro). `prepare` compila el
   * material antes de mostrarlo (sin tirones al aparecer).
   */
  async loadSkyline(prepare?: (mesh: THREE.Mesh) => Promise<unknown>): Promise<void> {
    const info = this.manifest.skyline;
    if (!info) return;
    this.prepareSkyline = prepare;
    this.skylineBusy = true;
    const { size, xmin, zmin } = this.manifest.chunks;
    const span = info.group;
    for (const [gi, gj] of [...info.groups].sort((a, b) => b[2] - a[2])) {
      const r = await this.skylineGroup(gi, gj);
      if (!r) continue;
      const { parts } = r;
      const i0 = gi * span;
      const j0 = gj * span;
      const material = createBuildingMaterial(
        this.cfg,
        this.imagery.overviewSpan(i0, j0, span),
        { x0: xmin + i0 * size, z0: zmin + j0 * size, size: span * size },
        this.sky.open,
        shopTableTexture(r.shops),
      );
      if (!this.stream.skylineAhead) {
        await this.addSkyline(`skyline-${gi}-${gj}`, material, parts);
        continue;
      }
      const group = { gi, gj, material };
      const cells = this.cellsOf(group, parts.map(({ code }) => code));
      this.skylineCells.push(...cells);
      await this.addSkyline(`skyline-${gi}-${gj}`, material, parts.filter(({ code }) => code & 1));
      await this.fillCells(cells, parts);
    }
    this.skylineBusy = false;
  }

  private async skylineGroup(gi: number, gj: number): Promise<SkylineResult | null> {
    const worker = this.workers[this.nextWorker++ % this.workers.length];
    const r = await this.ask({ id: this.nextId++, url: this.fileOf(this.manifest.skyline!.url, gi, gj) }, worker);
    return r && 'parts' in r ? r : null;
  }

  /** Una malla del horizonte con un trozo por tramo y nivel: se arma y sube por turnos, y se pone entera. */
  private async addSkyline(name: string, material: THREE.Material, parts: readonly SkylinePart[]): Promise<THREE.BatchedMesh | null> {
    if (!parts.length) return null;
    const line = this.budget.line('skyline', this.stream.skylineSeconds, 2);
    const { mesh, pieces } = await line.steps(this.joinSkyline(name, material, parts));
    await this.uploads.tree(mesh, line);
    await line.run(() => this.prepareSkyline?.(mesh));
    await line.run(() => {
      for (const { chunk, instance, tall } of pieces) {
        mesh.setVisibleAt(instance, this.skylineShown(chunk, tall));
        const list = this.skylineParts.get(chunk);
        if (list) list.push({ mesh, instance, tall });
        else this.skylineParts.set(chunk, [{ mesh, instance, tall }]);
      }
      this.skyline.add(mesh);
    });
    return mesh;
  }

  private *joinSkyline(name: string, material: THREE.Material, parts: readonly SkylinePart[]): Steps<{ mesh: StaticBatch; pieces: { chunk: number; instance: number; tall: boolean }[] }> {
    let vertices = 0;
    let indices = 0;
    for (const p of parts) {
      vertices += p.positions.length / 3;
      indices += p.index.length;
    }
    const mesh = new StaticBatch(parts.length, vertices, indices, material);
    // Lejos de la sombra del sol: ni la proyecta ni la recibe.
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.name = name;
    const pieces: { chunk: number; instance: number; tall: boolean }[] = [];
    for (const { code, positions, facade, tint, index } of parts) {
      yield;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aFacade', new THREE.BufferAttribute(facade, 4));
      geometry.setAttribute('aTint', new THREE.BufferAttribute(tint, 4, true));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      const id = mesh.addGeometry(geometry);
      // three.js la calcula con los vértices la primera vez que la pide.
      mesh.getBoundingSphereAt(id, new THREE.Sphere());
      pieces.push({ chunk: code >> 1, instance: mesh.addInstance(id), tall: (code & 1) === 1 });
    }
    yield;
    sendOnce(mesh.geometry);
    return { mesh, pieces };
  }

  /** Los cuadros de un grupo que tienen medianos. */
  private cellsOf(group: SkylineGroup, codes: Iterable<number>): SkylineCell[] {
    const { nx } = this.manifest.chunks;
    const side = this.stream.skylineCell;
    const cells = new Map<number, SkylineCell>();
    for (const code of codes) {
      if (code & 1) continue;
      const chunk = code >> 1;
      const id = Math.floor(Math.floor(chunk / nx) / side) * nx + Math.floor((chunk % nx) / side);
      const cell = cells.get(id);
      if (cell) cell.chunks.push(chunk);
      else cells.set(id, { group, id, chunks: [chunk], mesh: null });
    }
    return [...cells.values()];
  }

  /** ¿Se ve, o está por verse, algún trozo de ese cuadro? Con `slack`, ya no hace falta pasada esa distancia de más. */
  private cellNear(cell: SkylineCell, slack = 0): boolean {
    const reach = this.stream.skylineMidRadius + this.stream.skylineAhead + slack;
    return cell.chunks.some((k) => this.distance(k, this.focus.x, this.focus.z) <= reach);
  }

  private async fillCells(cells: SkylineCell[], parts: readonly SkylinePart[]): Promise<void> {
    for (const cell of cells) {
      if (cell.mesh || !this.cellNear(cell)) continue;
      const { gi, gj, material } = cell.group;
      const own = new Set(cell.chunks.map((k) => k * 2));
      cell.mesh = await this.addSkyline(`skyline-${gi}-${gj}-mid`, material, parts.filter(({ code }) => own.has(code)));
    }
  }

  /** Suelta los medianos que quedaron lejos y pide los que están por verse, un grupo a la vez. */
  private keepSkyline(): void {
    if (!this.stream.skylineAhead) return;
    for (const cell of this.skylineCells) {
      const { mesh } = cell;
      if (!mesh || this.cellNear(cell, this.stream.skylineAhead)) continue;
      cell.mesh = null;
      for (const k of cell.chunks) this.skylineParts.set(k, this.skylineParts.get(k)!.filter((part) => part.mesh !== mesh));
      this.skyline.remove(mesh);
      mesh.dispose();
    }
    if (this.skylineBusy) return;
    const missing = this.skylineCells.find((cell) => !cell.mesh && this.cellNear(cell));
    if (!missing) return;
    this.skylineBusy = true;
    const { group } = missing;
    void this.skylineGroup(group.gi, group.gj)
      .then((r) => r && this.fillCells(this.skylineCells.filter((cell) => cell.group === group), r.parts))
      .finally(() => (this.skylineBusy = false));
  }

  /**
   * ¿Se dibuja el trozo del horizonte del chunk k? No donde ya están los edificios de cerca; los
   * medianos, además, solo hasta `skylineMidRadius` (más lejos miden pocos píxeles).
   */
  private skylineShown(k: number, tall: boolean): boolean {
    return !this.loaded.has(k) && (tall || this.distance(k, this.focus.x, this.focus.z) <= this.stream.skylineMidRadius);
  }

  /** Prende o apaga los trozos del horizonte del chunk k según lo cargado y la distancia. */
  private refreshSkyline(k: number): void {
    for (const part of this.skylineParts.get(k) ?? []) part.mesh.setVisibleAt(part.instance, this.skylineShown(k, part.tall));
  }

  /** Decide qué chunks deben estar cargados (lo que falta para llegar + tope total de edificios). */
  update(focusX: number, focusZ: number, altitude: number, course: Course): void {
    this.focus.x = focusX;
    this.focus.z = focusZ;
    for (const k of this.skylineParts.keys()) this.refreshSkyline(k);
    this.keepSkyline();
    const s = this.stream;
    const radius = Math.min(s.buildingRadiusMax, s.buildingRadius + Math.max(0, altitude) * s.buildingRadiusPerMeterAltitude);
    const { chunks } = this.manifest;
    const away = (k: number): number => course.toTile(chunks, k % chunks.nx, Math.floor(k / chunks.nx), focusX, focusZ, radius);
    const candidates: { k: number; d: number }[] = [];
    for (const k of this.counts.keys()) {
      const d = away(k);
      if (d <= radius + s.buildingHysteresis) candidates.push({ k, d });
    }
    candidates.sort((a, b) => a.d - b.d);
    this.wanted.clear();
    let budget = s.maxResidentBuildings;
    for (const { k, d } of candidates) {
      const count = this.counts.get(k) ?? 0;
      if (count > budget) break;
      // Dentro del radio se pide; en la franja de histéresis solo se conserva lo ya cargado.
      if (d <= radius || this.loaded.has(k)) {
        this.wanted.add(k);
        budget -= count;
      }
    }
    for (const [k, chunk] of this.loaded) {
      if (this.wanted.has(k)) chunk.goal = 1;
      else if (this.isFar(k)) chunk.goal = 0;
      else this.unload(k);
    }
    for (const k of this.wanted) {
      if (this.loaded.has(k)) continue;
      const due = course.seconds(away(k));
      const arrival = this.arrivals.get(k);
      if (arrival) {
        arrival.line.due = due;
        continue;
      }
      // Los que esperan su turno para subir también ocupan memoria.
      if (this.requests.size >= s.workers * 2 || this.arrivals.size >= s.workers * 4) break;
      void this.load(k, due);
    }
  }

  /** Trae un tramo y lo pone; si ya viene en camino, es ese mismo. */
  private load(k: number, due: number, whole = false): Promise<void> {
    const known = this.arrivals.get(k);
    if (known) {
      known.line.due = Math.min(known.line.due, due);
      known.whole ||= whole;
      return known.done;
    }
    const line = this.budget.line('buildings', due, 3);
    const done = this.arrive(k, line).finally(() => this.arrivals.delete(k));
    this.arrivals.set(k, { line, done, whole });
    return done;
  }

  /** Un worker arma el tramo; aquí se arma lo que falta y se sube por turnos, y solo entonces se pone. */
  private async arrive(k: number, line: Line): Promise<void> {
    const built = await this.request(k);
    if (!built) return;
    let made: MadeChunk | null = null;
    let sent = false;
    if (this.wanted.has(k)) made = await line.steps(this.make(k, built));
    if (made && this.wanted.has(k)) {
      this.renew(k, made);
      const { mesh, relief } = made;
      await Promise.all([this.uploads.tree(mesh, line), relief && this.uploads.tree(relief.shell, line)]);
      sent = true;
    }
    await line.run(() => {
      // Si dejó de hacer falta y se volvió a pedir, no llegó a subir: viene otra vez.
      if (made && sent && this.wanted.has(k)) return this.show(k, built, made);
      // Ya no hace falta: el worker que lo armó también lo olvida.
      if (made) this.drop(made);
      const forget: ForgetRequest = { forget: built.url };
      built.worker.post(() => [forget]);
    });
  }

  /** Cada cuadro: las casas que suben o se hunden. */
  pump(dt: number): void {
    for (const [k, chunk] of this.loaded) if (chunk.grown !== chunk.goal) this.grow(k, chunk, dt);
  }

  private isFar(k: number): boolean {
    return this.distance(k, this.focus.x, this.focus.z) > this.cfg.rise.fromDistance;
  }

  /** Las casas de un tramo lejano suben del suelo al llegar y se hunden antes de irse. */
  private grow(k: number, chunk: LoadedChunk, dt: number): void {
    const step = dt / this.cfg.rise.seconds;
    chunk.grown = chunk.goal > chunk.grown ? Math.min(1, chunk.grown + step) : Math.max(0, chunk.grown - step);
    if (chunk.grown === 0 && chunk.goal === 0) return this.unload(k);
    const rise = riseOf(this.cfg, chunk.ground, chunk.grown);
    for (const material of this.relief.materialsOf(k)) (material as unknown as SurfaceMaterial).setData('rise', rise);
  }

  /** Carga los chunks alrededor de un punto antes que todo lo demás: para teletransportes. */
  async ensure(x: number, z: number, radius: number): Promise<void> {
    const keys = [...this.counts.keys()].filter((k) => this.distance(k, x, z) <= radius);
    await Promise.all(
      keys.map(async (k) => {
        this.wanted.add(k);
        const chunk = this.loaded.get(k);
        if (chunk) {
          // El que se estaba yendo se queda, y se llega con sus casas en pie.
          chunk.goal = 1;
          if (chunk.grown < 1) this.grow(k, chunk, this.cfg.rise.seconds);
          return;
        }
        await this.load(k, 0, true);
        // El que venía en camino se pudo soltar justo antes de este pedido.
        if (!this.loaded.has(k)) await this.load(k, 0, true);
      }),
    );
  }

  /** Arma, un paso por turno, lo que un tramo pone en la escena. */
  private *make(k: number, r: Built): Steps<MadeChunk> {
    const { size, nx, xmin, zmin } = this.manifest.chunks;
    const i = k % nx;
    const j = Math.floor(k / nx);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
    geometry.setAttribute('aFacade', new THREE.BufferAttribute(r.facade, 4));
    geometry.setAttribute('aTint', new THREE.BufferAttribute(r.tint, 4, true));
    geometry.setIndex(new THREE.BufferAttribute(r.index, 1));
    measure(geometry);
    yield;
    const shops = shopTableTexture(r.shops);
    const rect = { x0: xmin + i * size, z0: zmin + j * size, size };
    const [image, sky] = [this.imagery.current(i, j), this.sky.current(i, j)];
    const material = createBuildingMaterial(this.cfg, image, rect, sky, shops);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.shadow.limitFar(mesh, r.farShadowCount);
    mesh.name = `buildings-${i}-${j}`;
    yield;
    const records = yield* this.recordsOf(k, r);
    // El décimo más bajo, no el mínimo: una casa suelta en una hondonada no baja a las demás.
    const feet = records.map((b) => b.y0).sort((a, b) => a - b);
    const ground = feet[Math.floor(feet.length / 10)] ?? 0;
    let relief: ReliefChunk | null = null;
    if (r.relief) {
      yield;
      const table = reliefTableTexture(r.relief.table);
      const materials = createReliefMaterials(this.cfg, image, rect, sky, shops, table, riseOf(this.cfg, ground, 1));
      const { url, worker } = r;
      relief = this.relief.make(r.relief, materials, table, (cell, level) => this.detail(url, worker, cell, level));
    }
    return { mesh, material, shops, records, ground, relief, image, sky };
  }

  /** Lo que un tramo pone en el índice de choques. */
  private *recordsOf(k: number, r: Built): Generator<void, BuildingRecord[]> {
    const count = r.meta.length / META_STRIDE;
    const records: BuildingRecord[] = new Array(count);
    for (let b = 0; b < count; b++) {
      if (b % RECORDS_PER_TURN === RECORDS_PER_TURN - 1) yield;
      const rings: Float32Array[] = [];
      for (let ring = r.buildingRings[b]; ring < r.buildingRings[b + 1]; ring++) {
        rings.push(r.ringCoords.subarray(r.ringStarts[ring], r.ringStarts[ring + 1]));
      }
      const m = r.meta.subarray(b * META_STRIDE, (b + 1) * META_STRIDE);
      records[b] = {
        y0: m[0],
        y1: m[1],
        minX: m[2],
        maxX: m[3],
        minZ: m[4],
        maxZ: m[5],
        rings,
        chunk: k,
        roof:
          m[6] === ROOF_KIND.flat
            ? null
            : {
                hip: m[6] === ROOF_KIND.hip,
                cx: m[7],
                cz: m[8],
                ax: m[9],
                az: m[10],
                halfWidth: m[11],
                halfLength: m[12],
                slope: m[13],
                edge: m[14],
              },
      };
    }
    for (const arcade of r.relief?.arcades ?? []) records[arcade.building].arcade = arcade;
    for (const { ring, top } of r.relief?.blocks ?? []) {
      if (records.length % RECORDS_PER_TURN === RECORDS_PER_TURN - 1) yield;
      let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
      for (let q = 0; q < ring.length; q += 2) {
        minX = Math.min(minX, ring[q]);
        maxX = Math.max(maxX, ring[q]);
        minZ = Math.min(minZ, ring[q + 1]);
        maxZ = Math.max(maxZ, ring[q + 1]);
      }
      const ground = this.heightmap.ground((minX + maxX) / 2, (minZ + maxZ) / 2);
      records.push({ y0: ground - 1, y1: ground + top, minX, maxX, minZ, maxZ, rings: [Float32Array.from(ring)], chunk: k, roof: null });
    }
    return records;
  }

  /** Mientras se armaba o subía pudo cambiar la foto de sus techos, o el cielo que ve: la de antes ya se soltó. */
  private renew(k: number, made: MadeChunk): void {
    const { nx } = this.manifest.chunks;
    const [i, j] = [k % nx, Math.floor(k / nx)];
    const { material, relief } = made;
    const [image, sky] = [this.imagery.current(i, j), this.sky.current(i, j)];
    for (const m of relief ? [material, relief.materials.volume, relief.materials.near] : [material]) {
      if (image.texture !== made.image.texture) setRoofImage(m, image);
      if (sky !== made.sky) setSkyMap(m, sky);
    }
    made.image = image;
    made.sky = sky;
  }

  /** Pone en la escena un tramo que ya está entero en la tarjeta. */
  private show(k: number, r: Built, made: MadeChunk): void {
    this.renew(k, made);
    const { mesh, material, shops, records, ground, relief } = made;
    const grown = this.isFar(k) && !this.arrivals.get(k)?.whole ? 0 : 1;
    this.index.addChunk(k, records);
    this.group.add(mesh);
    this.loaded.set(k, { mesh, material, shops, count: r.meta.length / META_STRIDE, shopStats: r.shopStats, url: r.url, worker: r.worker, ground, grown, goal: 1 });
    if (relief) {
      if (r.relief!.lanterns.length) this.onLanterns(k, r.relief!.lanterns);
      this.relief.add(k, relief);
      for (const m of this.relief.materialsOf(k)) (m as unknown as SurfaceMaterial).setData('rise', riseOf(this.cfg, ground, grown));
    }
    this.refreshSkyline(k);
  }

  private unload(k: number): void {
    const chunk = this.loaded.get(k);
    if (!chunk) return;
    this.drop(chunk);
    for (const m of this.relief.materialsOf(k)) forgetReliefMaps(m, this.imagery.overviewSpan(0, 0, 1), this.sky.open, shopTableTexture(null), noReliefTable());
    this.relief.remove(k);
    this.onLanterns(k, []);
    const forget: ForgetRequest = { forget: chunk.url };
    chunk.worker.post(() => [forget]);
    this.index.removeChunk(k);
    this.loaded.delete(k);
    this.refreshSkyline(k);
  }

  private drop({ mesh, material, shops, relief }: Pick<MadeChunk, 'mesh' | 'material' | 'shops'> & { relief?: ReliefChunk | null }): void {
    this.group.remove(mesh);
    mesh.geometry.dispose();
    material.dispose();
    if (!isSharedShopTable(shops)) shops.dispose();
    relief?.dispose();
  }

  get stats(): { chunks: number; buildings: number; queued: number } {
    let buildings = 0;
    for (const c of this.loaded.values()) buildings += c.count;
    return { chunks: this.loaded.size, buildings, queued: this.arrivals.size };
  }

  /**
   * Locales de los chunks cargados: edificios con locales, negocios con letrero, edificios que se
   * quedaron sin lugar en la tabla y memoria de las tablas (bytes).
   */
  get shopStats(): { records: number; named: number; dropped: number; bytes: number } {
    const out = { records: 0, named: 0, dropped: 0, bytes: 0 };
    for (const c of this.loaded.values()) {
      out.records += c.shopStats.records;
      out.named += c.shopStats.named;
      out.dropped += c.shopStats.dropped;
      if (!isSharedShopTable(c.shops)) out.bytes += shopTableBytes(c.shops);
    }
    return out;
  }
}

let emptyTable: THREE.Texture | null = null;
/** La tabla de un tramo sin casas con volumen. */
const noReliefTable = (): THREE.Texture => (emptyTable ??= reliefTableTexture(new Uint16Array(4 * RELIEF_TABLE.width)));

const riseOf = (cfg: GameConfig['buildings'], ground: number, grown: number): THREE.Vector3 => new THREE.Vector3(ground, smooth(grown), cfg.rise.below);

/** Un horizonte vacío: con su programa listo de antes, el de verdad no traba la imagen al llegar. */
export function skylineSample(cfg: GameConfig['buildings'], manifest: WorldManifest, imagery: Imagery, sky: SkyOcclusion): StaticBatch {
  const { geometry, material } = wallSample(cfg, manifest, imagery, sky);
  const mesh = new StaticBatch(1, 3, 3, material);
  mesh.addInstance(mesh.addGeometry(geometry));
  return mesh;
}

/** Una cuadra de casas vacía: es otro programa que el horizonte, y el más largo de los que espera la entrada. */
export function blockSample(cfg: GameConfig['buildings'], manifest: WorldManifest, imagery: Imagery, sky: SkyOcclusion): THREE.Mesh {
  const { geometry, material } = wallSample(cfg, manifest, imagery, sky);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  return mesh;
}

function wallSample(cfg: GameConfig['buildings'], { chunks }: WorldManifest, imagery: Imagery, sky: SkyOcclusion): { geometry: THREE.BufferGeometry; material: THREE.Material } {
  const rect = { x0: chunks.xmin, z0: chunks.zmin, size: chunks.size };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('aFacade', new THREE.BufferAttribute(new Float32Array(12), 4));
  geometry.setAttribute('aTint', new THREE.BufferAttribute(new Uint8Array(12), 4, true));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(3), 1));
  return { geometry, material: createBuildingMaterial(cfg, imagery.overviewSpan(0, 0, 1), rect, sky.open, shopTableTexture(null)) };
}

/** Una pieza vacía de las casas con volumen y otra de sus detalles de cerca, con los programas de todas las demás. */
export function housesSample(cfg: GameConfig['buildings'], { chunks }: WorldManifest, imagery: Imagery, sky: SkyOcclusion): THREE.Group {
  const rect = { x0: chunks.xmin, z0: chunks.zmin, size: chunks.size };
  return reliefSample(createReliefMaterials(cfg, imagery.overviewSpan(0, 0, 1), rect, sky.open, shopTableTexture(null), noReliefTable(), riseOf(cfg, 0, 1)));
}
