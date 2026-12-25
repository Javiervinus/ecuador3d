import * as THREE from 'three/webgpu';
import type { Course } from '../core/course';
import type { InFlight } from '../core/inFlight';
import type { GameConfig, WorldManifest } from '../core/types';
import { lighting } from '../render/lightingUniforms';
import type { Uploads } from '../render/uploads';

type SkyConfig = GameConfig['render']['lighting']['skyOcclusion'];
type Listener = (i: number, j: number, texture: THREE.Texture) => void;

/**
 * Oclusión ambiental precalculada (pipeline → paso `ao`): por chunk, una imagen con el cielo
 * que ve el suelo en cada punto (R: entre edificios y relieve, G: contando además las copas de
 * los árboles) y la altura de lo que tapa el horizonte (B, en `heightUnit` m). Las calles
 * angostas entre edificios altos reciben menos luz del cielo; las fachadas, menos abajo que
 * arriba. Se carga alrededor del jugador; los chunks sin imagen están a cielo abierto.
 */
export class SkyOcclusion {
  /** Cielo abierto: la textura de los chunks sin imagen o todavía sin cargar. */
  readonly open: THREE.DataTexture;
  private readonly available = new Set<number>();
  private readonly loaded = new Map<number, THREE.Texture>();
  private readonly loading = new Set<number>();
  private readonly listeners = new Set<Listener>();
  private readonly loader = new THREE.ImageBitmapLoader();
  /** Si ya se puede soltar un tramo, visto desde donde está el jugador. */
  private past: (i: number, j: number) => boolean = () => false;
  /** En cuántos segundos hace falta un tramo. */
  private dueOf: (i: number, j: number) => number = () => 0;

  constructor(
    private readonly baseUrl: string,
    private readonly manifest: WorldManifest,
    private readonly cfg: SkyConfig,
    private readonly uploads: Uploads,
    private readonly flight: InFlight,
  ) {
    this.open = new THREE.DataTexture(new Uint8Array([255, 255, 0, 255]), 1, 1);
    // Con el mismo filtro que las de los chunks: el shader depende de él y se compila con cualquiera de las dos.
    this.open.minFilter = THREE.LinearFilter;
    this.open.magFilter = THREE.LinearFilter;
    this.open.needsUpdate = true;
    for (const [i, j] of manifest.ao?.chunks ?? []) this.available.add(this.key(i, j));
    // Son datos, no color: sin conversiones al decodificar.
    this.loader.setOptions({ imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    lighting.uSkyLook.value.set(cfg.canopyOpacity, cfg.ambient, cfg.photo, cfg.specular);
    const f = cfg.facade;
    // El canal B llega normalizado (0…1): metros = B · 255 · heightUnit.
    lighting.uSkyFacade.value.set(f.frontOffset, f.gain, f.min, 255 * (manifest.ao?.heightUnit ?? 0));
  }

  private key(i: number, j: number): number {
    return j * this.manifest.chunks.nx + i;
  }

  onChange(listener: Listener): void {
    this.listeners.add(listener);
  }

  current(i: number, j: number): THREE.Texture {
    return this.loaded.get(this.key(i, j)) ?? this.open;
  }

  /** ¿Están puestas las de todos los chunks a menos de `within` m? La que falló no se espera. */
  settled(x: number, z: number, within: number): boolean {
    const { size, nx, xmin, zmin } = this.manifest.chunks;
    for (const k of this.available) {
      if (this.loaded.has(k)) continue;
      const x0 = xmin + (k % nx) * size;
      const z0 = zmin + Math.floor(k / nx) * size;
      if (Math.hypot(Math.max(x0 - x, 0, x - x0 - size), Math.max(z0 - z, 0, z - z0 - size)) < within) return false;
    }
    return true;
  }

  private emit(i: number, j: number): void {
    const texture = this.current(i, j);
    for (const fn of this.listeners) fn(i, j, texture);
  }

  /** Carga los chunks cercanos (los que antes hagan falta primero) y libera los lejanos. */
  update(focusX: number, focusZ: number, course: Course): void {
    const info = this.manifest.ao;
    if (!info) return;
    const { chunks } = this.manifest;
    const { size, nx, nz, xmin, zmin } = chunks;
    const { radius, hysteresis } = this.cfg;
    const metres = (i: number, j: number): number => course.toTile(chunks, i, j, focusX, focusZ, radius);
    this.past = (i, j) => metres(i, j) > radius + hysteresis;
    this.dueOf = (i, j) => course.seconds(metres(i, j));
    for (const [k, texture] of this.loaded) {
      const i = k % nx;
      const j = Math.floor(k / nx);
      if (this.past(i, j)) {
        this.loaded.delete(k);
        this.emit(i, j);
        texture.dispose();
      }
    }
    const r = course.span(radius);
    const wanted: { i: number; j: number; d: number }[] = [];
    const i0 = Math.max(0, Math.floor((focusX - r - xmin) / size));
    const i1 = Math.min(nx - 1, Math.floor((focusX + r - xmin) / size));
    const j0 = Math.max(0, Math.floor((focusZ - r - zmin) / size));
    const j1 = Math.min(nz - 1, Math.floor((focusZ + r - zmin) / size));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = this.key(i, j);
        if (!this.available.has(k) || this.loaded.has(k) || this.loading.has(k)) continue;
        const d = metres(i, j);
        if (d <= radius) wanted.push({ i, j, d });
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    const free = this.cfg.concurrency - this.loading.size;
    for (const w of wanted.slice(0, Math.max(0, free))) void this.load(w.i, w.j);
  }

  private async load(i: number, j: number): Promise<void> {
    const info = this.manifest.ao;
    if (!info) return;
    const k = this.key(i, j);
    this.loading.add(k);
    const leave = await this.flight.enter('sky', () => this.dueOf(i, j));
    try {
      // Esperando su turno pudo quedar atrás.
      if (this.past(i, j)) return;
      const url = new URL(info.url.replace('{i}', String(i)).replace('{j}', String(j)), this.baseUrl).href;
      const bitmap = await this.loader.loadAsync(url);
      if (this.past(i, j)) {
        bitmap.close();
        return;
      }
      const texture = new THREE.Texture(bitmap);
      texture.flipY = false;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      await this.uploads.textures([texture], this.uploads.line('sky maps', this.dueOf(i, j)));
      // Ya está en la tarjeta: la foto descomprimida sobra.
      bitmap.close();
      this.loaded.set(k, texture);
      this.emit(i, j);
    } catch (err) {
      console.warn('[ao] chunk', i, j, err);
      this.available.delete(k);
    } finally {
      leave();
      this.loading.delete(k);
    }
  }
}
