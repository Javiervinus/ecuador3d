import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { download } from '../core/retry';
import type { GameConfig, WorldManifest } from '../core/types';
import { type PhotoRect, WaterMaterial } from '../render/waterMaterial';
import type { BuildingRecord } from './buildings';
import type { Point } from './grounds/format';
import type { Heightmap } from './heightmap';
import { Hyacinths } from './hyacinth';
import { type LakeFile, Lakes } from './lakes';
import { waterLine } from '../render/shading/waterLine';
import { ShoreHeights } from './shoreHeights';
import { hyacinthRafts, noiseMap, rippleMap, riverBed } from './waterMaps';

/**
 * Río Guayas, Daule, Babahoyo y esteros a partir de los polígonos de Overture (paso `water`).
 * Cada polígono dice si es río de agua dulce (`fresh`): ahí flotan los lechuguines.
 */
export class Water {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, WaterMaterial>;
  private readonly hyacinths: Hyacinths;
  private shore: ShoreHeights | null = null;

  private constructor(
    geometry: THREE.BufferGeometry,
    material: WaterMaterial,
    private readonly cfg: GameConfig['water'],
    private readonly waterLevel: number,
    /** Polígonos del agua (anillos [x, z, …] en el marco local): también los dibuja el mapa del HUD. */
    readonly polygons: number[][][],
    /** Los de agua dulce. */
    private readonly fresh: number[][][],
    /** Los lagos que tienen su propio nivel. */
    private readonly lakes: Lakes,
  ) {
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'water';
    this.mesh.receiveShadow = true;
    waterLine.value = waterLevel + cfg.offset;
    const rafts = hyacinthRafts(cfg.hyacinth, cfg.flow);
    this.hyacinths = Hyacinths.create(rafts.plants, cfg, material.time, waterLevel + cfg.offset);
    this.setMaps({ waterRipples: rippleMap(cfg.waves), waterNoise: noiseMap(cfg.noise), waterRafts: rafts.cover });
    this.group.name = 'river';
    this.group.add(this.mesh, this.hyacinths.mesh);
  }

  /** Las texturas que lee el agua: los reflejos de las luces se rompen en las mismas olas. */
  get maps(): Record<string, unknown> {
    const { waterRipples, waterNoise } = this.mesh.material.userData;
    return { waterRipples, waterNoise };
  }

  private setMaps(maps: Record<string, unknown>): void {
    for (const material of [this.mesh.material, this.hyacinths.material]) for (const [name, value] of Object.entries(maps)) material.setData(name, value);
  }

  /** Hasta dónde llega el agua en un punto: el lago que haya ahí o el nivel del río. */
  levelAt(x: number, z: number): number {
    return Math.max(this.lakes.at(x, z), this.waterLevel);
  }

  /** El fondo del río (color y espuma de la orilla) y lo que se levanta del agua, que los lechuguines rodean. */
  setBed(heightmap: Heightmap, obstacles: readonly { x: number; z: number; r: number }[]): void {
    const { texture, origin, spacing } = riverBed(heightmap, this.waterLevel, this.lakes, this.fresh, obstacles, this.cfg.hyacinth.clearance, this.cfg.bedEvery);
    this.shore = new ShoreHeights(heightmap, this.waterLevel, this.lakes, this.cfg.reflection);
    this.mesh.material.setData('waterShore', this.shore.texture);
    this.mesh.material.setData('waterShoreRect', this.shore.rect);
    const { width, height } = texture.image;
    this.setMaps({
      waterBed: texture,
      waterBedRect: new THREE.Vector4(origin.x - spacing / 2, origin.y - spacing / 2, 1 / (width * spacing), 1 / (height * spacing)),
    });
  }

  static async load(baseUrl: string, manifest: WorldManifest, cfg: GameConfig['water'], river: readonly (readonly Point[])[]): Promise<Water> {
    const res = await download(new URL(manifest.water.url, baseUrl));
    const data = (await res.json()) as { polygons: number[][][]; fresh?: number[]; lakes?: LakeFile[]; shores?: { fresh: number; outline: number[][][] }[] };
    // Lo que se dibuja: el agua de cada clase hasta debajo de sus orillas, y el río que falta en los datos delante de las zonas con suelo propio.
    const drawn = data.shores ? [0, 1].map((kind) => data.shores!.filter(({ fresh }) => fresh === kind).flatMap(({ outline }) => outline)) : null;
    for (const ring of river) {
      drawn?.[1].push([ring.flat()]);
      data.polygons.push([ring.flat()]);
      (data.fresh ??= [])[data.polygons.length - 1] = 1;
    }
    const toPoints = (ring: number[]): THREE.Vector2[] => {
      const pts: THREE.Vector2[] = [];
      // Shape vive en XY; al rotar -90° en X, (x, y) pasa a (x, -y) en z, por eso se niega z.
      for (let k = 0; k < ring.length; k += 2) pts.push(new THREE.Vector2(ring[k], -ring[k + 1]));
      return pts;
    };
    // Una geometría por clase de agua y una por lago, con su marca por vértice, y después una sola malla.
    const parts: THREE.BufferGeometry[] = [];
    const add = (polygons: number[][][], kind: number, height: number): void => {
      if (!polygons.length) return;
      const part = new THREE.ShapeGeometry(
        polygons.map(([outer, ...holes]) => {
          const shape = new THREE.Shape(toPoints(outer));
          shape.holes = holes.map((hole) => new THREE.Path(toPoints(hole)));
          return shape;
        }),
      );
      part.deleteAttribute('uv');
      part.setAttribute('aFresh', new THREE.BufferAttribute(new Float32Array(part.getAttribute('position').count).fill(kind), 1));
      // Todavía en el plano XY: al rotarla, z pasa a ser la altura.
      part.translate(0, 0, height);
      parts.push(part);
    };
    const lakes = data.lakes ?? [];
    const own = new Set(lakes.map((lake) => lake.polygon));
    for (const kind of [0, 1]) add(drawn?.[kind] ?? data.polygons.filter((_, k) => !own.has(k) && (data.fresh?.[k] ?? 0) === kind), kind, 0);
    for (const { outline, level } of lakes) add(outline, 0, level - manifest.waterLevel);
    const geometry = mergeGeometries(parts);
    if (!geometry) throw new Error('No se pudo armar el agua');
    for (const part of parts) part.dispose();
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, manifest.waterLevel + cfg.offset, 0);
    geometry.computeBoundingSphere();
    return new Water(
      geometry,
      new WaterMaterial(cfg),
      cfg,
      manifest.waterLevel,
      data.polygons,
      data.polygons.filter((_, k) => data.fresh?.[k]),
      new Lakes(lakes),
    );
  }

  /** Edificios que se cargan: el agua los refleja. */
  addBuildings(records: readonly BuildingRecord[]): void {
    this.shore?.add(records);
  }

  /** Color del agua desde la foto satelital general (sedimento y canales reales). */
  setPhoto(texture: THREE.Texture, rect: PhotoRect): void {
    this.mesh.material.setPhoto(texture, rect);
  }

  update(time: number, camera: THREE.Camera): void {
    this.shore?.update(time - this.mesh.material.time.value);
    this.mesh.material.time.value = time;
    this.hyacinths.update(time, camera.position, this.waterLevel + this.cfg.offset);
  }
}
