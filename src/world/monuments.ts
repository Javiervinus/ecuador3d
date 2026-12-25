import * as THREE from 'three/webgpu';
import type { StandingPlace } from './pedestrians';
import { InstancedMesh } from '../render/three/instancing';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { GeoFrame } from '../core/geo';
import type { Steps, Task } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import { beamGeometry, beamMaterial } from '../render/beamMaterial';
import { Halos } from '../render/halos';
import { type Finish, type Leds, createMonumentMaterial, ledColor } from '../render/monumentMaterial';
import { nightLight } from '../render/nightLight';
import { discard } from '../render/discard';
import { markStill } from '../render/three/observer';
import { SignAtlas } from '../render/signAtlas';
import { batchSteps } from '../render/stillBatch';
import { shared, tsl } from '../render/tsl';
import type { Pass } from '../vehicles/passage';
import type { Solids } from '../vehicles/solids';
import type { DeckHit } from './bridges';
import type { BuildingRecord } from './buildings';
import type { Heightmap } from './heightmap';
import { NO_GLOW, Parts, colorsOf, dropSpares, glowOf, place, plan, strut } from './monumentParts';
import type { ExtraSpots } from './parkedCars';
import { type Hemicycle, buildHemicycle } from './hemicycle';
import { type Palace, PalaceBuilder } from './palace';
import type { Place, PlaceKit, PlaceSite, PlaceType } from './placeKit';
import { type Church, ChurchBuilder } from './church';
import type { Bronzes } from './bronzes';
import { ColumnBuilder, type VictoryColumn } from './column';
import { type Park, ParkBuilder } from './park';
import { type Street, StreetBuilder, lotKit, streetFile } from './street';
import { type MonumentConfig, fileOf, placesOf, typeOf } from './places/list';
import { type Frame, MONUMENT_CHUNK, PlacesPhysics, type Site, toWorld } from './places/physics';
import { clearedTest, clearings, exclusions, footbridges, fromBridges, lanterns, signFaces } from './places/city';
import type { FerrisWheel } from './ferrisWheel';
import type { Lighthouse } from './lighthouse';

type MonumentsConfig = GameConfig['monuments'];
type FogConfig = GameConfig['render']['fog'];

const TAU = Math.PI * 2;
const nothing = (): void => {};
/** Deja en la lista solo lo que cumple. */
const keepOnly = <T>(list: T[], stays: (item: T) => boolean): void => void list.splice(0, list.length, ...list.filter(stays));
const frameOf = ({ position, rotation }: THREE.Object3D): Frame => ({ x: position.x, z: position.z, turn: rotation.y });
const sphereOf = (o: THREE.Object3D): THREE.Sphere => new THREE.Box3().setFromObject(o).getBoundingSphere(new THREE.Sphere());

export { MONUMENT_CHUNK };

/** Lo que se ve de cerca o de lejos según la distancia (en planta) de la cámara a un centro. */
interface LodGroup {
  x: number;
  z: number;
  /** De qué lugar es, si ese lugar se quita al alejarse. */
  root?: THREE.Object3D;
  items: { object: THREE.Object3D; distance: number; near: boolean; perched?: boolean }[];
}

interface Wheel {
  rotor: THREE.Group;
  cabins: THREE.InstancedMesh;
  radius: number;
  hub: number;
  hang: number;
  speed: number;
  angle: number;
  /** Sus LED: la config, el radio del aro donde van y los colores de la paleta. */
  lights: FerrisWheel['lights'];
  rim: number;
  palette: THREE.Color[];
}

interface Clock {
  hands: THREE.InstancedMesh;
  faces: readonly THREE.Matrix4[];
  /** Ancho y largo (m) de cada aguja. */
  hour: number[];
  minute: number[];
  thickness: number;
  shown: number;
}

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Arco de herradura (morisco) de ancho w y alto total h en el plano x-y, con la base en y = 0:
 * con `bulge` > 1 el arco pasa de la media circunferencia y se cierra antes de las jambas.
 */
function horseshoe(w: number, h: number, bulge: number, segments: number): THREE.ShapeGeometry {
  const R = (w / 2) * bulge;
  const drop = Math.sqrt(R * R - (w * w) / 4);
  const center = h - R;
  const beta = Math.atan2(drop, w / 2);
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(-w / 2, center - drop);
  shape.absarc(0, center, R, Math.PI + beta, -beta, true);
  shape.lineTo(w / 2, 0);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, segments);
}

/**
 * Una de las `count` franjas en espiral (la `k`) sobre un tronco de cono (radio r0 abajo, r1
 * arriba, alto h) que dan `turns` vueltas: cada franja es su propia malla (bordes exactos).
 */
function helixStripe(r0: number, r1: number, h: number, count: number, turns: number, k: number, across: number, along: number): THREE.BufferGeometry {
  const width = TAU / count;
  const slope = (r0 - r1) / h;
  const len = Math.hypot(1, slope);
  const positions: number[] = [];
  const normals: number[] = [];
  for (let j = 0; j <= along; j++) {
    const v = j / along;
    const r = r0 + (r1 - r0) * v;
    for (let i = 0; i <= across; i++) {
      const theta = (k + i / across) * width + TAU * turns * v;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      positions.push(r * c, v * h, r * s);
      normals.push(c / len, slope / len, s / len);
    }
  }
  const index: number[] = [];
  const row = across + 1;
  for (let j = 0; j < along; j++) {
    for (let i = 0; i < across; i++) {
      const a = j * row + i;
      const c = a + row;
      // Hacia afuera: (a, c, b) y (b, c, d).
      index.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setIndex(index);
  return g;
}

/**
 * Lugares icónicos en 3D (config/game.json → monuments), armados con primitivas a sus medidas
 * reales:
 * - La Perla, la noria de 57 m del Malecón 2000 sobre su plataforma en el río: una vuelta cada
 *   ~12 min con sus 36 cabinas siempre derechas, y de noche ondas de colores en sus LED;
 * - el Faro del cerro Santa Ana, con sus franjas celestes y blancas en espiral y los haces que
 *   giran de noche;
 * - con su propio builder: el Palacio Municipal (world/palace.ts), la avenida 9 de Octubre con sus
 *   fachadas y su mobiliario (world/street.ts), la iglesia de San Francisco y su plaza
 *   (world/church.ts), la Columna de los Próceres (world/column.ts), el Parque Centenario
 *   (world/park.ts) y el Hemiciclo de La Rotonda (world/hemicycle.ts).
 * Donde un monumento ocupa la huella de un edificio de los datos, ese edificio no se dibuja
 * (`exclusions`, o los polígonos `clear` de las calles y lugares modelados); sus pisos y
 * obstáculos entran en la física (`deckAt`, `wallTop`).
 */
export class Monuments {
  static readonly exclusions = exclusions;
  static readonly clearings = clearings;
  static readonly clearedTest = clearedTest;
  static readonly footbridges = footbridges;
  static readonly fromBridges = fromBridges;
  static readonly lanterns = lanterns;
  readonly group = new THREE.Group();
  private readonly physics: PlacesPhysics;
  /** La esfera que envuelve a cada monumento entero (ver `cull`). */
  private readonly extents: { root: THREE.Object3D; sphere: THREE.Sphere }[] = [];
  private readonly wheels: Wheel[] = [];
  private readonly clocks: Clock[] = [];
  private rotonda: THREE.Object3D | null = null;
  private readonly beams: { mesh: THREE.Mesh; speed: number }[] = [];
  private readonly leds: Halos[] = [];
  /** Cómo sube a la tarjeta lo que se acaba de armar, de a poco (render/uploads.ts). */
  upload: ((root: THREE.Object3D) => Promise<unknown>) | null = null;
  private readonly time = shared(0);
  /** Píxeles por metro a 1 m de la cámara (tamaño de los LED en pantalla). */
  readonly material: THREE.MeshStandardMaterial;
  private readonly list: readonly MonumentConfig[];
  /** Lo que se ve de las calles y los lugares que se arman al acercarse: hasta entonces solo está su física. */
  readonly unseen: Task[] = [];
  /** Piezas que solo se ven de cerca o solo de lejos, por monumento (distancia a su centro). */
  private readonly lod: LodGroup[] = [];
  /** Ya se ven las plantas: puede verse lo que va encima de ellas. */
  planted = false;
  /** ¿Cae (x, z) en un despeje de una calle o un lugar modelado? (sin árboles de los datos). */
  readonly cleared: (x: number, z: number) => boolean;
  /** Árboles de las veredas de las calles modeladas, como los de los datos (ver `streetTrees`). */
  private readonly treeData: number[] = [];
  /** Los asientos de las bancas, para la gente. */
  readonly seats: StandingPlace[] = [];
  /** Palmeras de los retiros de las calles modeladas (ver `streetPalms`). */
  private readonly palmData: number[][] = [];
  /** Autos estacionados en los retiros y carriles de las calles modeladas (ver `parkingSpots`). */
  private readonly spots: { x: number; z: number; heading: number; seed: number; lift: number }[] = [];
  /** Los letreros de las calles modeladas y de los lugares, en un atlas (render/signAtlas.ts). */
  private readonly signAtlas: SignAtlas;
  /** Materiales con otro acabado de los lugares de config/sites/ (ver `finish`). */
  private readonly finishes = new Map<string, THREE.MeshStandardMaterial>();

  constructor(
    private readonly cfg: MonumentsConfig,
    geo: GeoFrame,
    private readonly heightmap: Heightmap,
    private readonly waterLevel: number,
    private readonly fog: FogConfig,
  ) {
    this.group.name = 'monuments';
    this.physics = new PlacesPhysics(cfg, heightmap);
    this.signAtlas = new SignAtlas(signFaces(cfg), cfg.signs);
    this.material = createMonumentMaterial(cfg, {}, this.signAtlas.texture);
    this.cleared = clearedTest(cfg, geo);
    // Asignarla a los tipos de arriba valida la config al compilar.
    this.list = placesOf(cfg);
    for (const m of this.list) {
      const at = geo.toLocal(m.lat, m.lon);
      const root = new THREE.Group();
      root.name = m.id;
      root.position.set(at.x, 0, at.z);
      // El eje x local apunta al rumbo: (sen θ, −cos θ) en (x = este, z = sur).
      root.rotation.y = Math.PI / 2 - THREE.MathUtils.degToRad(m.headingDeg ?? 0);
      const site = this.physics.site(at.x, at.z);
      switch (m.type) {
        case 'ferrisWheel':
          this.ferrisWheel(root, site, m as FerrisWheel);
          break;
        case 'hemicycle':
          this.hemicycle(root, site, m as Hemicycle);
          break;
        case 'lighthouse':
          this.lighthouse(root, site, m as Lighthouse);
          break;
        case 'palace':
          this.palace(root, site, m as Palace);
          break;
        case 'church':
          this.church(root, site, m as Church);
          break;
        case 'column':
          this.column(root, site, m as VictoryColumn);
          break;
        case 'park':
          this.park(root, site, m as Park);
          break;
        case 'street':
          this.street(root, m as Street);
          break;
        default: {
          const type = typeOf(m);
          if (!type) throw new Error(`Monumento de tipo desconocido en config/game.json → monuments: ${m.type}`);
          this.place(root, site, m as Place, type);
        }
      }
      this.physics.add(site);
      this.group.add(root);
    }
    this.group.updateMatrixWorld(true);
    this.settle();
    for (const root of this.group.children) {
      // Vacío hasta que se arme: que no se dibuje a medias.
      root.visible = root.children.length > 0;
      if (root.visible) this.extents.push({ root, sphere: sphereOf(root) });
    }
  }

  /** Solo giran las ruedas y los haces: a las demás piezas no hace falta repasarlas en cada cuadro. */
  private settle(): void {
    const { group } = this;
    const turning = [...this.wheels.map((w) => w.rotor), ...this.beams.map((b) => b.mesh)];
    markStill(group);
    for (const part of turning) part.traverse((o) => Object.assign(o, { static: false, matrixAutoUpdate: true }));
    const updateAll = group.updateMatrixWorld.bind(group);
    group.updateMatrixWorld = (force) => {
      if (force) updateAll(force);
      else for (const part of turning) part.updateMatrixWorld();
    };
  }

  /**
   * Árboles de las veredas de las calles modeladas, en el formato de un chunk de árboles del
   * mundo (x, y, z, alto, radio y color sRGB de la foto por árbol; world/trees.ts → addFixed).
   */
  get streetTrees(): Float32Array {
    return Float32Array.from(this.treeData);
  }

  /** Palmeras de los retiros de las calles modeladas: x, z, y (pie), alto y semilla (world/palms.ts). */
  get streetPalms(): number[][] {
    return this.palmData;
  }

  /** Autos estacionados en los retiros y carriles de las calles modeladas (world/parkedCars.ts). */
  get parkingSpots(): ExtraSpots {
    return {
      x: Float32Array.from(this.spots, (p) => p.x),
      z: Float32Array.from(this.spots, (p) => p.z),
      heading: Float32Array.from(this.spots, (p) => p.heading),
      seed: Uint8Array.from(this.spots, (p) => p.seed),
      lift: Float32Array.from(this.spots, (p) => p.lift),
    };
  }

  /** Suelo bajo un círculo de radio `radius`: el más alto (donde se asienta) y el más bajo (hasta donde baja). */
  private ground(root: THREE.Object3D, radius: number): { top: number; bottom: number } {
    const { rings, angles } = this.cfg.ground;
    let top = this.heightmap.sample(root.position.x, root.position.z);
    let bottom = top;
    for (let i = 1; i <= rings; i++) {
      const r = (radius * i) / rings;
      for (let k = 0; k < angles; k++) {
        const a = (k / angles) * TAU;
        const h = this.heightmap.sample(root.position.x + r * Math.cos(a), root.position.z + r * Math.sin(a));
        top = Math.max(top, h);
        bottom = Math.min(bottom, h);
      }
    }
    return { top, bottom };
  }

  private mesh(geometry: THREE.BufferGeometry, parent: THREE.Object3D, material = this.material): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  /**
   * El Palacio Municipal (world/palace.ts): se arma con sus propios vidrios y la bóveda del pasaje;
   * sus macizos entran como edificios y el detalle fino se esconde de lejos.
   */
  private palace(root: THREE.Group, site: Site, p: Palace): void {
    const finish = (f: { roughness: number; metalness: number; opacity?: number }) => createMonumentMaterial(this.cfg, f);
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    const y = (v: number): number => root.position.y + v;
    new PalaceBuilder(p, {
      root,
      materials: { stone: this.material, glass: finish(p.glass), vault: finish(p.vault) },
      terrain: this.terrainOf(root),
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top: y(top), floor, bottom: y(bottom) }),
      circle: (lx, lz, r, top, floor, bottom) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top: y(top), floor, bottom: y(bottom) }),
      ring: (cx, cz, inner, outer, angle, halfArc, top, floor, bottom) => this.physics.ring(site, frameOf(root), { x: cx, z: cz, inner, outer, angle, halfArc }, { top: y(top), floor, bottom: y(bottom) }),
      block: (outline, top) => {
        const ring = new Float32Array(outline.length * 2);
        outline.forEach((q, k) => {
          const w = toWorld(frameOf(root), q.x, q.z);
          ring[k * 2] = w.x;
          ring[k * 2 + 1] = w.z;
        });
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let k = 0; k < ring.length; k += 2) {
          minX = Math.min(minX, ring[k]);
          maxX = Math.max(maxX, ring[k]);
          minZ = Math.min(minZ, ring[k + 1]);
          maxZ = Math.max(maxZ, ring[k + 1]);
        }
        this.physics.records.push({ y0: root.position.y, y1: y(top), rings: [ring], minX, maxX, minZ, maxZ, chunk: MONUMENT_CHUNK, roof: null });
      },
      near: (object, distance) => lod.items.push({ object, distance, near: true }),
      far: (object, distance) => lod.items.push({ object, distance, near: false }),
    }).build();
    this.lod.push(lod);
  }
  /**
   * Una iglesia con su plaza (world/church.ts): sus macizos entran como edificios, la plaza como
   * piso y el detalle chico se esconde de lejos.
   */
  private church(root: THREE.Group, site: Site, ch: Church): void {
    const finish = (f: { roughness: number; metalness: number; opacity?: number }) => createMonumentMaterial(this.cfg, f);
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    new ChurchBuilder(ch, {
      root,
      materials: { stone: this.material, glass: finish(ch.glass), water: finish(ch.water) },
      terrain: this.terrainOf(root),
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top, floor, bottom }),
      circle: (lx, lz, r, top, floor, bottom) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, floor, bottom }),
      ring: (cx, cz, inner, outer, top, floor) => this.physics.ring(site, frameOf(root), { x: cx, z: cz, inner, outer, angle: 0, halfArc: Math.PI }, { top, floor }),
      block: (outline, y0, top) => this.physics.record(frameOf(root), outline, y0, top),
      ground: (outline, offset) => this.physics.floorPoly(site, frameOf(root), outline, offset),
      near: (object, distance) => lod.items.push({ object, distance, near: true }),
    }).build();
    this.lod.push(lod);
  }

  /** Una columna conmemorativa con su óvalo de césped (world/column.ts). */
  private column(root: THREE.Group, site: Site, col: VictoryColumn): void {
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    new ColumnBuilder(col, {
      root,
      materials: { stone: this.material, rails: createMonumentMaterial(this.cfg, { ...col.rails, cutout: true }) },
      terrain: this.terrainOf(root),
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top, floor, bottom }),
      circle: (lx, lz, r, top, floor, bottom) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, floor, bottom }),
      ring: (cx, cz, inner, outer, top, floor) => this.physics.ring(site, frameOf(root), { x: cx, z: cz, inner, outer, angle: 0, halfArc: Math.PI }, { top, floor }),
      block: (outline, y0, top) => this.physics.record(frameOf(root), outline, y0, top),
      near: (object, distance) => lod.items.push({ object, distance, near: true }),
    }).build();
    this.lod.push(lod);
  }

  /** Un parque con sus paseos, reja, portadas, faroles y mástiles (world/park.ts). */
  private park(root: THREE.Group, site: Site, p: Park): void {
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    new ParkBuilder(p, {
      root,
      materials: { stone: this.material, rails: createMonumentMaterial(this.cfg, { ...p.rails, cutout: true }) },
      terrain: this.terrainOf(root),
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top, floor, bottom }),
      circle: (lx, lz, r, top, floor, bottom) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, floor, bottom }),
      post: (lx, lz, r, top) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, prop: true }),
      ground: (outline, offset) => this.physics.floorPoly(site, frameOf(root), outline, offset),
      near: (object, distance) => lod.items.push({ object, distance, near: true }),
    }).build();
    this.lod.push(lod);
  }

  /** Altura del suelo en un punto del marco local de un monumento. */
  private terrainOf(root: THREE.Object3D): (lx: number, lz: number) => number {
    return (lx, lz) => {
      const w = toWorld(frameOf(root), lx, lz);
      return this.heightmap.sample(w.x, w.z);
    };
  }

  /**
   * Lo que una calle o un lugar le pasa a la ciudad desde su marco local: sus árboles, palmeras y
   * autos estacionados van a los de la ciudad (si esta vez cuentan), y sus letreros salen del atlas compartido.
   */
  private cityKit(root: THREE.Object3D, solid = true): Pick<PlaceKit, 'tree' | 'seat' | 'palm' | 'car' | 'signRect' | 'signOffset'> {
    const signs: Pick<PlaceKit, 'signRect' | 'signOffset'> = { signRect: (sign) => this.signAtlas.rect(sign), signOffset: this.cfg.signs.offset };
    if (!solid) return { tree: nothing, seat: nothing, palm: nothing, car: nothing, ...signs };
    return {
      tree: (lx, lz, y, height, radius, color) => {
        const w = toWorld(frameOf(root), lx, lz);
        const photo = color.clone().convertLinearToSRGB();
        this.treeData.push(w.x, y, w.z, height, radius, photo.r, photo.g, photo.b);
      },
      seat: (lx, lz, face, seat) => {
        const w = toWorld(frameOf(root), lx, lz);
        const [x, z] = [w.x, w.z];
        const ahead = toWorld(frameOf(root), lx + Math.cos(face), lz + Math.sin(face));
        this.seats.push({ kind: 'seat', x, z, face: Math.atan2(ahead.z - z, ahead.x - x), seat });
      },
      palm: (lx, lz, y, height) => {
        const w = toWorld(frameOf(root), lx, lz);
        this.palmData.push([w.x, w.z, y, height, this.palmData.length]);
      },
      // El rumbo local pasa al mundo restando el giro del marco (como el brazo de un farol).
      car: (lx, lz, angle, lift) => {
        const w = toWorld(frameOf(root), lx, lz);
        this.spots.push({ x: w.x, z: w.z, heading: angle - root.rotation.y, seed: this.spots.length % 256, lift });
      },
      ...signs,
    };
  }

  /**
   * Un lugar de config/sites/ (world/placeKit.ts: tipos mall, tower y urbanization). El lugar
   * entero es un pedazo de la física y del LOD (centro en su origen) y puede partirse en más con
   * `site`; sus árboles, palmeras y autos van a los de la ciudad, como los de las calles.
   */
  private place(root: THREE.Group, site: Site, p: Place, type: PlaceType<unknown>): void {
    const file = fileOf(p, type);
    const build = (solid: boolean): Generator<void> => {
      const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), root, items: [] };
      this.lod.push(lod);
      const kit: PlaceKit = {
        ...this.placeSite(root, solid ? site : null, lod),
        ...this.cityKit(root, solid),
        root,
        materials: { stone: this.material, paint: this.finish({ paint: true }) },
        finish: (f) => this.finish(f),
        flood: p.flood,
        terrain: this.terrainOf(root),
        site: (lx, lz) => this.subSite(root, lx, lz, solid),
        clock: (faces, h) => this.clock(root, faces, h.hour, h.minute, h.thickness, new THREE.Color(h.color), p.flood),
        lotKit: (ps, batches, ground) => lotKit(kit, batches, ps, ground, `config/sites/${p.file}.json (${p.id})`),
      };
      return type.build(file, kit);
    };
    this.onArrival(root, build, () => type.load?.(file) ?? null);
  }

  /**
   * Un lugar que se arma dos veces: ahora por su física y lo que le pasa a la ciudad, sin dibujar nada, y al
   * acercarse por lo que se ve (core/nearFirst.ts). `solid`: esta vez cuenta la física. `load`: lo que se baja para verlo.
   */
  private onArrival(root: THREE.Group, build: (solid: boolean) => Generator<void>, load?: Task['load']): void {
    const [sites, records, lods, clocks] = [this.physics.sites.length, this.physics.records.length, this.lod.length, this.clocks.length];
    plan(build(true));
    root.clear();
    this.lod.length = lods;
    this.clocks.length = clocks;
    const { x, z } = root.position;
    const radius = Math.max(0, ...this.physics.sites.slice(sites).map((s) => Math.hypot(s.x - x, s.z - z) + s.r));
    const height = Math.max(0, ...this.physics.records.slice(records).map((r) => r.y1 - r.y0));
    const { base, perMeter } = this.cfg.reach;
    this.unseen.push({ x, z, radius, reach: base + height * perMeter, load, steps: () => this.reveal(root, build(false)), clear: () => this.unveil(root) });
  }

  private *reveal(root: THREE.Group, steps: Generator<void>): Steps {
    yield* steps;
    const sphere = this.still(root);
    yield;
    yield* batchSteps(root);
    dropSpares();
    // Hasta que está en la tarjeta no se muestra: si no, sube entero en un solo cuadro.
    if (this.upload) yield this.upload(root);
    this.showIn(root, sphere);
  }

  /** Quita lo que se ve de un lugar que quedó lejos: queda como antes de llegar, solo con su física. */
  private unveil(root: THREE.Group): void {
    root.visible = false;
    keepOnly(this.lod, (l) => l.root !== root);
    keepOnly(this.clocks, (c) => c.hands.parent !== root);
    keepOnly(this.extents, (e) => e.root !== root);
    discard(root);
  }

  /** Lo nuevo de un monumento queda quieto en su lugar, y su círculo de la vista lo incluye. */
  private arrive(root: THREE.Object3D): void {
    this.showIn(root, this.still(root));
  }

  /** Deja quieto lo que cuelga de `root` y dice cuánto ocupa. */
  private still(root: THREE.Object3D): THREE.Sphere {
    root.updateMatrixWorld(true);
    markStill(root);
    return sphereOf(root);
  }

  private showIn(root: THREE.Object3D, sphere: THREE.Sphere): void {
    const known = this.extents.find((e) => e.root === root);
    if (known) known.sphere.copy(sphere);
    else this.extents.push({ root, sphere });
  }

  /**
   * Un pedazo nuevo de la física y del LOD con centro (lx, lz) del marco local: una cuadra de una
   * calle, una celda de casas, un volumen de un mall.
   */
  private subSite(root: THREE.Object3D, lx: number, lz: number, solid: boolean): PlaceSite {
    const c = toWorld(frameOf(root), lx, lz);
    const site = this.physics.site(c.x, c.z);
    if (solid) this.physics.add(site);
    const lod: LodGroup = { x: c.x, z: c.z, root, items: [] };
    this.lod.push(lod);
    return this.placeSite(root, solid ? site : null, lod);
  }

  /** Un pedazo de una calle o un lugar para la física y el LOD: sus piezas van a `site` (si esta vez cuentan) y su círculo crece con ellas. */
  private placeSite(root: THREE.Object3D, site: Site | null, lod: LodGroup): PlaceSite {
    const seen: Pick<PlaceSite, 'near' | 'far'> = {
      near: (object, distance, perched) => lod.items.push({ object, distance, near: true, perched }),
      far: (object, distance) => lod.items.push({ object, distance, near: false }),
    };
    if (!site) return { block: nothing, box: nothing, circle: nothing, post: nothing, ground: nothing, ...seen };
    const grow = (x: number, z: number, extent: number): void => {
      site.r = Math.max(site.r, Math.hypot(x - site.x, z - site.z) + extent);
    };
    return {
      block: (outline, y0, top, roof, open) => {
        this.physics.record(frameOf(root), outline, y0, top, roof, open);
        for (const q of outline) {
          const w = toWorld(frameOf(root), q.x, q.z);
          grow(w.x, w.z, 0);
        }
      },
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => {
        this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top, floor, bottom });
        const w = toWorld(frameOf(root), lx, lz);
        grow(w.x, w.z, Math.hypot(halfU, halfV));
      },
      circle: (lx, lz, r, top, floor, bottom) => {
        this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, floor, bottom });
        const w = toWorld(frameOf(root), lx, lz);
        grow(w.x, w.z, r);
      },
      post: (lx, lz, r, top) => {
        this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, prop: true });
        const w = toWorld(frameOf(root), lx, lz);
        grow(w.x, w.z, r);
      },
      ground: (outline, offset) => {
        this.physics.floorPoly(site, frameOf(root), outline, offset);
        const s = site.shapes[site.shapes.length - 1];
        grow(s.x, s.z, s.a);
      },
      ...seen,
    };
  }

  /** El material de los monumentos con otro acabado (uno por acabado distinto, compartido entre lugares). */
  private finish(f: Finish): THREE.MeshStandardMaterial {
    const key = JSON.stringify(f);
    let m = this.finishes.get(key);
    if (!m) {
      m = createMonumentMaterial(this.cfg, f, this.signAtlas.texture);
      this.finishes.set(key, m);
    }
    return m;
  }

  /**
   * Una calle modelada (world/street.ts): cada cuadra es su propio lugar de la física y del LOD
   * (así una consulta no recorre la calle entera), con sus macizos como edificios y sus veredas
   * como pisos que siguen el terreno.
   */
  private street(root: THREE.Group, st: Street): void {
    const file = streetFile(st.file);
    const finish = (f: Finish): THREE.MeshStandardMaterial => createMonumentMaterial(this.cfg, f);
    const look = this.cfg.street;
    const materials = { stone: this.material, glass: finish(look.glass), rails: finish({ ...look.rails, cutout: true }) };
    this.onArrival(root, (solid) =>
      new StreetBuilder(file, {
        ...this.cityKit(root, solid),
        root,
        materials,
        terrain: this.terrainOf(root),
        site: (lx, lz) => this.subSite(root, lx, lz, solid),
      }).build(),
    );
  }

  private ferrisWheel(root: THREE.Group, site: Site, w: FerrisWheel): void {
    const D = this.cfg.detail;
    const col = colorsOf(w.colors);
    const half = w.width / 2;
    const R = w.radius;
    // La plataforma, sobre el muelle: apenas más alta que su piso y nunca bajo el agua.
    const g = this.ground(root, Math.hypot(w.deck.length, w.deck.width) / 2);
    const base = Math.max(g.top + w.deck.step, this.waterLevel + w.deck.freeboard);
    root.position.y = base;
    const parts = new Parts(w.flood, base, w.hub + R);
    const depth = Math.max(base - g.bottom, w.deck.thickness);
    parts.add(new THREE.BoxGeometry(w.deck.length, depth, w.deck.width), col.deck, place(0, -depth / 2, 0));
    this.physics.box(site, frameOf(root), { x: 0, z: 0, halfU: w.deck.length / 2, halfV: w.deck.width / 2 }, { top: base, floor: true });

    // Patas en A a cada lado, del piso a las puntas del eje, abiertas hacia afuera.
    const axleEnd = half + w.spokes.hubOffset + w.axle.overhang;
    const legs = w.legs;
    for (const side of [-1, 1]) {
      const head = new THREE.Vector3(0, w.hub, side * axleEnd);
      const feet = [-1, 1].map((along) => new THREE.Vector3((along * legs.spread) / 2, 0, side * (axleEnd + legs.depth)));
      for (const foot of feet) {
        const leg = strut(foot, head, legs.radius, D.sides);
        parts.add(leg.geometry, col.structure, leg.matrix);
        this.physics.circle(site, frameOf(root), { x: foot.x, z: foot.z, r: legs.radius }, { top: base + w.hub });
      }
      const [a, b] = feet.map((f) => f.clone().lerp(head, legs.brace.at));
      const brace = strut(a, b, legs.brace.radius, D.sides);
      parts.add(brace.geometry, col.structure, brace.matrix);
    }
    parts.add(new THREE.CylinderGeometry(w.axle.radius, w.axle.radius, axleEnd * 2, D.sides), col.hub, place(0, w.hub, 0, Math.PI / 2));
    this.mesh(parts.merge(), root);

    // Lo que gira: aros con su celosía, cubos, rayos tensados y los travesaños de las cabinas.
    // Los aros y los rayos llevan los LED: de noche se tiñen de su color.
    const rotor = new THREE.Group();
    rotor.position.set(0, w.hub, 0);
    root.add(rotor);
    const rp = new Parts(w.flood, base, w.hub + R);
    const inner = R * w.rim.inner;
    const L = w.lights;
    const leds: Leds = {
      colors: L.palette.length,
      palette: tsl.uniformArray(
        L.palette.map((c) => new THREE.Color(c)),
        'color',
      ).setGroup(tsl.renderGroup),
      chase: new THREE.Vector4(L.waves, L.speed, L.radial, L.spill),
      time: this.time,
      hub: new THREE.Vector2(w.hubDisc.radius, inner),
    };
    const twist = THREE.MathUtils.degToRad(w.spokes.twistDeg);
    const step = TAU / w.truss.count;
    for (const side of [-1, 1]) {
      const z = side * half;
      rp.add(new THREE.TorusGeometry(R, w.rim.tube, D.rimSides, D.rimSegments), col.structure, place(0, 0, z), NO_GLOW, 1);
      rp.add(new THREE.TorusGeometry(inner, w.rim.innerTube, D.rimSides, D.rimSegments), col.structure, place(0, 0, z), NO_GLOW, 1);
      for (let k = 0; k < w.truss.count; k++) {
        const a = k * step;
        const o0 = new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, z);
        const i0 = new THREE.Vector3(Math.cos(a + step / 2) * inner, Math.sin(a + step / 2) * inner, z);
        const o1 = new THREE.Vector3(Math.cos(a + step) * R, Math.sin(a + step) * R, z);
        for (const [p, q] of [
          [o0, i0],
          [i0, o1],
        ]) {
          const s = strut(p, q, w.truss.radius, D.thin);
          rp.add(s.geometry, col.structure, s.matrix);
        }
      }
      const hz = side * (half + w.spokes.hubOffset);
      rp.add(new THREE.CylinderGeometry(w.hubDisc.radius, w.hubDisc.radius, w.hubDisc.thickness, D.sides), col.hub, place(0, 0, hz, Math.PI / 2));
      for (let k = 0; k < w.spokes.count; k++) {
        const a = (k / w.spokes.count) * TAU;
        // Rayos tangentes, alternados: se cruzan como en una rueda de bicicleta.
        const t = a + (k % 2 === 0 ? twist : -twist);
        const s = strut(
          new THREE.Vector3(Math.cos(a) * w.hubDisc.radius, Math.sin(a) * w.hubDisc.radius, hz),
          new THREE.Vector3(Math.cos(t) * inner, Math.sin(t) * inner, z),
          w.spokes.radius,
          D.thin,
        );
        rp.add(s.geometry, col.structure, s.matrix, NO_GLOW, 1);
      }
    }
    for (let k = 0; k < w.cabins.count; k++) {
      const a = (k / w.cabins.count) * TAU;
      const s = strut(new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, -half), new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, half), w.crossbar, D.thin);
      rp.add(s.geometry, col.structure, s.matrix);
    }
    this.mesh(rp.merge(), rotor, createMonumentMaterial(this.cfg, {}, null, leds));
    rotor.add(this.wheelLights(w, half, inner, leds));

    // Cabinas: cuelgan derechas de su travesaño (se reubican al girar).
    const [cw, ch, cd] = w.cabins.size;
    const [g0, g1] = w.cabins.glass;
    const [hangerRadius, hangerLength] = w.cabins.hanger;
    const band = (g1 - g0) * ch;
    const lip = w.cabins.lip * 2;
    const cabin = new Parts(w.flood, base, w.hub + R);
    cabin.add(new RoundedBoxGeometry(cw, ch, cd, D.rounded, w.cabins.corner), col.cabin, new THREE.Matrix4());
    cabin.add(
      new RoundedBoxGeometry(cw + lip, band, cd + lip, D.rounded, Math.min(w.cabins.corner, band / 2)),
      col.glass,
      place(0, -ch / 2 + ((g0 + g1) / 2) * ch, 0),
      glowOf(w.lights.cabinGlow),
    );
    const hanger = strut(new THREE.Vector3(0, ch / 2, 0), new THREE.Vector3(0, ch / 2 + hangerLength, 0), hangerRadius, D.thin);
    cabin.add(hanger.geometry, col.structure, hanger.matrix);
    const cabins = new InstancedMesh(cabin.merge(), this.material, w.cabins.count);
    cabins.castShadow = true;
    cabins.receiveShadow = true;
    root.add(cabins);
    const wheel: Wheel = {
      rotor,
      cabins,
      radius: R,
      hub: w.hub,
      hang: hangerLength + ch / 2,
      speed: (w.rpm * TAU) / 60,
      angle: 0,
      lights: w.lights,
      rim: w.radius + w.rim.tube,
      palette: w.lights.palette.map((c) => new THREE.Color(c)),
    };
    this.placeCabins(wheel);
    // Las cabinas recorren la rueda entera: la esfera de todas las posiciones vale para siempre.
    cabins.computeBoundingSphere();
    this.wheels.push(wheel);
  }

  /** Cabinas en su lugar según el giro de la rueda. */
  private placeCabins(w: Wheel): void {
    const n = w.cabins.count;
    for (let k = 0; k < n; k++) {
      const a = w.angle + (k / n) * TAU;
      w.cabins.setMatrixAt(k, _m.makeTranslation(Math.cos(a) * w.radius, w.hub + Math.sin(a) * w.radius - w.hang, 0));
    }
    w.cabins.instanceMatrix.needsUpdate = true;
  }

  /**
   * Las luces LED de la rueda (más de 1400 en la real): en el borde de los aros y a lo largo de
   * los rayos. Puntos que de cerca miden lo que un LED y de lejos no bajan de un mínimo en
   * pantalla (entonces se atenúan): la rueda se ve como un anillo de luz desde toda la ciudad.
   */
  private wheelLights(w: FerrisWheel, half: number, inner: number, leds: Leds): Halos {
    const L = w.lights;
    const positions: number[] = [];
    const phases: number[] = [];
    const rim = w.radius + w.rim.tube;
    // Fase = vuelta (0…1) + adelanto por la distancia al cubo: la misma que tiñe la estructura.
    for (const side of [-1, 1]) {
      const z = side * half;
      for (let k = 0; k < L.rim; k++) {
        const a = (k / L.rim) * TAU;
        positions.push(Math.cos(a) * rim, Math.sin(a) * rim, z);
        phases.push(k / L.rim + L.radial);
      }
      const hz = side * (half + w.spokes.hubOffset);
      for (let k = 0; k < w.spokes.count; k++) {
        const a = (k / w.spokes.count) * TAU;
        for (let i = 1; i <= L.spoke; i++) {
          const t = i / (L.spoke + 1);
          const r = w.hubDisc.radius + (inner - w.hubDisc.radius) * t;
          positions.push(Math.cos(a) * r, Math.sin(a) * r, hz + (z - hz) * t);
          phases.push(k / w.spokes.count + L.radial * t);
        }
      }
    }
    const phase = new THREE.InstancedBufferAttribute(new Float32Array(phases), 1);
    const points = new Halos(
      {
        center: new THREE.InstancedBufferAttribute(new Float32Array(positions), 3),
        tint: (geometry) => {
          geometry.setAttribute('aPhase', phase);
          return ledColor(leds)(tsl.attribute('aPhase', 'float'));
        },
      },
      { ...L, brightness: L.intensity, maxDistance: Infinity },
      this.fog,
    );
    points.name = 'wheel-lights';
    points.visible = false;
    this.leds.push(points);
    return points;
  }

  /** Cuántos LED de las ruedas se reflejan en el agua (ver reflectedLights). */
  get reflectedCount(): number {
    return this.wheels.reduce((sum, w) => sum + w.lights.reflect.count, 0);
  }

  /**
   * LED de las ruedas que se reflejan en el agua (world/waterGlints.ts): `reflect.count` por
   * rueda, repartidos por el aro en su plano medio, con su posición en el mundo (según el giro
   * de ahora), el color que muestran en este momento (el mismo cálculo que ledGLSL) y su
   * intensidad. Devuelve cuántos escribió.
   */
  reflectedLights(positions: Float32Array, colors: Float32Array, powers: Float32Array): number {
    let n = 0;
    for (const w of this.wheels) {
      const L = w.lights;
      w.rotor.updateWorldMatrix(true, false);
      for (let k = 0; k < L.reflect.count; k++) {
        const a = (k / L.reflect.count) * TAU;
        _v.set(Math.cos(a) * w.rim, Math.sin(a) * w.rim, 0).applyMatrix4(w.rotor.matrixWorld);
        positions[n * 3] = _v.x;
        positions[n * 3 + 1] = _v.y;
        positions[n * 3 + 2] = _v.z;
        // La fase de los LED del aro (ver wheelLights) y el color de la persecución.
        const phase = k / L.reflect.count + L.radial;
        const t = phase * L.waves - this.time.value * L.speed;
        const at = (t - Math.floor(t)) * w.palette.length;
        const i = Math.floor(at);
        _c.copy(w.palette[i]).lerp(w.palette[(i + 1) % w.palette.length], THREE.MathUtils.smoothstep(at - i, 0, 1));
        colors[n * 3] = _c.r;
        colors[n * 3 + 1] = _c.g;
        colors[n * 3 + 2] = _c.b;
        powers[n] = L.reflect.power;
        n++;
      }
    }
    return n;
  }

  /** Agujas en instancias (dos por esfera) sobre las esferas de un lugar: marcan la hora del juego. */
  private clock(root: THREE.Object3D, faces: readonly THREE.Matrix4[], hour: number[], minute: number[], thickness: number, color: THREE.Color, flood: number): void {
    const hand = new Parts(flood, faces[0].elements[13], 1);
    hand.add(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0.5), color, new THREE.Matrix4());
    const hands = new InstancedMesh(hand.merge(), this.material, faces.length * 2);
    // Giran dentro de las esferas: sin recorte por la esfera de la primera posición.
    hands.frustumCulled = false;
    root.add(hands);
    const clock: Clock = { hands, faces, hour, minute, thickness, shown: NaN };
    this.setClock(clock, 0);
    this.clocks.push(clock);
  }

  /** Mueve las agujas a la hora `hours` (0…24). */
  private setClock(c: Clock, hours: number): void {
    const hour = ((((hours % 12) + 12) % 12) / 12) * TAU;
    const minute = (((hours % 1) + 1) % 1) * TAU;
    c.faces.forEach((face, f) => {
      for (const [k, angle, [width, length]] of [
        [0, hour, c.hour],
        [1, minute, c.minute],
      ] as const) {
        // En sentido horario visto de frente: giro negativo alrededor de la normal (+z de la esfera).
        _m.compose(_p.set(0, 0, 0), _q.setFromEuler(_e.set(0, 0, -angle)), _s.set(width, length, c.thickness));
        c.hands.setMatrixAt(f * 2 + k, _m.premultiply(face));
      }
    });
    c.hands.instanceMatrix.needsUpdate = true;
    c.shown = hours;
  }

  /** El Hemiciclo de La Rotonda (world/hemicycle.ts), sobre el suelo de su zona. Lo que se ve llega después (`setBronzes`). */
  private hemicycle(root: THREE.Group, site: Site, h: Hemicycle): void {
    root.position.y = this.heightmap.sample(root.position.x, root.position.z);
    buildHemicycle(h, {
      base: root.position.y,
      terrain: this.terrainOf(root),
      box: (lx, lz, halfU, halfV, angle, top, floor, bottom) => this.physics.box(site, frameOf(root), { x: lx, z: lz, halfU, halfV, angle }, { top, floor, bottom }),
      circle: (lx, lz, r, top, floor, bottom) => this.physics.circle(site, frameOf(root), { x: lx, z: lz, r }, { top, floor, bottom }),
      ring: (inner, outer, angle, halfArc, top, floor, bottom) => this.physics.ring(site, frameOf(root), { inner, outer, angle, halfArc }, { top, floor, bottom }),
      tree: this.cityKit(root).tree,
    });
    this.rotonda = root;
  }

  /** Pone el hemiciclo, ya compilado, en su lugar. */
  setBronzes({ near, far, distance }: Bronzes): void {
    const root = this.rotonda!;
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    for (const group of [near, far]) {
      root.add(group);
      lod.items.push({ object: group, distance, near: group === near });
    }
    this.lod.push(lod);
    this.arrive(root);
  }

  private lighthouse(root: THREE.Group, site: Site, f: Lighthouse): void {
    const D = this.cfg.detail;
    const col = colorsOf(f.colors);
    const [r0, r1] = f.radius;
    const g = this.ground(root, r0);
    const base = g.top;
    root.position.y = base;
    const sink = base - g.bottom;
    const G = f.gallery;
    const Ln = f.lantern;
    const top = f.height + G.height + Ln.height + f.cap.height;
    const parts = new Parts(f.flood, base, top);
    const segments = D.sides * 2;
    // Pie enterrado (el cerro no es plano) y las franjas en espiral, celeste y blanco.
    if (sink > 0) parts.add(new THREE.CylinderGeometry(r0, r0, sink, segments), col.a, place(0, -sink / 2, 0));
    const S = f.stripes;
    for (let k = 0; k < S.count; k++) {
      parts.add(helixStripe(r0, r1, f.height, S.count, S.turns, k, S.across, S.along), k % 2 === 0 ? col.a : col.b, new THREE.Matrix4());
    }
    // Puerta en la base, inclinada como el muro.
    const [dw, dh] = f.door.size;
    const lean = Math.atan2(r0 - r1, f.height);
    parts.add(
      horseshoe(dw, dh, 1, D.arch),
      col.door,
      place(r0 + f.door.inset, 0, 0).multiply(new THREE.Matrix4().makeRotationZ(lean)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)),
    );

    // Balcón con baranda, linterna de vidrio (brilla de noche) y el techo.
    parts.add(new THREE.CylinderGeometry(G.radius, G.radius, G.height, segments), col.gallery, place(0, f.height + G.height / 2, 0));
    const [railHeight, railRadius] = G.rail;
    const floor = f.height + G.height;
    const railY = floor + railHeight;
    const railR = G.radius - railRadius;
    parts.add(new THREE.TorusGeometry(railR, railRadius, D.thin, segments), col.gallery, place(0, railY, 0, Math.PI / 2));
    for (let k = 0; k < G.posts; k++) {
      const a = (k / G.posts) * TAU;
      const post = strut(new THREE.Vector3(Math.cos(a) * railR, floor, Math.sin(a) * railR), new THREE.Vector3(Math.cos(a) * railR, railY, Math.sin(a) * railR), railRadius, D.thin);
      parts.add(post.geometry, col.gallery, post.matrix);
    }
    parts.add(new THREE.CylinderGeometry(Ln.radius, Ln.radius, Ln.height, segments), col.lantern, place(0, floor + Ln.height / 2, 0), glowOf(f.lanternGlow));
    for (let k = 0; k < Ln.mullions; k++) {
      const a = (k / Ln.mullions) * TAU;
      parts.add(new THREE.BoxGeometry(Ln.frame, Ln.height, Ln.frame), col.gallery, place(Math.cos(a) * Ln.radius, floor + Ln.height / 2, Math.sin(a) * Ln.radius, 0, -a));
    }
    const roof = floor + Ln.height;
    parts.add(new THREE.ConeGeometry(Ln.radius * f.cap.overhang, f.cap.height, segments), col.cap, place(0, roof + f.cap.height / 2, 0));
    parts.add(new THREE.SphereGeometry(f.cap.ball, D.thin * 2, D.thin), col.cap, place(0, roof + f.cap.height, 0));
    this.mesh(parts.merge(), root);
    this.physics.circle(site, frameOf(root), { x: 0, z: 0, r: r0 }, { top: base + top });

    // Haces del faro: giran de noche (aditivos, sin sombra), todos en un solo dibujo.
    const beams = new THREE.Mesh(beamGeometry(f.beam), beamMaterial(f.beam, this.fog));
    beams.name = 'lighthouse-beams';
    beams.position.set(0, floor + Ln.height / 2, 0);
    beams.visible = false;
    root.add(beams);
    this.beams.push({ mesh: beams, speed: (f.beam.rpm * TAU) / 60 });
  }

  /** Cada frame: ruedas y cabinas, luces, haces y relojes (a la hora `hours` del juego). */
  update(dt: number, hours: number, camera: THREE.PerspectiveCamera): void {
    this.time.value += dt;
    const on = nightLight.uLightsOn.value > 0;
    for (const w of this.wheels) {
      w.angle = (w.angle + w.speed * dt) % TAU;
      w.rotor.rotation.z = w.angle;
      this.placeCabins(w);
    }
    for (const b of this.beams) {
      b.mesh.visible = on;
      b.mesh.rotation.y += b.speed * dt;
    }
    for (const led of this.leds) led.visible = on;
    for (const c of this.clocks) if (c.shown !== hours) this.setClock(c, hours);
    for (const l of this.lod) {
      if (!l.items.length) continue;
      const d = Math.hypot(camera.position.x - l.x, camera.position.z - l.z);
      for (const it of l.items) it.object.visible = d < it.distance === it.near && (this.planted || !it.perched);
    }
  }

  /**
   * Antes de dibujar: un monumento fuera de la vista, y tan lejos que tampoco proyecta sombra en
   * ella, se descarta entero en vez de revisar sus piezas una por una en cada pasada.
   */
  cull(camera: THREE.PerspectiveCamera, shadowFar: number): void {
    camera.updateMatrixWorld();
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_m, camera.coordinateSystem);
    // Las sombras llegan hasta `shadowFar`, y quien las proyecta está hasta otro tanto más allá (render/cityShadow.ts).
    const reach = shadowFar * 2;
    for (const { root, sphere } of this.extents) {
      root.visible = sphere.distanceToPoint(camera.position) < reach || _frustum.intersectsSphere(sphere);
    }
  }

  /** Macizos de los lugares que entran como edificios (world/places/physics.ts). */
  get records(): BuildingRecord[] {
    return this.physics.records;
  }

  /** El piso más alto de un lugar que no pase de `maxY`, o `best` (world/places/physics.ts). */
  deckAt(x: number, z: number, maxY: number, best?: number, hit?: DeckHit): number {
    return this.physics.deckAt(x, z, maxY, best, hit);
  }

  /** Lo que corta el paso a la altura `y` (world/places/physics.ts). */
  wallTop(x: number, z: number, y: number, pass?: Pass | null): number {
    return this.physics.wallTop(x, z, y, pass);
  }

  /** Los postes y troncos cercanos. */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    this.physics.solidsNear(x, z, reach, out);
  }

  /** ¿Hay parte de un lugar en (x, z), con un margen (m)? */
  occupied(x: number, z: number, margin?: number): boolean {
    return this.physics.occupied(x, z, margin);
  }
}
