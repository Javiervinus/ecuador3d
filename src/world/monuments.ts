import * as THREE from 'three/webgpu';
import { InstancedMesh } from '../render/three/instancing';
import type { GeoFrame } from '../core/geo';
import type { Line } from '../core/frameBudget';
import type { Steps, Task } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import { type Finish, createMonumentMaterial } from '../render/monumentMaterial';
import { nightLight } from '../render/nightLight';
import { discard } from '../render/discard';
import { markStill } from '../render/three/observer';
import { SignAtlas } from '../render/signAtlas';
import { batchSteps } from '../render/stillBatch';
import type { Pass } from '../vehicles/passage';
import type { Solids } from '../vehicles/solids';
import type { DeckHit } from './bridges';
import type { BuildingRecord } from './buildings';
import type { Heightmap } from './heightmap';
import { Parts, dropSpares } from './monumentParts';
import type { Place, PlaceKit, PlaceSite } from './placeKit';
import type { Bronzes } from './bronzes';
import { lotKit } from './street';
import { type ArrivalNeeds, ArrivingPlace, type FileOf } from './places/arriving';
import { placeFrame, typeOf, whereOf } from './places/list';
import { footing } from './places/footing';
import { LiveParts } from './places/live';
import { type Frame, PlacesPhysics, toWorld } from './places/physics';
import { PlaceSolids, type SolidSite } from './places/solids';
import type { PlaceSummary } from './places/summary';
import { clearedTest, signFaces } from './places/city';

type MonumentsConfig = GameConfig['monuments'];
type FogConfig = GameConfig['render']['fog'];

const TAU = Math.PI * 2;
const nothing = (): void => {};
/** La vuelta de lo que se ve: la física ya está. */
const NOT_SOLID: SolidSite = { block: nothing, box: nothing, circle: nothing, ring: nothing, post: nothing, ground: nothing };
/** Lo que le da a la ciudad ya lo pone ella (world/places/gifts.ts). */
const GIVEN: Pick<PlaceKit, 'tree' | 'seat' | 'palm' | 'car'> = { tree: nothing, seat: nothing, palm: nothing, car: nothing };
/** Deja en la lista solo lo que cumple. */
const keepOnly = <T>(list: T[], stays: (item: T) => boolean): void => void list.splice(0, list.length, ...list.filter(stays));
const frameOf = ({ position, rotation }: THREE.Object3D): Frame => ({ x: position.x, z: position.z, turn: rotation.y });
/** Sin cuadros que cuidar: de una vez. */
const AT_ONCE: Pick<Line, 'steps'> = {
  async steps(job) {
    let step = job.next();
    for (; !step.done; step = job.next()) await step.value;
    return step.value;
  },
};
const sphereOf = (o: THREE.Object3D): THREE.Sphere => new THREE.Box3().setFromObject(o).getBoundingSphere(new THREE.Sphere());

/** De qué se arman los lugares. */
interface Needs {
  cfg: MonumentsConfig;
  /** Lo que se sabe de cada uno sin su archivo. */
  places: readonly PlaceSummary[];
  /** Quién trae los archivos. */
  fileOf: FileOf;
  geo: GeoFrame;
  heightmap: Heightmap;
  waterLevel: number;
  fog: FogConfig;
}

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
 * Los lugares modelados en 3D (config/monuments.json → list): sus monumentos, calles, centros
 * comerciales, casas. Qué sabe hacer cada tipo está en su archivo (`PlaceType`, world/placeKit.ts) y
 * todos, en world/places/list.ts; aquí se arma cada uno en su sitio y se decide qué se ve de cerca y
 * qué de lejos. Los que se ven desde toda la ciudad se arman enteros al abrir; los demás llegan al
 * acercarse (world/places/arriving.ts): primero su física y después lo que se ve.
 *
 * Lo que los lugares le piden a la ciudad antes de armarse (despejes, luces, letreros) está en
 * world/places/city.ts, y por dónde se camina y se choca, en world/places/physics.ts.
 */
export class Monuments {
  readonly group = new THREE.Group();
  private readonly physics: PlacesPhysics;
  /** La esfera que envuelve a cada monumento entero (ver `cull`). */
  private readonly extents: { root: THREE.Object3D; sphere: THREE.Sphere }[] = [];
  private readonly clocks: Clock[] = [];
  /** Lo que se mueve en los lugares que se ven desde toda la ciudad. */
  private readonly live: LiveParts;
  /** Cómo sube a la tarjeta lo que se acaba de armar, de a poco (render/uploads.ts). */
  upload: ((root: THREE.Object3D) => Promise<unknown>) | null = null;
  /** El material de los monumentos (render/monumentMaterial.ts): uno para todos. */
  readonly material: THREE.MeshStandardMaterial;
  /** Cómo se reparte entre los cuadros la física de los que llegan. */
  work = AT_ONCE;
  /** Llegaron macizos que se trepan y se caminan como edificios. */
  onBlocks: ((records: BuildingRecord[]) => void) | null = null;
  /** Las calles y los lugares que llegan al acercarse. */
  readonly unseen: Task[] = [];
  private readonly arriving: ArrivingPlace[] = [];
  /** Piezas que solo se ven de cerca o solo de lejos, por monumento (distancia a su centro). */
  private readonly lod: LodGroup[] = [];
  /** Ya se ven las plantas: puede verse lo que va encima de ellas. */
  planted = false;
  /** ¿Cae (x, z) en un despeje de una calle o un lugar modelado? (sin árboles de los datos). */
  readonly cleared: (x: number, z: number) => boolean;
  /** Los letreros de las calles modeladas y de los lugares, en un atlas (render/signAtlas.ts). */
  private readonly signAtlas: SignAtlas;
  /** Los materiales con otro acabado (ver `finish`). */
  private readonly finishes = new Map<string, THREE.MeshStandardMaterial>();

  private readonly cfg: MonumentsConfig;
  private readonly heightmap: Heightmap;

  constructor({ cfg, places, fileOf, geo, heightmap, waterLevel, fog }: Needs) {
    this.cfg = cfg;
    this.heightmap = heightmap;
    this.live = new LiveParts(fog, waterLevel, (leds) => createMonumentMaterial(cfg, {}, null, leds));
    this.group.name = 'monuments';
    this.physics = new PlacesPhysics(cfg, heightmap);
    this.signAtlas = new SignAtlas(signFaces(places), cfg.signs);
    this.material = createMonumentMaterial(cfg, {}, this.signAtlas.texture);
    this.cleared = clearedTest(places, geo);
    const needs: ArrivalNeeds = { fileOf, terrain: heightmap, work: () => this.work, stood: (solids) => this.stood(solids) };
    for (const summary of places) {
      const { place, file } = summary;
      const frame = placeFrame(place, geo);
      const root = new THREE.Group();
      root.name = place.id;
      root.position.set(frame.x, 0, frame.z);
      root.rotation.y = frame.turn;
      if (file) this.landmark(root, place, file);
      else this.expect(new ArrivingPlace(summary, frame, needs), root);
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

  /** Altura del suelo en un punto del marco local de un monumento. */
  private terrainOf(root: THREE.Object3D): (lx: number, lz: number) => number {
    return (lx, lz) => {
      const w = toWorld(frameOf(root), lx, lz);
      return this.heightmap.sample(w.x, w.z);
    };
  }

  /**
   * Lo que recibe un lugar para armarse (world/placeKit.ts). El lugar entero es un pedazo de la física (`solids`) y del LOD
   * (centro en su origen) y puede partirse en más con `site`.
   */
  private kit(root: THREE.Group, place: Place, solids: PlaceSolids | null): PlaceKit {
    const kit: PlaceKit = {
      ...(solids?.whole ?? NOT_SOLID),
      ...this.seen(root, 0, 0),
      ...GIVEN,
      signRect: (sign) => this.signAtlas.rect(sign),
      signOffset: this.cfg.signs.offset,
      root,
      materials: { stone: this.material, paint: this.finish({ paint: true }) },
      finish: (f) => this.finish(f),
      flood: place.flood,
      terrain: this.terrainOf(root),
      footing: (radius, samples) => footing(this.heightmap, root.position, radius, samples),
      site: (lx, lz) => ({ ...(solids?.part(lx, lz) ?? NOT_SOLID), ...this.seen(root, lx, lz) }),
      live: this.live,
      clock: (faces, h) => this.clock(root, faces, h.hour, h.minute, h.thickness, new THREE.Color(h.color), place.flood),
      lotKit: (site, batches, ground) => lotKit(kit, batches, site, ground, whereOf(place, typeOf(place))),
    };
    return kit;
  }

  /** Uno que se ve desde toda la ciudad: entero desde el inicio. */
  private landmark(root: THREE.Group, place: Place, file: unknown): void {
    const solids = new PlaceSolids(frameOf(root));
    for (const _ of typeOf(place).build(file, this.kit(root, place, solids)));
    this.physics.add(solids);
  }

  /** Uno que llega al acercarse (core/nearFirst.ts): se baja su archivo, se pone de pie y se arma lo que se ve. */
  private expect(arriving: ArrivingPlace, root: THREE.Group): void {
    const { place, radius, height } = arriving.summary;
    const { base, perMeter } = this.cfg.reach;
    const { x, z } = root.position;
    this.arriving.push(arriving);
    this.unseen.push({
      x,
      z,
      radius,
      reach: base + height * perMeter,
      load: () => arriving.keep().then((file) => typeOf(place).load?.(file)),
      steps: () => this.arrive(arriving, root),
      clear: () => this.unveil(root),
    });
  }

  private *arrive(arriving: ArrivingPlace, root: THREE.Group): Steps {
    const { place } = arriving.summary;
    let file: unknown;
    yield arriving.keep().then((it) => (file = it));
    if (!arriving.standing) yield arriving.stand();
    yield* this.reveal(root, typeOf(place).build(file, this.kit(root, place, null)));
    arriving.release();
  }

  /** Un lugar ya está de pie: desde ahora se pisa y se choca con él. */
  private stood(solids: PlaceSolids): void {
    this.physics.add(solids);
    this.onBlocks?.(solids.records);
  }

  /** ¿Están de pie todos los lugares que tocan el cuadrado de medio lado `half` con centro (x, z)? Hasta entonces, ahí no se reparte nada. */
  settled(x: number, z: number, half: number): boolean {
    return this.arriving.every((it) => it.standing || !it.touches(x, z, half));
  }

  /** Pone de pie los lugares que tocan ese cuadrado, y termina cuando están. */
  async stand(x: number, z: number, half: number): Promise<void> {
    await Promise.all(this.arriving.filter((it) => !it.standing && it.touches(x, z, half)).map((it) => it.stand()));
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

  /** Quita lo que se ve de un lugar que quedó lejos: queda solo su física. */
  private unveil(root: THREE.Group): void {
    root.visible = false;
    keepOnly(this.lod, (l) => l.root !== root);
    keepOnly(this.clocks, (c) => c.hands.parent !== root);
    keepOnly(this.extents, (e) => e.root !== root);
    discard(root);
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
   * Lo que se ve según la distancia a un pedazo con centro (lx, lz) del marco local: una cuadra de una calle, una celda
   * de casas, un volumen de un mall.
   */
  private seen(root: THREE.Object3D, lx: number, lz: number): Pick<PlaceSite, 'near' | 'far'> {
    const lod: LodGroup = { ...toWorld(frameOf(root), lx, lz), root, items: [] };
    this.lod.push(lod);
    return {
      near: (object, distance, perched) => lod.items.push({ object, distance, near: true, perched }),
      far: (object, distance) => lod.items.push({ object, distance, near: false }),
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

  /**
   * Pone el hemiciclo en su lugar y lo muestra cuando `compile` termina. En ese orden: a lo quieto (`markStill`) three.js
   * no le vuelve a mirar la posición después de su primer dibujo, y ese puede ser el de ensayo, detrás de la pantalla de
   * carga y antes de que `compile` termine (`drawUnseen`). Si ahí todavía no estaba en su sitio, se quedaba fuera de él.
   */
  async setBronzes({ near, far, distance }: Bronzes, compile: (root: THREE.Object3D) => Promise<void>): Promise<void> {
    // Con el nombre de su lugar en config/monuments.json → list.
    const root = this.group.getObjectByName('rotonda')!;
    for (const group of [near, far]) {
      group.visible = false;
      root.add(group);
    }
    const sphere = this.still(root);
    await compile(root);
    const items = [near, far].map((object) => ({ object, distance, near: object === near }));
    this.lod.push({ ...toWorld(frameOf(root), 0, 0), items });
    this.showIn(root, sphere);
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
