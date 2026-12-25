import * as THREE from 'three/webgpu';
import type { StandingPlace } from './pedestrians';
import { InstancedMesh } from '../render/instancing';
import type { GeoFrame } from '../core/geo';
import type { Steps, Task } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import { type Finish, createMonumentMaterial } from '../render/monumentMaterial';
import { nightLight } from '../render/nightLight';
import { discard } from '../render/discard';
import { markStill } from '../render/observer';
import { SignAtlas } from '../render/signAtlas';
import { batchSteps } from '../render/stillBatch';
import type { Pass } from '../vehicles/passage';
import type { Solids } from '../vehicles/solids';
import type { DeckHit } from './bridges';
import type { BuildingRecord } from './buildings';
import type { Heightmap } from './heightmap';
import { Parts, dropSpares, plan } from './monumentParts';
import type { ExtraSpots } from './parkedCars';
import type { Place, PlaceKit, PlaceSite, PlaceType } from './placeKit';
import type { Bronzes } from './bronzes';
import { type Street, StreetBuilder, lotKit, streetFile } from './street';
import { type MonumentConfig, fileOf, placesOf, typeOf } from './places/list';
import { footing } from './places/footing';
import { LiveParts } from './places/live';
import { type Frame, MONUMENT_CHUNK, PlacesPhysics, type Site, toWorld } from './places/physics';
import { clearedTest, clearings, exclusions, footbridges, fromBridges, lanterns, signFaces } from './places/city';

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
  private readonly clocks: Clock[] = [];
  /** Lo que se mueve en los lugares que se ven desde toda la ciudad. */
  private readonly live: LiveParts;
  /** Cómo sube a la tarjeta lo que se acaba de armar, de a poco (render/uploads.ts). */
  upload: ((root: THREE.Object3D) => Promise<unknown>) | null = null;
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
    waterLevel: number,
    fog: FogConfig,
  ) {
    this.live = new LiveParts(fog, waterLevel, (leds) => createMonumentMaterial(cfg, {}, null, leds));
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
    const turning = this.live.moving;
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
        footing: (radius, samples) => footing(this.heightmap, root.position, radius, samples),
        site: (lx, lz) => this.subSite(root, lx, lz, solid),
        live: this.live,
        clock: (faces, h) => this.clock(root, faces, h.hour, h.minute, h.thickness, new THREE.Color(h.color), p.flood),
        lotKit: (ps, batches, ground) => lotKit(kit, batches, ps, ground, `config/sites/${p.file}.json (${p.id})`),
      };
      return type.build(file, kit);
    };
    if (type.landmark) for (const _ of build(true));
    else this.onArrival(root, build, () => type.load?.(file) ?? null);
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
    if (!site) return { block: nothing, box: nothing, circle: nothing, ring: nothing, post: nothing, ground: nothing, ...seen };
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
      ring: (cx, cz, inner, outer, angle, halfArc, top, floor, bottom) => {
        this.physics.ring(site, frameOf(root), { x: cx, z: cz, inner, outer, angle, halfArc }, { top, floor, bottom });
        const w = toWorld(frameOf(root), cx, cz);
        grow(w.x, w.z, outer);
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

  /** Cuántas luces de los lugares se reflejan en el agua. */
  get reflectedCount(): number {
    return this.live.reflectedCount;
  }

  /**
   * Las luces que se reflejan en el agua (world/waterGlints.ts): dónde están en el mundo, el color que muestran en este
   * momento y su intensidad. Devuelve cuántas escribió.
   */
  reflectedLights(positions: Float32Array, colors: Float32Array, powers: Float32Array): number {
    return this.live.reflected({ positions, colors, powers });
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

  /** Pone el hemiciclo, ya compilado, en su lugar. */
  setBronzes({ near, far, distance }: Bronzes): void {
    // Con el nombre de su lugar en config/game.json → monuments.list.
    const root = this.group.getObjectByName('rotonda')!;
    const lod: LodGroup = { ...toWorld(frameOf(root), 0, 0), items: [] };
    for (const group of [near, far]) {
      root.add(group);
      lod.items.push({ object: group, distance, near: group === near });
    }
    this.lod.push(lod);
    this.arrive(root);
  }

  /** Cada frame: ruedas y cabinas, luces, haces y relojes (a la hora `hours` del juego). */
  update(dt: number, hours: number, camera: THREE.PerspectiveCamera): void {
    this.live.advance(dt, nightLight.uLightsOn.value > 0);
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
