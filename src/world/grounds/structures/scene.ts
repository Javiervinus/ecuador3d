import * as THREE from 'three/webgpu';
import kit from '../../../../config/grounds/structures/kit.json';
import standsStyle from '../../../../config/grounds/stands.json';
import type { CityShadow } from '../../../render/cityShadow';
import type { Pass } from '../../../vehicles/passage';
import { markStill } from '../../../render/three/observer';
import { pixelsPerMeter } from '../../../render/screen';
import { thinnest } from '../../../render/structureMaterial';
import type { Task } from '../../../core/nearFirst';
import type { DeckHit } from '../../bridges';
import type { Heightmap } from '../../heightmap';
import type { ExtraSpots } from '../../parkedCars';
import type { LanternLights } from '../../streetLamps';
import type { Point } from '../format';
import type { GroundZone } from '../grounds';
import { buildBlocks } from './blocks';
import { Deck, buildTerrace } from './bridges';
import { buildFence } from './fences';
import { buildBays, buildDome, buildFan, buildMat, buildRaft, buildSail, buildShell, buildTrack } from './shells';
import type { Light, PodiumSite, RailName, StadiumSite, StandsStyle, StructuresFile, Vec } from './format';
import { lengthOf, pieces, pointAt } from './lines';
import { blockPiece, drawPiece, isLamp, placePiece } from './pieces';
import { buildPodium } from './podium';
import { layRail } from './rails';
import { buildRoof } from './roofs';
import { Shapes } from './shapes';
import { buildShed } from './sheds';
import { buildStadium, stadiumLights } from './stadium';
import { buildFloodlight, buildStand } from './stands';
import { zoneFiles } from '../zoneFiles';
import { Walkable } from './walk';

const FILES = new Map(
  zoneFiles(
    import.meta.glob<StructuresFile>(
      ['../../../../config/grounds/structures/*.json', '!../../../../config/grounds/structures/kit.json', '../../../../config/districts/*/structures.json'],
      { eager: true, import: 'default' },
    ),
  ),
);

interface Part {
  mesh: THREE.Mesh;
  /** De una malla de barras finas, su medio grosor de mayor a menor. */
  sizes: Float32Array | null;
  /** De un estadio: de cerca va el detalle y de lejos el volumen simple. */
  stadium?: { place: Place; far: boolean };
  /** De las mesas de una terraza: de lejos, ninguna. */
  tables?: Place;
}

/** Un estadio o las mesas de una terraza: su círculo y si su detalle ya está armado. */
interface Place {
  x: number;
  z: number;
  radius: number;
  ready: boolean;
}

const STANDS = standsStyle as unknown as StandsStyle;

const rad = THREE.MathUtils.degToRad;
/** Hacia dónde se busca el piso donde se apoya un poste que cae justo en un borde (m). */
const AROUND: readonly Point[] = [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]];

/**
 * Barandas, puentes, cubiertas, faroles y mobiliario de los suelos propios (config/grounds/structures/), en
 * pocas mallas por celda. También dicen por dónde se camina y qué cierra el paso, como los puentes de la ciudad.
 */
export class Structures {
  readonly group = new THREE.Group();
  readonly walk = new Walkable();
  private readonly parts: Part[];
  /** El detalle de los estadios, que se arma al acercarse. */
  readonly unseen: Task[] = [];
  private shadow: CityShadow | null = null;
  private readonly lights: Light[] = [];
  private readonly shapes = new Shapes();
  private readonly simple: Part[] = [];
  private readonly cars: { x: number; z: number; heading: number; seed: number }[] = [];

  constructor(
    private readonly heightmap: Heightmap,
    private readonly waterLevel: number,
  ) {
    this.group.name = 'structures';
    for (const zone of heightmap.grounds?.zones ?? []) {
      const file = FILES.get(zone.name);
      if (file) this.zone(zone, file);
    }
    this.parts = [...this.shapes.build(kit.draw.tubeSides), ...this.simple];
    for (const { mesh } of this.parts) this.group.add(mesh);
    markStill(this.group);
  }

  private ground = (x: number, z: number): number => this.heightmap.sample(x, z);

  private zone(zone: GroundZone, file: StructuresFile): void {
    const { shapes, walk, ground } = this;
    const water = (x: number, z: number): number => zone.at(x, z)?.level.water ?? this.waterLevel;
    const decks = new Map<string, Deck>();
    for (const b of zone.file.bridges) {
      const look = file.bridges[b.id];
      if (!look) continue;
      decks.set(b.id, new Deck({ id: b.id, style: look.style, width: look.width ?? b.width, axis: b.axis, round: look.round ?? 0, sink: look.sink ?? 0, flat: look.flat ?? [], ground, water }));
    }
    /** ¿Hay ahí otro piso a la misma altura, o una abertura? */
    const open = (own: string, kind: string): ((p: Vec) => boolean) => {
      const others = [...decks].filter(([id]) => id !== own).map(([, deck]) => deck);
      const gaps = file.openings.filter((o) => !o.only || o.only === own || o.only === kind);
      return (p) => {
        for (const deck of others) if (deck.covers(p[0], p[1], p[2], kit.draw.passage)) return true;
        for (const o of gaps) if (Math.hypot(p[0] - o.at[0], p[2] - o.at[1]) < o.width / 2) return true;
        return false;
      };
    };
    const lamp = (name: string, at: Vec, turn = 0, floor?: number, lit = true): void => {
      const light = placePiece(shapes, walk, name, at, turn, floor);
      if (light && lit) this.lights.push(light);
    };
    const rail = (id: string, type: RailName, line: readonly Vec[], foot: (p: Vec) => number): void => {
      for (const run of pieces(line, open(id, type))) layRail(shapes, walk, type, run, { foot, lamp: (name, at) => lamp(name, at, 0, foot(at)) });
    };

    for (const [id, deck] of decks) {
      deck.build(shapes, walk);
      this.lights.push(...deck.lights);
      const { rail: type } = file.bridges[id];
      const raise = deck.style.parapet?.height ?? 0;
      if (type) for (const edge of deck.edges(deck.style.parapet ? deck.style.parapet.width / 2 : kit.draw.railInset)) rail(id, type, edge.map((p): Vec => [p[0], p[1] + raise, p[2]]), (p) => p[1]);
    }
    for (const t of file.terraces ?? []) {
      const deck = decks.get(t.bridge);
      if (!deck) throw new Error(`El mirador ${t.id} pide el puente ${t.bridge}, que no está`);
      const ring = buildTerrace(shapes, walk, t.style, t.polygon, deck, 0.012);
      const [cx, cz] = [0, 2].map((c) => ring.reduce((sum, p) => sum + p[c] / ring.length, 0));
      const inner = [...ring, ring[0]].map((p): Vec => [p[0] + (cx - p[0]) * 0.012, p[1], p[2] + (cz - p[2]) * 0.012]);
      rail(t.id, t.rail, inner, (p) => p[1]);
    }

    // En el suelo: el piso más alto a un paso, si está a la altura que dice la línea.
    const rest = (p: Vec): number => {
      let y = -Infinity;
      for (const [dx, dz] of AROUND) {
        const h = heightAt(p[0] + dx, p[2] + dz);
        if (Math.abs(h - p[1]) < kit.draw.reach && h > y) y = h;
      }
      return y > -Infinity ? y : p[1];
    };
    const heightAt = (x: number, z: number): number => zone.at(x, z)?.y(x, z) ?? NaN;
    for (const r of zone.file.rails) rail(r.id, file.retype?.[r.id] ?? (r.type as RailName), r.line.map(([x, y, z]): Vec => [x, y, z]), rest);
    for (const r of file.rails) rail(r.id, r.type, r.line.map(([x, z]): Vec => [x, this.highest(zone, x, z), z]), rest);
    for (const roof of file.roofs) buildRoof(shapes, walk, roof, ground);
    for (const stand of file.stands ?? []) buildStand(shapes, walk, stand, STANDS, ground);
    for (const fence of file.fences ?? []) buildFence(shapes, walk, fence.style, fence.line, ground);
    for (const site of file.shells ?? []) buildShell(shapes, walk, site, ground);
    for (const site of file.domes ?? []) buildDome(shapes, walk, site, ground);
    for (const site of file.tracks ?? []) buildTrack(shapes, site, ground);
    for (const site of file.podiums ?? []) {
      buildPodium(shapes, walk, site, ground);
      // El mapa de luz mide desde el relieve, no desde la terraza.
      for (const [x, z] of site.lamps?.at ?? []) {
        const light = placePiece(shapes, walk, site.lamps!.what, [x, site.top, z], 0);
        if (light) this.lights.push({ ...light, y: ground(x, z), h: light.h + site.top - ground(x, z), spread: light.h });
      }
      if (site.pieces) this.furnish(site);
      for (const { at, h, power } of site.glows ?? []) this.lights.push({ x: at[0], z: at[1], y: ground(...at), h, arm: 0, power, led: false, aimed: true });
      if (site.rail) rail(site.id, site.rail, [...site.ring, site.ring[0]].map(([x, z]): Vec => [x, site.top, z]), () => site.top);
    }
    for (const site of file.sheds ?? []) buildShed(shapes, walk, site, ground);
    for (const site of file.sails ?? []) buildSail(shapes, walk, site, ground);
    (file.mats ?? []).forEach((site, k) => buildMat(shapes, site, k % 5, ground));
    for (const row of file.bays ?? []) buildBays(shapes, row, ground);
    for (const [x, z, turn, seed] of file.cars ?? []) this.cars.push({ x, z, heading: rad(turn), seed });
    for (const site of file.rafts ?? []) buildRaft(shapes, site);
    for (const site of file.fans ?? []) buildFan(shapes, walk, site, ground);
    for (const site of file.blocks ?? []) buildBlocks(shapes, walk, site, ground);
    for (const tower of file.floodlights ?? []) {
      const [x, z] = tower.at;
      buildFloodlight(shapes, walk, tower, STANDS.floodlight, ground);
      if (tower.light) this.lights.push({ x, z, y: ground(x, z), h: tower.height, arm: 0, power: tower.light, led: true });
    }
    for (const { at, h, power } of file.beams ?? []) this.lights.push({ x: at[0], z: at[1], y: ground(...at), h, arm: 0, power, led: true, aimed: true });

    for (const site of file.stadiums ?? []) this.stadium(site);

    const stand = (what: string, x: number, z: number, turn: number, lift = 0, lit = true): void => {
      const y = Math.max(ground(x, z), walk.deckAt(x, z, ground(x, z) + kit.draw.reach)) + lift;
      if (isLamp(what)) lamp(what, [x, y, z], turn, undefined, lit);
      else placePiece(shapes, walk, what, [x, y, z], turn);
    };
    for (const run of file.runs) {
      const line = run.line.map(([x, z]): Vec => [x, 0, z]);
      const [from, to] = run.span ?? [0, lengthOf(line)];
      const n = Math.max(1, Math.round((to - from) / run.every));
      for (let k = 0; k < n; k++) {
        const shift = run.dodge?.[k] ?? 0;
        if (run.dodge?.[k] === null) continue;
        const { at, dir } = pointAt(line, from + ((to - from) * (k + 0.5)) / n + shift);
        const flip = run.alternate && k % run.alternate === run.alternate - 1 ? -1 : 1;
        const side = (run.side ?? 0) * flip;
        stand(run.what, at[0] - dir[1] * side, at[2] + dir[0] * side, Math.atan2(dir[1], dir[0]) + rad((run.turn ?? 0) * flip), 0, k % (run.lit ?? 1) === 0);
      }
    }
    for (const s of file.spots) stand(s.what, s.at[0], s.at[1], rad(s.turn ?? 0), s.lift);
  }

  /** Los muebles de una terraza. Las mesas estorban desde el principio, pero se dibujan al acercarse: son casi todo el peso y de lejos no se ven. */
  private furnish(site: PodiumSite): void {
    const { pieces: tables, reach } = kit.draw.tables;
    const every = Object.entries(site.pieces ?? {}).flatMap(([name, list]) => list.map(([x, z, turn]) => ({ name, at: [x, site.top, z] as Vec, turn: rad(turn) })));
    const all = every.filter((p) => tables.includes(p.name));
    for (const { name, at, turn } of every) {
      if (!tables.includes(name)) drawPiece(this.shapes, name, at, turn);
      blockPiece(this.walk, name, at, turn);
    }
    if (!all.length) return;
    const [x, z] = [0, 2].map((c) => all.reduce((sum, p) => sum + p.at[c] / all.length, 0));
    const radius = Math.max(...all.map((p) => Math.hypot(p.at[0] - x, p.at[2] - z)));
    const place: Place = { x, z, radius, ready: false };
    const steps = function* (this: Structures): Generator<void> {
      const shapes = new Shapes(Infinity);
      for (const [k, { name, at, turn }] of all.entries()) {
        drawPiece(shapes, name, at, turn);
        if (k % 8 === 7) yield;
      }
      for (const part of shapes.build(kit.draw.tubeSides)) {
        this.parts.push({ ...part, tables: place });
        this.group.add(part.mesh);
        if (part.sizes) this.shadow?.limitFar(part.mesh, 0);
        markStill(part.mesh);
        yield;
      }
      place.ready = true;
    };
    this.unseen.push({ x, z, radius, reach, steps: steps.bind(this) });
  }

  /** Su volumen simple y su física van desde el principio; el detalle, al acercarse. */
  private stadium(site: StadiumSite): void {
    const far = new Shapes(Infinity);
    for (const _ of buildStadium(far, this.walk, site, STANDS, this.ground, true));
    this.lights.push(...stadiumLights(site, this.ground));
    const meshes = far.build(kit.draw.tubeSides);
    const { center, radius } = new THREE.Box3().setFromObject(meshes[0].mesh).getBoundingSphere(new THREE.Sphere());
    const place: Place = { x: center.x, z: center.z, radius, ready: false };
    for (const part of meshes) this.simple.push({ ...part, stadium: { place, far: true } });
    const steps = function* (this: Structures): Generator<void> {
      const shapes = new Shapes(Infinity);
      yield* buildStadium(shapes, new Walkable(), site, STANDS, this.ground, false);
      for (const part of shapes.build(kit.draw.tubeSides)) {
        this.parts.push({ ...part, stadium: { place, far: false } });
        this.group.add(part.mesh);
        if (part.sizes) this.shadow?.limitFar(part.mesh, 0);
        markStill(part.mesh);
        yield;
      }
      place.ready = true;
    };
    this.unseen.push({ x: place.x, z: place.z, radius, reach: STANDS.reach, steps: steps.bind(this) });
  }

  private highest(zone: GroundZone, x: number, z: number): number {
    // En una zona sin pisos propios, el suelo de los datos.
    const y = Math.max(...AROUND.map(([dx, dz]) => zone.at(x + dx, z + dz)?.y(x + dx, z + dz) ?? -Infinity));
    return y > -Infinity ? y : this.ground(x, z);
  }

  /** Los autos de sus parqueaderos, detrás de los de las calles modeladas (`others`). */
  parkingSpots(others: ExtraSpots): ExtraSpots {
    const join = (list: Float32Array, value: (c: { x: number; z: number; heading: number }) => number): Float32Array => Float32Array.from([...list, ...this.cars.map(value)]);
    return {
      x: join(others.x, (c) => c.x),
      z: join(others.z, (c) => c.z),
      heading: join(others.heading, (c) => c.heading),
      seed: Uint8Array.from([...others.seed, ...this.cars.map((c) => c.seed)]),
      lift: join(others.lift, () => 0),
    };
  }

  /** Las luces de sus faroles, detrás de las de los lugares modelados (`others`). */
  lanterns(others: LanternLights): LanternLights {
    const join = <T extends Float32Array | Uint8Array>(list: T, value: (l: Light) => number): T => {
      const out = new (list.constructor as new (n: number) => T)(list.length + this.lights.length);
      out.set(list);
      this.lights.forEach((l, k) => (out[list.length + k] = value(l)));
      return out;
    };
    return {
      count: others.count + this.lights.length,
      x: join(others.x, (l) => l.x),
      z: join(others.z, (l) => l.z),
      y: join(others.y, (l) => l.y),
      h: join(others.h, (l) => l.h),
      arm: join(others.arm, (l) => l.arm),
      power: join(others.power, (l) => l.power),
      spread: join(others.spread ?? new Float32Array(others.count), (l) => l.spread ?? 0),
      led: join(others.led, (l) => (l.aimed ? (l.led ? 2 : 3) : l.led ? 1 : 0)),
    };
  }

  /** De lejos, lo fino no llega al mapa de sombras. */
  castWith(shadow: CityShadow): void {
    this.shadow = shadow;
    for (const { mesh, sizes } of this.parts) if (sizes) shadow.limitFar(mesh, 0);
  }

  /** Lo que se ve desde la cámara: de cada celda, solo las barras que todavía cubren algo de un píxel. */
  update(camera: THREE.Camera): void {
    for (const { mesh, sizes, stadium, tables } of this.parts) {
      const { center, radius } = mesh.geometry.boundingSphere!;
      const away = Math.max(0, camera.position.distanceTo(center) - radius);
      if (stadium) {
        const { place, far } = stadium;
        const near = place.ready && Math.hypot(camera.position.x - place.x, camera.position.z - place.z) - place.radius < STANDS.near;
        if (near === far) {
          mesh.visible = false;
          continue;
        }
      }
      // Las tres mallas de unas mesas aparecen a la vez.
      if (tables && (!tables.ready || Math.hypot(camera.position.x - tables.x, camera.position.z - tables.z) - tables.radius > kit.draw.tables.seen)) {
        mesh.visible = false;
        continue;
      }
      mesh.castShadow = away < kit.draw.shadow[sizes ? 1 : 0];
      if (!sizes) {
        mesh.visible = away < (stadium ? STANDS.far : kit.draw.far);
        continue;
      }
      const least = thinnest(away, pixelsPerMeter.value);
      let [lo, hi] = [0, sizes.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sizes[mid] >= least) lo = mid + 1;
        else hi = mid;
      }
      (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = lo;
      mesh.visible = lo > 0;
    }
  }

  deckAt(x: number, z: number, maxY: number, hit?: DeckHit): number {
    const y = this.walk.deckAt(x, z, maxY);
    if (hit && y > -Infinity) {
      hit.y = y;
      hit.surface = kit.walk.surface;
    }
    return y;
  }

  wallTop(x: number, z: number, y: number, pass: Pass | null = null): number {
    return this.walk.wallTop(x, z, y, pass);
  }
}
