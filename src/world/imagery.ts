import * as THREE from 'three/webgpu';
import type { Course } from '../core/course';
import type { GeoFrame } from '../core/geo';
import { SteadyWorker } from '../core/steadyWorker';
import type { InFlight } from '../core/inFlight';
import { nextFrame } from '../core/pace';
import type { GameConfig, WorldManifest } from '../core/types';
import { pixelsPerMeter, worldScale } from '../render/screen';
import { sendTextureOnce } from '../render/three/sendOnce';
import { loadTexture, splits } from '../render/textureFiles';
import type { Uploads } from '../render/uploads';
import { reportMissing } from '../core/failures';
import type { ImageryError, ImageryRequest, ImageryResult } from './imageryWorker';
import imageryWorker from './imageryWorker?worker&url';
import { BLOCK_ALIGN, type BlockFormat, photoBytes } from './photoBlocks';

/**
 * Imagen de un chunk: textura + matriz que lleva la UV local del chunk
 * (u = este, v = norte, 0..1) a la UV de esa textura.
 */
export interface ChunkImage {
  texture: THREE.Texture;
  matrix: THREE.Matrix3;
}

/** `soft`: a cuántos metros por píxel se veía ese suelo hasta ahora. Devuelve si tenía puesto ese tramo. */
type Listener = (i: number, j: number, image: ChunkImage, soft: number) => boolean;

interface Streamed {
  zoom: number;
  image: ChunkImage;
}

/** Rectángulo (píxeles globales del zoom) que cubre un chunk, y sus esquinas. */
interface Sheet {
  x: number;
  y: number;
  width: number;
  height: number;
  nw: [number, number];
  ne: [number, number];
  sw: [number, number];
}

/** Cómo es la foto de un chunk con un zoom: metros por píxel y lo que ocupa en la tarjeta. */
interface Level {
  zoom: number;
  texel: number;
  bytes: number;
}

/** Cuánto más borrosas se aceptan todas las fotos en cada intento de que entren en el tope. */
const BLUR_STEP = 1.1;

/**
 * Imagen satelital por chunk. Lejos se usa la vista general del mundo (una sola
 * textura); cerca se arma una textura con tiles Web Mercator de alta resolución
 * pedidos al proxy local, que los guarda en caché. El armado va en un worker (ver
 * imageryWorker.ts): un solo worker para que los chunks vecinos compartan su caché de tiles.
 *
 * El zoom de cada chunk sale de lo que mide en pantalla un píxel de su foto a esa distancia (también en
 * altura). Todas juntas, con las que están llegando, no pasan de `maxMegabytes`: si no entran, se
 * aceptan todas un poco más borrosas. Por delante del jugador se pide de una vez la que hará falta al pasar, sin las
 * intermedias; por detrás, la que ya está se queda mientras quepa en `spareMegabytes`, en vez de bajar otra peor.
 */
export class Imagery {
  private overview: THREE.Texture | null = null;
  private readonly overviewCrops = new Map<number, ChunkImage>();
  private readonly streamed = new Map<number, Streamed>();
  /** Las que están llegando, con su zoom. */
  private readonly loading = new Map<number, number>();
  private readonly listeners = new Set<Listener>();
  private readonly anisotropy: number;
  /** URL de cada tile con {z}, {x} e {y}: el proxy del servidor de Vite o la fuente directa. */
  private readonly tileTemplate: string;
  private readonly worker: SteadyWorker;
  private readonly pending = new Map<number, (r: ImageryResult | ImageryError) => void>();
  private nextId = 0;
  private readonly format: BlockFormat | null;
  /** Del zoom más grueso al más fino. */
  private readonly levels: Level[];
  /** Metros por píxel de la vista general. */
  private overviewTexel = Infinity;
  /** La vista general que se ve es la mitad que viajó primero (render/textureFiles.ts). */
  private blurry = false;
  /** El zoom que le toca ahora a cada chunk (los demás se ven con la vista general). */
  private plan = new Map<number, number>();
  /** Chunks cuya foto falló, y desde cuándo se puede volver a pedir. */
  private readonly retryAt = new Map<number, number>();

  constructor(
    private readonly manifest: WorldManifest,
    private readonly geo: GeoFrame,
    private readonly cfg: GameConfig['imagery'],
    renderer: THREE.WebGPURenderer,
    private readonly uploads: Uploads,
    private readonly flight: InFlight,
  ) {
    this.anisotropy = renderer.getMaxAnisotropy();
    this.format = renderer.hasFeature('texture-compression-astc') ? 'astc' : renderer.hasFeature('texture-compression-bc') ? 'bc7' : null;
    const { nx, nz, size } = manifest.chunks;
    this.levels = [...cfg.zooms].sort((a, b) => a - b).map((zoom) => {
      const { width, height, nw, ne } = this.sheet(nx >> 1, nz >> 1, zoom);
      // Los chunks no miden todos lo mismo: un escalón más, para no quedarse corto.
      return { zoom, texel: size / Math.hypot(ne[0] - nw[0], ne[1] - nw[1]), bytes: photoBytes(width + BLOCK_ALIGN, height + BLOCK_ALIGN, this.format !== null) };
    });
    // En desarrollo, el proxy con caché en disco (la misma del pipeline). Publicado no hay ese
    // servidor: se piden directo a la fuente, que permite CORS.
    this.tileTemplate = import.meta.env.DEV ? `${new URL(`${cfg.proxyPath}/`, document.baseURI).href}{z}/{x}/{y}` : __IMAGERY_SOURCE__;
    // Si el worker falla, los pedidos en curso se cierran con error en vez de quedar colgados
    // ocupando cupos de `concurrency` (el chunk sigue con la vista general).
    const fail = (reason: string): void => {
      for (const [id, done] of this.pending) done({ id, ok: false, error: reason });
      this.pending.clear();
    };
    this.worker = new SteadyWorker(imageryWorker, (reason) => {
      fail(reason.message);
      reportMissing(reason);
    });
    this.worker.onmessage = (e: MessageEvent<ImageryResult | ImageryError>) => {
      this.pending.get(e.data.id)?.(e.data);
      this.pending.delete(e.data.id);
    };
    this.worker.onerror = (e) => fail(e.message);
  }

  private key(i: number, j: number): number {
    return j * this.manifest.chunks.nx + i;
  }

  async loadOverview(baseUrl: string): Promise<THREE.Texture> {
    const texture = (await this.compressedOverview()) ?? (await this.photoOverview(baseUrl));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.anisotropy;
    const { size, nx } = this.manifest.chunks;
    // Las fotos de cerca se piden contando con la entera, que llega enseguida.
    this.overviewTexel = (size * nx) / (texture.image as { width: number }).width / (this.blurry ? 2 : 1);
    this.overview = texture;
    return texture;
  }

  /** Lo que le falta a la vista general si se entró con la mitad: la entera, ya en la tarjeta y puesta en los tramos. */
  async sharpenOverview(): Promise<THREE.Texture | null> {
    const { file } = this.cfg.overview;
    if (!file || !this.blurry) return null;
    const texture = await loadTexture(file, async (whole) => {
      whole.colorSpace = THREE.SRGBColorSpace;
      whole.anisotropy = this.anisotropy;
      sendTextureOnce(whole);
      await this.uploads.textures([whole]);
      return whole;
    });
    this.blurry = false;
    // La de antes no se suelta: la usa todavía lo que está fuera de la vista.
    this.overview = texture;
    this.overviewCrops.clear();
    const { nx, nz } = this.manifest.chunks;
    // Un tramo por cuadro: cambiarle la foto a todos los que están puestos traba dos cuadros seguidos.
    for (let k = 0; k < nx * nz; k++) if (!this.streamed.has(k) && this.emit(k % nx, Math.floor(k / nx), this.overviewTexel * 2)) await nextFrame();
    return texture;
  }

  /** La vista general achicada y comprimida (npm run overview), si este perfil la usa. */
  private async compressedOverview(): Promise<THREE.Texture | null> {
    const { file } = this.cfg.overview;
    if (!file) return null;
    try {
      this.blurry = splits(file);
      return await loadTexture(
        file,
        (texture) => {
          sendTextureOnce(texture);
          return texture;
        },
        { half: this.blurry },
      );
    } catch (err) {
      this.blurry = false;
      console.warn('[imagery] falta correr npm run overview:', err);
      return null;
    }
  }

  private async photoOverview(baseUrl: string): Promise<THREE.Texture> {
    const texture = await new THREE.TextureLoader().loadAsync(new URL(this.manifest.overview.url, baseUrl).href);
    const image = texture.image as HTMLImageElement;
    const scale = this.cfg.overview.size / Math.max(image.width, image.height);
    if (scale >= 1) return texture;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D no disponible para achicar la vista general');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    texture.dispose();
    return new THREE.CanvasTexture(canvas);
  }

  onChange(listener: Listener): void {
    this.listeners.add(listener);
  }

  /** Vista general recortada al chunk. */
  private overviewImage(i: number, j: number): ChunkImage {
    const k = this.key(i, j);
    const cached = this.overviewCrops.get(k);
    if (cached) return cached;
    const image = this.overviewSpan(i, j, 1);
    this.overviewCrops.set(k, image);
    return image;
  }

  /**
   * Vista general recortada a un cuadrado de `span`×`span` chunks que empieza en el chunk
   * (i0, j0): para los grupos del horizonte lejano. UV local del cuadrado → UV de la vista.
   * La textura es la misma para todos (en la GPU hay una sola copia); solo cambia la matriz.
   */
  overviewSpan(i0: number, j0: number, span: number): ChunkImage {
    if (!this.overview) throw new Error('La vista general todavía no está cargada');
    const { nx, nz } = this.manifest.chunks;
    // Lineal: la vista general y el cuadrado están en el mismo marco local.
    const sx = 1 / nx;
    const sz = 1 / nz;
    const matrix = new THREE.Matrix3(span * sx, 0, i0 * sx, 0, span * sz, 1 - (j0 + span) * sz, 0, 0, 1);
    return { texture: this.overview, matrix };
  }

  current(i: number, j: number): ChunkImage {
    return this.streamed.get(this.key(i, j))?.image ?? this.overviewImage(i, j);
  }

  /** Si alguien tenía puesto ese tramo. */
  private emit(i: number, j: number, soft: number): boolean {
    const image = this.current(i, j);
    let used = false;
    for (const fn of this.listeners) used = fn(i, j, image, soft) || used;
    return used;
  }

  /** Metros por píxel de la foto más fina. */
  get finestTexel(): number {
    return this.levels[this.levels.length - 1].texel;
  }

  /** Metros por píxel de lo que se ve ahora en un chunk. */
  private texelNow(k: number): number {
    const zoom = this.streamed.get(k)?.zoom;
    return this.levels.find((level) => level.zoom === zoom)?.texel ?? this.overviewTexel;
  }

  /** El nivel más grueso (0: la vista general) con un píxel que no pasa de `blur` píxeles de pantalla, sin bajar de `least` metros. */
  private levelFor(distance: number, scale: number, blur: number, least: number): number {
    if (distance > this.cfg.reach) return 0;
    const wanted = Math.max(least, (blur * distance) / scale);
    if (this.overviewTexel <= wanted) return 0;
    const level = this.levels.findIndex(({ texel }) => texel <= wanted);
    return level < 0 ? this.levels.length : level + 1;
  }

  /** Qué zoom le toca a cada chunk, del que antes hace falta al que más tarda, sin pasar de `budget` bytes. */
  private choose(focusX: number, focusZ: number, altitude: number, budget: number, course: Course): { k: number; d: number; level: Level }[] {
    const { chunks } = this.manifest;
    const { size, nx, nz, xmin, zmin } = chunks;
    const { reach, hysteresis, skipSeconds } = this.cfg;
    const height = Math.max(0, altitude);
    const flat = course.span(reach) + reach * hysteresis;
    const i0 = Math.max(0, Math.floor((focusX - flat - xmin) / size));
    const i1 = Math.min(nx - 1, Math.floor((focusX + flat - xmin) / size));
    const j0 = Math.max(0, Math.floor((focusZ - flat - zmin) / size));
    const j1 = Math.min(nz - 1, Math.floor((focusZ + flat - zmin) / size));
    const near: { k: number; d: number; pass: number; now: number }[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = this.key(i, j);
        const zoom = this.streamed.get(k)?.zoom;
        near.push({
          k,
          d: Math.hypot(course.toTile(chunks, i, j, focusX, focusZ, reach), height),
          pass: Math.hypot(course.closest(chunks, i, j, focusX, focusZ, reach, skipSeconds), height),
          now: this.levels.findIndex((l) => l.zoom === zoom) + 1,
        });
      }
    }
    near.sort((a, b) => a.d - b.d);
    const scale = pixelsPerMeter.value / worldScale.value;
    // A gran velocidad el suelo corre varios metros por cuadro: un detalle menor que esto no se alcanza a ver.
    const least = course.speed * this.cfg.motionSeconds;
    for (let blur = this.cfg.blur; ; blur *= BLUR_STEP) {
      let bytes = 0;
      const plan: { k: number; d: number; level: Level }[] = [];
      for (const { k, d, pass, now } of near) {
        // La que ya está se queda mientras no sobre ni falte por mucho: si no, en el borde iría y vendría.
        const lowest = this.levelFor(d * (1 + hysteresis), scale, blur, least);
        const highest = this.levelFor(Math.min(d, pass) * (1 - hysteresis), scale, blur, least);
        const target = now && now >= lowest && now <= highest ? now : this.levelFor(d, scale, blur, least) && this.levelFor(Math.min(d, pass), scale, blur, least);
        if (!target) continue;
        const level = this.levels[target - 1];
        plan.push({ k, d, level });
        bytes += level.bytes;
      }
      if (bytes <= budget) return plan;
    }
  }

  update(focusX: number, focusZ: number, altitude: number, course: Course): void {
    const { nx } = this.manifest.chunks;
    const max = this.cfg.maxMegabytes * 1e6;
    const finest = this.levels[this.levels.length - 1].bytes;
    // Lugar para el cambio: mientras llega la foto nueva, la anterior sigue puesta.
    const plan = this.choose(focusX, focusZ, altitude, max - 2 * finest, course);
    this.keepFiner(plan, max - 2 * finest);
    this.plan = new Map(plan.map(({ k, level }) => [k, level.zoom]));
    for (const k of [...this.streamed.keys()]) if (!this.plan.has(k)) this.release(k);

    let used = 0;
    for (const { zoom } of this.streamed.values()) used += this.bytesOf(zoom);
    for (const zoom of this.loading.values()) used += this.bytesOf(zoom);
    const now = performance.now();
    const todo = plan
      .filter(({ k, level }) => !this.loading.has(k) && this.streamed.get(k)?.zoom !== level.zoom && !(this.retryAt.get(k)! > now))
      .map(({ k, d, level }) => ({ k, d, level, blur: this.texelNow(k) / Math.max(1, d), finer: level.texel < this.texelNow(k) }))
      // Primero lo que más borroso se ve; al final, lo que solo ahorra memoria.
      .sort((a, b) => Number(b.finer) - Number(a.finer) || b.blur - a.blur);
    let full = false;
    for (const { k, d, level, finer } of todo) {
      if (this.loading.size >= this.cfg.concurrency) break;
      // Una peor, para ahorrar memoria, solo con la red libre o si falta lugar para una mejor.
      if (!finer && this.loading.size && !full) break;
      // Las que ahorran memoria siempre tienen lugar: así nunca se traban esperándose.
      if (used + level.bytes > (finer ? max - finest : max)) {
        full ||= finer;
        continue;
      }
      used += level.bytes;
      void this.load(k, k % nx, Math.floor(k / nx), level.zoom, course.seconds(d));
    }
  }

  /** En el plan, deja las fotos más finas de lo que ya hace falta mientras quepan: las del final son las que más lejos quedaron. */
  private keepFiner(plan: { k: number; level: Level }[], budget: number): void {
    let spare = Math.min(this.cfg.spareMegabytes * 1e6, budget - plan.reduce((sum, { level }) => sum + level.bytes, 0));
    for (const item of plan) {
      const has = this.levels.find(({ zoom }) => zoom === this.streamed.get(item.k)?.zoom);
      if (!has || has.texel >= item.level.texel || has.bytes - item.level.bytes > spare) continue;
      spare -= has.bytes - item.level.bytes;
      item.level = has;
    }
  }

  /** ¿Ya está puesta la foto que le toca a cada chunk a menos de `within` m? La que falló no se espera. */
  settled(x: number, z: number, within: number): boolean {
    const { nx } = this.manifest.chunks;
    for (const [k, zoom] of this.plan) {
      if (this.streamed.get(k)?.zoom === zoom || this.retryAt.has(k)) continue;
      if (this.distance(k % nx, Math.floor(k / nx), x, z) < within) return false;
    }
    return true;
  }

  private bytesOf(zoom: number): number {
    return this.levels.find((level) => level.zoom === zoom)!.bytes;
  }

  private release(k: number): void {
    const { nx } = this.manifest.chunks;
    const old = this.streamed.get(k);
    if (!old) return;
    const soft = this.texelNow(k);
    this.streamed.delete(k);
    this.emit(k % nx, Math.floor(k / nx), soft);
    old.image.texture.dispose();
  }

  /** Arma y pone la foto de un chunk; si al terminar ya le toca otro zoom, la suelta. */
  private async load(k: number, i: number, j: number, zoom: number, due: number): Promise<void> {
    // Si cambió el plan mientras bajaba, sirve igual mientras mejore lo que hay.
    const wanted = (): boolean => this.plan.has(k) && (this.plan.get(k) === zoom || this.levels.find((l) => l.zoom === zoom)!.texel < this.texelNow(k));
    this.loading.set(k, zoom);
    const leave = await this.flight.enter('photo', () => due);
    try {
      // Esperando su turno pudo tocarle otro detalle.
      if (!wanted()) return;
      const image = await this.build(i, j, zoom);
      if (wanted()) await this.uploads.textures([image.texture], this.uploads.line('ground photos', due));
      if (!wanted()) {
        image.texture.dispose();
        return;
      }
      const previous = this.streamed.get(k);
      const soft = this.texelNow(k);
      this.streamed.set(k, { zoom, image });
      this.emit(i, j, soft);
      previous?.image.texture.dispose();
      this.retryAt.delete(k);
    } catch (err) {
      this.retryAt.set(k, performance.now() + this.cfg.retrySeconds * 1000);
      console.warn('[imagery] chunk', i, j, err);
    } finally {
      leave();
      this.loading.delete(k);
    }
  }

  private distance(i: number, j: number, x: number, z: number): number {
    const { size, xmin, zmin } = this.manifest.chunks;
    const dx = Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size));
    const dz = Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size));
    return Math.hypot(dx, dz);
  }

  /** Pide al worker la imagen del rectángulo. */
  private compose(zoom: number, { x, y, width, height }: Sheet): Promise<ImageryResult['photo']> {
    const id = this.nextId++;
    const request: ImageryRequest = {
      id,
      template: this.tileTemplate,
      zoom,
      tileSize: this.cfg.tileSize,
      x,
      y,
      width,
      height,
      cacheSize: this.cfg.tileCacheSize,
      format: this.format,
    };
    return new Promise((resolve, reject) => {
      this.pending.set(id, (r) => (r.ok ? resolve(r.photo) : reject(new Error(r.error))));
      this.worker.post(() => [request]);
    });
  }

  private sheet(i: number, j: number, zoom: number): Sheet {
    const { size, xmin, zmin } = this.manifest.chunks;
    const x0 = xmin + i * size;
    const z0 = zmin + j * size;
    const scale = 2 ** zoom * this.cfg.tileSize;
    const toPx = (x: number, z: number): [number, number] => {
      const { lat, lon } = this.geo.toLatLon(x, z);
      const r = (lat * Math.PI) / 180;
      return [((lon + 180) / 360) * scale, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * scale];
    };
    const nw = toPx(x0, z0);
    const ne = toPx(x0 + size, z0);
    const sw = toPx(x0, z0 + size);
    const se = toPx(x0 + size, z0 + size);
    // Solo el rectángulo que cubre el chunk, con margen para que el filtrado y los mipmaps
    // del borde lean imagen real y no se note la costura con el vecino.
    const margin = this.cfg.cropMarginPx;
    const x = Math.floor(Math.min(nw[0], ne[0], sw[0], se[0])) - margin;
    const y = Math.floor(Math.min(nw[1], ne[1], sw[1], se[1])) - margin;
    const align = (length: number): number => Math.ceil(length / BLOCK_ALIGN) * BLOCK_ALIGN;
    const width = align(Math.ceil(Math.max(nw[0], ne[0], sw[0], se[0])) + margin - x);
    const height = align(Math.ceil(Math.max(nw[1], ne[1], sw[1], se[1])) + margin - y);
    return { x, y, width, height, nw, ne, sw };
  }

  private textureOf(photo: ImageryResult['photo']): THREE.Texture {
    if (photo instanceof ImageBitmap) {
      const texture = new THREE.Texture(photo);
      // Un ImageBitmap se sube tal cual (el navegador ignora flipY): la fila 0 queda en v = 0.
      texture.flipY = false;
      // Una vez en la GPU, la copia en RAM ya no hace falta (ni si se descarta antes de subirla).
      texture.onUpdate = () => photo.close();
      texture.addEventListener('dispose', () => photo.close());
      return texture;
    }
    const texture = new THREE.CompressedTexture(
      photo,
      photo[0].width,
      photo[0].height,
      this.format === 'astc' ? THREE.RGBA_ASTC_4x4_Format : THREE.RGBA_BPTC_Format,
      THREE.UnsignedByteType,
    );
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    sendTextureOnce(texture);
    return texture;
  }

  /** Textura del chunk con tiles del zoom pedido y su matriz UV (proyección local -> Web Mercator). */
  private async build(i: number, j: number, zoom: number): Promise<ChunkImage> {
    const sheet = this.sheet(i, j, zoom);
    const texture = this.textureOf(await this.compose(zoom, sheet));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.anisotropy;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    // UV de la imagen en tres esquinas -> transformación afín.
    const { nw, ne, sw } = sheet;
    const cu = (p: [number, number]): number => (p[0] - sheet.x) / sheet.width;
    const cv = (p: [number, number]): number => (p[1] - sheet.y) / sheet.height;
    const matrix = new THREE.Matrix3(
      cu(ne) - cu(nw),
      cu(nw) - cu(sw),
      cu(sw),
      cv(ne) - cv(nw),
      cv(nw) - cv(sw),
      cv(sw),
      0,
      0,
      1,
    );
    return { texture, matrix };
  }

  get stats(): { photos: number; loading: number; bytes: number } {
    let bytes = 0;
    for (const { zoom } of this.streamed.values()) bytes += this.bytesOf(zoom);
    return { photos: this.streamed.size, loading: this.loading.size, bytes };
  }
}
