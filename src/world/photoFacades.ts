import * as THREE from 'three/webgpu';
import type { Course } from '../core/course';
import type { GeoFrame } from '../core/geo';
import type { GameConfig } from '../core/types';
import { createPhotoFacadeMaterial } from '../render/photoFacade';
import { reliefView } from '../render/shading/relief';
import type { Uploads } from '../render/uploads';
import { type PhotoPiece, buildPhotoWalls } from './relief/photo';
import type { BuildingIndex } from './buildings';
import type { BuildingStyle } from './buildingWorker';

/** Un edificio con lo que se midió en las fotos: un punto dentro de su huella, su alto y el color de sus muros. */
interface MeasuredBuilding {
  id: string;
  at: number[];
  height: number;
  color: string;
  /** Alto del portal (m sobre la vereda), si se ve en la foto. */
  portal?: number;
}

/** Una fachada: sus extremos (lat/lon, de izquierda a derecha vista desde la calle), alturas sobre la vereda y su sitio en el atlas. */
interface PhotoFacade {
  id: string;
  building: string;
  from: number[];
  to: number[];
  bottom: number;
  top: number;
  /** u0, v0 (abajo a la izquierda), u1, v1 (arriba a la derecha). */
  uv: number[];
  relief?: PhotoPiece[];
}

/** Crédito de las fotos de una zona, para la pausa → CRÉDITOS. */
export interface PhotoCredit {
  text: string;
  license: { name: string; url: string };
  /** Lista de fotos usadas (autor, fecha y link a cada una) y qué se les hizo. */
  manifest: string;
  source: { name: string; url: string; logo: string };
}

/**
 * config/facades/<zona>.json: lo escribe pack.py (skill model-place, references/facades.md) con las
 * fachadas que pasaron la revisión. El atlas y su licencia van aparte, en public/facades/<zona>/.
 */
interface FacadeZone {
  name: string;
  atlas: Record<string, string>;
  credit: PhotoCredit;
  buildings: MeasuredBuilding[];
  facades: PhotoFacade[];
}

const FILES = import.meta.glob<FacadeZone>('../../config/facades/*.json', { eager: true, import: 'default' });

type Config = GameConfig['facades'];

interface Placed extends PhotoFacade {
  a: { x: number; z: number };
  b: { x: number; z: number };
  /** Un punto dentro de la huella de su edificio. */
  inside: { x: number; z: number };
}

/** Una zona en el mundo: dónde está, y su malla mientras el jugador anda cerca. */
class Zone {
  readonly facades: Placed[];
  readonly center: { x: number; z: number };
  readonly radius: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> | null = null;
  map: THREE.Texture | null = null;
  textureBytes = 0;
  loading: Promise<void> | null = null;
  /** La textura no se pudo bajar: se reintenta la próxima vez que el jugador vuelva. */
  failed = false;
  /** Qué edificios tenía la malla (cambia cuando se carga o se va un chunk). */
  key = '';

  constructor(
    readonly data: FacadeZone,
    geo: GeoFrame,
  ) {
    const at = new Map(data.buildings.map((b) => [b.id, geo.toLocal(b.at[0], b.at[1])]));
    this.facades = data.facades.map((f) => ({
      ...f,
      a: geo.toLocal(f.from[0], f.from[1]),
      b: geo.toLocal(f.to[0], f.to[1]),
      inside: at.get(f.building)!,
    }));
    const box = new THREE.Box2();
    for (const f of this.facades) for (const p of [f.a, f.b]) box.expandByPoint(new THREE.Vector2(p.x, p.z));
    const c = box.getCenter(new THREE.Vector2());
    this.center = { x: c.x, z: c.y };
    this.radius = box.getSize(new THREE.Vector2()).length() / 2;
  }
}

/**
 * Fachadas con la foto real de la calle: un rectángulo con foto delante del muro de cada edificio,
 * del portal hacia arriba (la planta baja sigue siendo el portal en 3D del juego). Todas las de una
 * zona son una sola malla y una sola textura (un dibujo), que se baja al acercarse y se suelta al
 * alejarse; de lejos queda el edificio del juego, con el alto y el color medidos en las fotos.
 */
export class PhotoFacades {
  readonly group = new THREE.Group();
  private readonly zones: Zone[];

  constructor(
    geo: GeoFrame,
    private readonly index: BuildingIndex,
    private readonly cfg: Config,
    private readonly maxAnisotropy: number,
    private readonly uploads: Uploads,
    /** De cuánto más abajo que la vereda arranca el pie de un edificio (m). */
    private readonly sink: number,
    /** Con volumen, o la foto plana sobre el muro. */
    private readonly relief: boolean,
    /** Compila el material antes de mostrarla (sin tirones). */
    private readonly prepare: (mesh: THREE.Mesh) => Promise<unknown>,
  ) {
    this.group.name = 'photo-facades';
    this.zones = cfg.enabled ? Object.values(FILES).map((data) => new Zone(data, geo)) : [];
  }

  /** Alto y color medidos de los edificios con foto, para el worker de edificios (marco local). */
  static measured(cfg: Config, geo: GeoFrame): BuildingStyle['measured'] {
    if (!cfg.enabled) return [];
    return Object.values(FILES).flatMap((zone) =>
      zone.buildings.map((b) => ({ ...geo.toLocal(b.at[0], b.at[1]), height: b.height, color: b.color, portal: b.portal })),
    );
  }

  /** Los muros que cubre una foto, para que el edificio no ponga ahí sus propias ventanas. */
  static walls(cfg: Config, geo: GeoFrame): { ax: number; az: number; bx: number; bz: number }[] {
    if (!cfg.enabled) return [];
    return Object.values(FILES).flatMap((zone) =>
      zone.facades.map((f) => {
        const a = geo.toLocal(f.from[0], f.from[1]);
        const b = geo.toLocal(f.to[0], f.to[1]);
        return { ax: a.x, az: a.z, bx: b.x, bz: b.z };
      }),
    );
  }

  static credits(cfg: Config): PhotoCredit[] {
    return cfg.enabled ? Object.values(FILES).map((zone) => zone.credit) : [];
  }

  /** ¿Están puestas las de las zonas cercanas? La que no se pudo bajar no se espera. */
  get settled(): boolean {
    return this.zones.every((zone) => !zone.loading);
  }

  /** Decide qué zonas cargar o soltar según el jugador, y rehace las mallas si cambiaron los edificios. */
  update(x: number, z: number, course: Course): void {
    const { radius, hysteresis } = this.cfg;
    for (const zone of this.zones) {
      const d = course.toCircle(zone.center.x, zone.center.z, zone.radius, x, z, radius);
      if (d > radius + hysteresis) {
        this.unload(zone);
        zone.failed = false;
      } else if (zone.mesh) void this.refresh(zone, zone.mesh);
      else if (d <= radius && !zone.failed) zone.loading ??= this.load(zone).finally(() => (zone.loading = null));
    }
  }

  private async load(zone: Zone): Promise<void> {
    const file = zone.data.atlas[this.cfg.atlas];
    try {
      if (!file) throw new Error(`config/facades/${zone.data.name}.json no tiene el atlas "${this.cfg.atlas}"`);
      // Decodificada fuera del hilo principal: como imagen de la página se decodifica al subirla y traba.
      const bitmap = await new THREE.ImageBitmapLoader()
        .setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none' })
        .loadAsync(new URL(file, document.baseURI).href);
      const map = new THREE.Texture(bitmap);
      // Con mipmaps; el tamaño se pierde al soltar la copia en RAM.
      zone.textureBytes = Math.round((bitmap.width * bitmap.height * 4 * 4) / 3);
      map.flipY = false;
      map.needsUpdate = true;
      map.onUpdate = () => bitmap.close();
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = Math.min(this.cfg.anisotropy, this.maxAnisotropy);
      zone.map = map;
      const material = createPhotoFacadeMaterial(this.cfg, map);
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
      mesh.name = `photo-facades-${zone.data.name}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      await Promise.all([this.refresh(zone, mesh), this.uploads.textures([map])]);
      await this.prepare(mesh);
      zone.mesh = mesh;
      this.group.add(mesh);
      reliefView.uPhotos.value = 1;
    } catch (err) {
      zone.failed = true;
      console.warn('[facades]', file, err);
    }
  }

  private unload(zone: Zone): void {
    if (!zone.mesh) return;
    zone.mesh.removeFromParent();
    reliefView.uPhotos.value = 0;
    zone.mesh.geometry.dispose();
    zone.map?.dispose();
    zone.mesh.material.dispose();
    zone.mesh = null;
    zone.map = null;
    zone.key = '';
  }

  /** La malla con las fachadas cuyo edificio está cargado, apoyadas en su pie. */
  private async refresh(zone: Zone, mesh: THREE.Mesh): Promise<void> {
    const shown = zone.facades.flatMap((f) => {
      const record = this.index.at(f.inside.x, f.inside.z);
      return record ? [{ f, y: record.y0 + this.sink }] : [];
    });
    const key = shown.map(({ f, y }) => `${f.id}:${y}`).join();
    if (key === zone.key && zone.mesh) return;
    zone.key = key;
    const geometry = await this.uploads.run(() =>
      buildPhotoWalls(
        shown.map(({ f, y }, k) => ({ ...f, relief: this.relief ? (f.relief ?? []) : [], ground: y, seed: k + 1 })),
        this.cfg.offset,
      ),
    );
    // Mientras esperaba su turno pudo cambiar otra vez.
    if (zone.key !== key) {
      geometry.dispose();
      return;
    }
    mesh.geometry.dispose();
    mesh.geometry = geometry;
  }

  /** Para el banco de pruebas: fachadas a la vista y memoria de la textura (bytes, con mipmaps). */
  get stats(): { facades: number; draws: number; textureBytes: number } {
    const out = { facades: 0, draws: 0, textureBytes: 0 };
    for (const zone of this.zones) {
      if (!zone.mesh) continue;
      out.facades += zone.key.split(',').length;
      out.draws++;
      out.textureBytes += zone.textureBytes;
    }
    return out;
  }
}
