import * as THREE from 'three/webgpu';
import type { GameConfig, WorldManifest } from '../core/types';
import { nextFrame, paced } from '../core/pace';
import { contentOf } from '../core/packed';
import { download } from '../core/retry';
import { Halos } from '../render/halos';
import { type Signal, TrafficSignals } from './trafficSignals';
import { nightLight } from '../render/nightLight';
import { type DetailRange, detailAt, Fleet, prepareVehicles, SIGNAL } from '../vehicles/fleet';
import { fleetClock } from '../vehicles/fleetMaterial';
import { type VehicleType, vehicleType } from '../vehicles/models';
import { newSolid, type Pushable, type Solid, type Solids, type SolidSource, touch, type Touch } from '../vehicles/solids';
import { ZoneMix } from '../vehicles/zones';
import { EdgeGraph, indexed, STEP } from './graph';
import type { Heightmap } from './heightmap';
import { laneOffset, type StreetFit } from './streets/fit';
import { TUNNEL_FLAG } from './tunnels/roads';
import type { Tunnels } from './tunnels/tunnels';

type TrafficConfig = GameConfig['traffic'];
/** Un tipo del tráfico (config/game.json → traffic.kinds); su forma está en config/vehicles.json. */
interface VehicleKind {
  name: string;
  share: number;
  /** Clases de calle por las que va (vacío = todas). */
  classes: string[];
  speedFactor: number;
  accel: number;
  paint: string[];
  /** Para cada tanto a recoger gente. */
  stops?: boolean;
  /** Se inclina en las curvas. */
  leans?: boolean;
}
type TrafficInfo = NonNullable<WorldManifest['traffic']>;

const KMH = 1 / 3.6;
/** Cada cuánto se mira si un tramo pasa por donde no hay calle, y desde cuántos metros se cierra. */
const CLOSED_STEP = 3;
const CLOSED_LENGTH = 8;
/** Cada cuántos metros de carril se busca dónde devolver al carro trabado. */
const LANE_STEP = 4;

/** Los tipos que circulan (los de peso 0 solo aparecen estacionados). */
const running = (cfg: TrafficConfig): VehicleKind[] => cfg.kinds.filter((k) => k.share > 0);

/** Parte del tráfico que circula a la hora `hours` (0-24), interpolando la tabla por hora. */
function hourlyShare(table: readonly number[], hours: number): number {
  const h = ((hours % 24) + 24) % 24;
  const k = Math.floor(h);
  const t = h - k;
  return table[k % table.length] * (1 - t) + table[(k + 1) % table.length] * t;
}

/** Lo que el tráfico necesita del mundo: alto del suelo y de los tableros de puentes y muelles. */
export interface TrafficGround {
  heightmap: Heightmap;
  /** Tablero más alto en (x, z) por debajo de maxY (-Infinity si no hay). */
  deckAt: (x: number, z: number, maxY: number) => number;
  /** ¿Hay un muro, un poste o un auto estacionado en (x, z) para algo a la altura y? */
  walled?: (x: number, z: number, y: number) => boolean;
  /** Las calles de los túneles y su piso. */
  tunnels?: Pick<Tunnels, 'roads' | 'floorAt' | 'under'>;
}

/** Algo en la calle ante lo que el tráfico frena: el jugador a pie o su carro. */
export interface TrafficObstacle {
  x: number;
  z: number;
  radius: number;
  /** La forma exacta de un carro: nadie se le mete. */
  shape?: Solid;
  /** Se atraviesa (choques con carros apagados): quien ya lo tiene encima sigue de largo. */
  loose?: boolean;
  /** Segundos que lleva quieto: si se atraviesa, el tráfico lo espera hasta `obstacles.patience` y sigue. */
  still?: number;
}

/**
 * Red de calles (pipeline/world/traffic.py, paso `traffic`): tramos entre cruces con su eje, los
 * carriles en cada sentido, la velocidad, la clase y banderas. Además arma, por nodo, los tramos
 * por los que se puede salir (tramo·2 + 1 si es a contramano del dibujo).
 */
export class TrafficNetwork extends EdgeGraph {
  readonly forward: Uint8Array;
  readonly backward: Uint8Array;
  readonly speed: Uint8Array;
  readonly kind: Uint8Array;
  readonly flags: Uint8Array;
  /** Tráfico estimado en cada sentido (0-255, escala logarítmica; ver traffic_flow en el pipeline). */
  readonly flowForward: Uint8Array;
  readonly flowBackward: Uint8Array;
  /** Salidas de cada nodo (CSR): outStart[n]..outStart[n + 1] en outEdge. */
  outStart = new Uint32Array(0);
  outEdge = new Uint32Array(0);

  constructor(
    buffer: ArrayBuffer,
    readonly info: TrafficInfo,
    cell: number,
    /** Donde los datos ponen una calle y no la hay (el piso de un suelo propio). */
    private readonly closed: (x: number, z: number) => boolean = () => false,
  ) {
    super(buffer, info, cell);
    this.forward = this.column();
    this.backward = this.column();
    this.speed = this.column();
    this.kind = this.column();
    this.flags = this.column();
    this.flowForward = this.column();
    this.flowBackward = this.column();
    this.finish('traffic.bin');
  }

  override *index(): Generator<void> {
    yield* super.index();
    const { closed } = this;
    for (let e = 0; e < this.edges; e++) {
      if (e % STEP === STEP - 1) yield;
      let inside = 0;
      for (let k = this.start[e] + 1; k < this.start[e + 1]; k++) {
        const [ax, az, dx, dz] = [this.x[k - 1], this.z[k - 1], this.x[k] - this.x[k - 1], this.z[k] - this.z[k - 1]];
        const steps = Math.ceil(Math.hypot(dx, dz) / CLOSED_STEP);
        for (let i = 0; i < steps; i++) if (closed(ax + (dx * (i + 0.5)) / steps, az + (dz * (i + 0.5)) / steps)) inside += Math.hypot(dx, dz) / steps;
      }
      if (inside > CLOSED_LENGTH) this.forward[e] = this.backward[e] = 0;
    }
    yield;

    const E = this.edges;
    const N = this.nodes;
    const counts = new Uint32Array(N + 1);
    for (let e = 0; e < E; e++) {
      if (this.forward[e] > 0) counts[this.from[e] + 1]++;
      if (this.backward[e] > 0) counts[this.to[e] + 1]++;
    }
    for (let n = 0; n < N; n++) counts[n + 1] += counts[n];
    this.outStart = counts.slice();
    this.outEdge = new Uint32Array(counts[N]);
    const fill = counts.slice(0, N);
    for (let e = 0; e < E; e++) {
      if (this.forward[e] > 0) this.outEdge[fill[this.from[e]]++] = e * 2;
      if (this.backward[e] > 0) this.outEdge[fill[this.to[e]]++] = e * 2 + 1;
    }
  }

  /** Carriles en el sentido `back` (0 = el del dibujo, 1 = al revés). */
  lanes(e: number, back: number): number {
    return back ? this.backward[e] : this.forward[e];
  }

  /** Tráfico estimado en el sentido `back` (0-255). */
  flow(e: number, back: number): number {
    return back ? this.flowBackward[e] : this.flowForward[e];
  }
}

/** Un vehículo del tráfico. */
interface Vehicle {
  kind: number;
  color: THREE.Color;
  /** Tramo, sentido (0 = el del dibujo) y carril (0 = el de la derecha). */
  edge: number;
  back: number;
  lane: number;
  /** Distancia recorrida en el tramo, en su sentido (m), y velocidad (m/s). */
  s: number;
  v: number;
  /** Cuánto más o menos rápido que el límite le gusta ir. */
  pace: number;
  /** Cuánta distancia deja (1 = la de `driving`), aceleración que lleva (m/s²) y lado del carril que prefiere (−1..1). */
  care: number;
  push: number;
  side: number;
  /** Tramo siguiente (tramo·2 + sentido) y el anterior (para el eje trasero). */
  next: number;
  prev: number;
  /** Carril que traía en el tramo anterior (de ahí sale la curva al doblar). */
  prevLane: number;
  /** Nodo que está cruzando (-1 = ninguno) y cuánto lleva esperando turno en uno. */
  holds: number;
  waited: number;
  /** Frenando (0..1, suavizado: las luces de freno). */
  brake: number;
  /** Direccional (-1 izquierda, 1 derecha, 0 apagada). */
  signal: number;
  /** Metros rodados (giro de las ruedas), volante (rad) e inclinación en la curva (rad, motos). */
  rolled: number;
  steer: number;
  lean: number;
  /** Dónde estaba en la calle el cuadro anterior y con qué rumbo (NaN = recién aparece). */
  pathX: number;
  pathZ: number;
  heading: number;
  /**
   * Lo que le falta para llegar a su lugar tras un quiebre brusco del recorrido (esquinas muy cerradas o de
   * tramos muy cortos): se reparte en unos cuadros en vez de saltar.
   */
  slipX: number;
  slipZ: number;
  slipTurn: number;
  /**
   * Empujado por un choque: cuánto quedó corrido de su carril (m y rad), a qué velocidad se sigue corriendo,
   * segundos que le faltan para reaccionar y metros libres adelante.
   */
  shoveX: number;
  shoveZ: number;
  shoveTurn: number;
  kickX: number;
  kickZ: number;
  kickTurn: number;
  stun: number;
  room: number;
  /** El carro del jugador le cierra el paso. */
  held: boolean;
  body: Pushable;
  /** Metros hasta su próxima parada (buses; Infinity los demás) y segundos que le faltan en ella. */
  stopIn: number;
  dwell: number;
  /** Semilla de lo que varía de uno a otro (ropa, polvo) y nivel de detalle con que se dibujó. */
  wear: number;
  level: number;
  y: number;
  /** Dónde se dibujó por última vez y hacia dónde mira (para quien quiere cruzar la calle). */
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  /** Retirarlo (llegó a un callejón sin salida). */
  done: boolean;
}

/**
 * Turno de un cruce: el acceso (tramo·2 + sentido) que tiene paso, cuántos vehículos lo están
 * cruzando, desde cuándo lo tiene y cuándo pidió paso por última vez alguien de otro acceso.
 */
interface Turn {
  approach: number;
  crossing: number;
  since: number;
  waitingAt: number;
}

/** Un cruce con semáforo: hacia dónde va la calle principal (va en verde primero) y su desfase (s). */
interface Lights {
  dx: number;
  dz: number;
  offset: number;
}

/** Dos semáforos de la misma calle más cerca que esto (m) son el mismo: calles de dos calzadas partidas en nodos. */
const SAME_SIGNAL = 9;
/** A cuánto (m) de un cruce de la lista `shown` están sus nodos: una avenida de dos calzadas tiene varios. */
const SHOWN = 16;

/** Punto sobre un tramo: posición, dirección de avance (x, z) y si va sobre un puente. */
interface LanePoint {
  x: number;
  z: number;
  dx: number;
  dz: number;
  /** Ancho del carril ahí (m). */
  lane: number;
  bridge: boolean;
}

/**
 * Tráfico: carros, taxis amarillos, camionetas y buses que circulan por las calles reales
 * alrededor del jugador (pipeline, paso `traffic`), por la derecha y en su carril.
 *
 * - Aparecen en calles a menos de `radius` m (más en las vías de más tráfico: `density`
 *   vehículos por km de carril según la clase, por lo transitado de cada tramo según el
 *   pipeline, `flow`, y por la hora, `hourly`), fuera de la vista si están cerca, y se retiran
 *   al quedar lejos.
 * - Manejan con el modelo del conductor inteligente (IDM): aceleran hasta su velocidad (el
 *   límite de la calle por su ritmo), frenan para no alcanzar al de adelante y para doblar
 *   (la velocidad de curva sale de la aceleración lateral cómoda) y se detienen ante el jugador.
 * - En los cruces (nodos con tres o más tramos) pasan por turnos de acceso, como un semáforo
 *   que se adapta (ver enter).
 *   Donde se cruzan dos calles principales hay además semáforo: las dos direcciones se turnan, y los
 *   que van en rojo esperan en fila antes de la calle que cruzan (es un supuesto: OSM no trae sus tiempos).
 * - Al llegar a un cruce eligen salida al azar, pesada por lo transitada que es cada calle y
 *   por seguir derecho; en un callejón sin salida dan la vuelta, o se retiran si no pueden.
 * - Al doblar siguen un arco entre los dos carriles, con el volante y la direccional puestos; los buses
 *   paran cada tanto en el carril de la derecha.
 * - Qué tipos hay depende del barrio (`zones`). Se dibujan con las mallas de vehicles/fleet.ts, y de
 *   noche con halos que se ven de lejos, solo del lado al que apuntan.
 */
export class Traffic {
  readonly group = new THREE.Group();
  /** Los carros (en `group` van también los semáforos). */
  get cars(): THREE.Object3D {
    return this.fleet.group;
  }
  private readonly kinds: VehicleKind[];
  private readonly types: VehicleType[];
  private readonly fleet: Fleet;
  private readonly zones: ZoneMix;
  private readonly detail: DetailRange;
  private readonly vehicles: Vehicle[] = [];
  /** Cruce (nodo) → a qué acceso le toca pasar. */
  private readonly turns = new Map<number, Turn>();
  /** Semáforo de cada cruce visto (null = no tiene) y, por acceso, media calzada de la calle que cruza (m). */
  private readonly lights = new Map<number, Lights | null>();
  private readonly widths = new Map<number, number>();
  /** Reloj de la simulación (s), para la duración de los turnos. */
  private clock = 0;
  /** Vehículos por tramo y sentido (tramo·2 + sentido), ordenados por avance en cada cuadro. */
  private readonly lanesOf = new Map<number, Vehicle[]>();
  private readonly spareLists: Vehicle[][] = [];
  /** Lo más cercano adelante del vehículo que se está moviendo: distancia libre y su velocidad. */
  private gap = Infinity;
  private lead = 0;
  private readonly pool: Vehicle[][] = [];
  /** Tramos cercanos al último centro y su peso para aparecer (acumulado). */
  private readonly candidates: number[] = [];
  private readonly seen = new Set<number>();
  private weights = new Float64Array(0);
  private expected = 0;
  private readonly center = new THREE.Vector2(Infinity, Infinity);
  private filled = false;
  /** Llega con la imagen ya a la vista: nadie aparece delante del jugador, van entrando desde donde no se ve. */
  late = false;
  private readonly density: Float32Array;
  /** Multiplicador de la densidad según el tráfico estimado del tramo (índice 0-255, ver `flow`). */
  private readonly flowFactor: Float32Array;
  private readonly allowed: boolean[][];
  private readonly haloPositions: Float32Array;
  private readonly haloTints: Float32Array;
  private readonly haloFacing: Float32Array;
  private readonly halos: Halos;
  private readonly haloLights: THREE.InstancedBufferAttribute[];
  private readonly frustum = new THREE.Frustum();
  private readonly signals: TrafficSignals;
  /** Cuándo volver a parar los postes (s del reloj): el suelo de un lugar nuevo tarda en llegar. */
  private replant: number[] = [];

  private constructor(
    readonly net: TrafficNetwork,
    private readonly cfg: TrafficConfig,
    private readonly ground: TrafficGround,
    fog: GameConfig['render']['fog'],
    private readonly fit: StreetFit | null,
  ) {
    const { info } = net;
    this.kinds = running(cfg);
    this.group.name = 'traffic';
    const densities = cfg.density as Record<string, number>;
    this.density = Float32Array.from(info.classes, (name) => densities[name] ?? 0);
    const fl = cfg.flow;
    this.flowFactor = Float32Array.from({ length: 256 }, (_, k) => fl.min + (fl.max - fl.min) * Math.pow(k / 255, fl.gamma));
    // Qué tipos pueden circular por cada clase de calle (los buses, solo por las avenidas).
    this.allowed = this.kinds.map((k) => {
      const only = k.classes;
      return info.classes.map((name) => only.length === 0 || only.includes(name));
    });

    const max = cfg.maxVehicles;
    const names = this.kinds.map((k) => k.name);
    this.types = names.map(vehicleType);
    this.zones = new ZoneMix(names);
    this.detail = cfg.detail;
    this.fleet = new Fleet('traffic', names, [cfg.detail.nearest, max, max]);
    this.group.add(this.fleet.group);
    for (let k = 0; k < names.length; k++) this.pool.push([]);

    // Halos de faros y luces de atrás: cuatro por vehículo.
    const lights = max * 4;
    this.haloPositions = new Float32Array(lights * 3);
    this.haloTints = new Float32Array(lights * 3);
    this.haloFacing = new Float32Array(lights * 3);
    const dynamic = (array: Float32Array): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(array, 3);
    const [center, tint, facing] = (this.haloLights = [this.haloPositions, this.haloTints, this.haloFacing].map(dynamic));
    this.halos = new Halos({ center, tint, facing }, cfg.lights.halo, fog, cfg.lights.facing);
    this.halos.show(0);
    this.halos.name = 'traffic-lights';
    this.group.add(this.halos);
    this.signals = new TrafficSignals(cfg.signals);
    this.group.add(this.signals.group);
  }

  /** Las calles, con sus puntos: también las dibuja el mapa del HUD, que no espera a los carros. */
  static async streets(baseUrl: string, manifest: WorldManifest, cfg: TrafficConfig, ground: TrafficGround, budgetMs: number): Promise<TrafficNetwork | null> {
    const info = manifest.traffic;
    if (!info) return null;
    const net = { buffer: await contentOf(await download(new URL(info.url, baseUrl)), info.packed), info };
    const { buffer, info: all } = ground.tunnels ? await paced(ground.tunnels.roads(net.buffer, info), budgetMs) : net;
    const zones = ground.heightmap.grounds?.zones ?? [];
    const closed = (x: number, z: number): boolean => {
      for (const zone of zones) {
        const floor = zone.at(x, z);
        if (floor) return floor.level.kind !== 'road';
      }
      return false;
    };
    const network = new TrafficNetwork(buffer, all, cfg.cell, closed);
    await paced(network.place(), budgetMs);
    return network;
  }

  static async load(
    streets: Promise<TrafficNetwork | null>,
    cfg: TrafficConfig,
    ground: TrafficGround,
    fog: GameConfig['render']['fog'],
    fit: StreetFit | null,
    budgetMs: number,
  ): Promise<Traffic | null> {
    const network = await streets;
    if (!network) return null;
    await fit?.whole();
    fit?.fitLanes([network.forward, network.backward]);
    await Promise.all([indexed(network, budgetMs), prepareVehicles(running(cfg).map((k) => k.name))]);
    await nextFrame();
    return new Traffic(network, cfg, ground, fog, fit);
  }

  /** Los postes de sus semáforos son sólidos para el carro (ver vehicles/solids.ts). */
  get posts(): SolidSource {
    return this.signals;
  }

  /** Puntos de los carriles a menos de `reach` m, del más cercano al más lejano, con el rumbo de su marcha (0 = −z). */
  lanesNear(x: number, z: number, reach: number): { x: number; z: number; heading: number }[] {
    const { net } = this;
    const edges: number[] = [];
    const found: { x: number; z: number; heading: number; d: number }[] = [];
    net.near(x, z, reach, edges, new Set());
    for (const e of edges) {
      for (const back of [0, 1]) {
        for (let lane = 0; lane < net.lanes(e, back); lane++) {
          for (let s = 1; s < net.length[e]; s += LANE_STEP) {
            this.pointAt(e, back, lane, s, _p);
            const d = Math.hypot(_p.x - x, _p.z - z);
            if (d < reach) found.push({ x: _p.x, z: _p.z, heading: Math.atan2(-_p.dx, -_p.dz), d });
          }
        }
      }
    }
    return found.sort((a, b) => a.d - b.d);
  }

  /** ¿Hay un vehículo a menos de `reach` m? */
  busy(x: number, z: number, reach: number): boolean {
    return this.vehicles.some((v) => Math.hypot(v.x - x, v.z - z) < reach + this.types[v.kind].length / 2);
  }

  /** Vehículos circulando ahora. */
  get count(): number {
    return this.vehicles.length;
  }

  /**
   * ¿Se puede cruzar la calle de (x0, z0) a (x1, z1)? No si hay un vehículo encima del cruce (a
   * menos de `near` m) o uno andando (a más de `moving` m/s) que se le acerca desde menos de
   * `clear` m.
   */
  clearOf(x0: number, z0: number, x1: number, z1: number, clear: number, near: number, moving: number): boolean {
    const ex = x1 - x0;
    const ez = z1 - z0;
    const len2 = ex * ex + ez * ez;
    for (const v of this.vehicles) {
      const u = len2 > 0 ? THREE.MathUtils.clamp(((v.x - x0) * ex + (v.z - z0) * ez) / len2, 0, 1) : 0;
      // Del vehículo al punto más cercano del cruce.
      const px = x0 + u * ex - v.x;
      const pz = z0 + u * ez - v.z;
      const d = Math.hypot(px, pz);
      if (d < near) return false;
      if (d < clear && v.v > moving && px * v.dirX + pz * v.dirZ > 0) return false;
    }
    return true;
  }

  /**
   * Cada cuadro: elige las calles cercanas (al moverse), retira a los lejanos, hace aparecer a
   * los que faltan (menos de madrugada y más en las horas pico: `hourly`, por hora del día),
   * mueve a todos y los dibuja. `obstacles`: el jugador y su carro.
   */
  update(
    dt: number,
    focusX: number,
    focusZ: number,
    camera: THREE.PerspectiveCamera,
    obstacles: TrafficObstacle[],
    hours: number,
  ): void {
    const cfg = this.cfg;
    const jumped = Math.hypot(focusX - this.center.x, focusZ - this.center.y) > cfg.radius;
    if (jumped) this.clear();
    if (jumped || Math.hypot(focusX - this.center.x, focusZ - this.center.y) > cfg.recenter) this.gather(focusX, focusZ);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(_matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

    // Retirar a los lejanos y a los que terminaron.
    const far = cfg.radius + cfg.hysteresis;
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      this.pointAt(v.edge, v.back, v.lane, v.s, _p);
      if (v.done || Math.hypot(_p.x - focusX, _p.z - focusZ) > far) this.remove(i);
    }
    // Aparecer a los que faltan (todos de una vez al llegar a un lugar nuevo).
    const target = Math.min(cfg.maxVehicles, Math.round(this.expected * hourlyShare(cfg.hourly, hours)));
    const atOnce = !this.filled && !this.late;
    const tries = atOnce ? target : cfg.spawnPerFrame;
    for (let t = 0; t < tries && this.vehicles.length < target; t++) this.spawn(camera, atOnce, obstacles);
    this.filled = true;
    this.late = false;

    this.clock += dt;
    fleetClock.value = this.clock % 1000;
    if (this.replant.length && this.clock >= this.replant[0]) {
      this.replant.shift();
      this.plantSignals();
    }
    this.signals.update();
    this.sortLanes();
    for (const v of this.vehicles) this.drive(v, dt, obstacles);
    this.draw(dt, camera);
  }

  /** Saca a todos (al saltar a otro lugar). */
  private clear(): void {
    for (let i = this.vehicles.length - 1; i >= 0; i--) this.remove(i);
    this.turns.clear();
    this.filled = false;
  }

  /**
   * Calles a menos de `radius` de (x, z), con su peso para aparecer: los vehículos que les tocan
   * según el largo de carril que queda dentro del radio (los tramos largos, como un puente, solo
   * cuentan su parte cercana).
   */
  private gather(x: number, z: number): void {
    this.center.set(x, z);
    const net = this.net;
    const r2 = this.cfg.radius * this.cfg.radius;
    net.near(x, z, this.cfg.radius, this.candidates, this.seen);
    if (this.weights.length < this.candidates.length) this.weights = new Float64Array(this.candidates.length * 2);
    let total = 0;
    for (let i = 0; i < this.candidates.length; i++) {
      const e = this.candidates[i];
      let inside = 0;
      for (let k = net.start[e] + 1; k < net.start[e + 1]; k++) {
        const mx = (net.x[k] + net.x[k - 1]) / 2 - x;
        const mz = (net.z[k] + net.z[k - 1]) / 2 - z;
        if (mx * mx + mz * mz <= r2) inside += net.arc[k] - net.arc[k - 1];
      }
      const f = this.flowFactor;
      const lanes = net.forward[e] * f[net.flowForward[e]] + net.backward[e] * f[net.flowBackward[e]];
      total += ((inside * lanes) / 1000) * this.density[net.kind[e]];
      this.weights[i] = total;
    }
    this.expected = total;
    this.replant = this.cfg.signals.settle.map((after) => this.clock + after);
  }

  /** Un poste por cada acceso con semáforo, en la vereda de su derecha y antes de la calle que cruza. */
  private plantSignals(): void {
    const net = this.net;
    const found: Signal[] = [];
    const missed: number[] = [];
    const into = new Map<number, number[]>();
    for (const e of this.candidates) {
      for (const back of [0, 1]) {
        if (!net.lanes(e, back)) continue;
        const node = net.endNode(e, back);
        const list = into.get(node);
        if (list) list.push(e * 2 + back);
        else into.set(node, [e * 2 + back]);
      }
    }
    for (const e of this.candidates) {
      for (const back of [0, 1]) {
        if (!net.lanes(e, back)) continue;
        const lights = this.lightsAt(net.endNode(e, back));
        if (!lights || (net.flags[e] & net.info.flags.bridge) !== 0) continue;
        if (this.beforeCrossing(e * 2 + back, into, 0) && !this.plantSignal(lights, found, false)) missed.push(e * 2 + back);
      }
    }
    // Junto a donde sube la vereda puede quedar otra calle, sin sitio: un cruce sin ningún poste se busca desde el carril, y si no más atrás.
    for (const further of this.cfg.signals.further) {
      for (const code of missed) {
        if (further) {
          this.pointAt(code >> 1, code & 1, 0, net.length[code >> 1], _p);
          if (found.some((o) => Math.hypot(o.x - _p.x, o.z - _p.z) < this.cfg.signals.apart)) continue;
        }
        if (this.beforeCrossing(code, into, further)) this.plantSignal(this.lightsAt(net.endNode(code >> 1, code & 1))!, found, true);
      }
    }
    const { x, y } = this.center;
    found.sort((a, b) => Math.hypot(a.x - x, a.z - y) - Math.hypot(b.x - x, b.z - y));
    this.signals.place(found);
  }

  /**
   * Dónde va el poste de un acceso (queda en `_p`): antes de la calle que cruza, y `further` m más atrás. Si el último tramo es más corto
   * que eso, en el que viene derecho hacia él. Falso si entre los dos hay otro cruce con semáforo (las dos calzadas de una avenida): ya tiene el suyo.
   */
  private beforeCrossing(code: number, into: Map<number, number[]>, further: number): boolean {
    const net = this.net;
    const { shortest, stand } = this.cfg.signals;
    let L = net.length[code >> 1];
    let left = this.acrossOf(code, net.endNode(code >> 1, code & 1)) + stand + further;
    if (L >= shortest) {
      if (!further) left = Math.min(left, L * 0.45);
    } else if (this.lightsAt(net.endNode(code >> 1, 1 - (code & 1)))) return false;
    for (let hop = 0; left >= L; hop++) {
      const node = net.endNode(code >> 1, 1 - (code & 1));
      if (hop === 4 || this.lightsAt(node)) return false;
      this.pointAt(code >> 1, code & 1, 0, 0, _a);
      let straight = 0.8;
      let next = -1;
      for (const c of into.get(node) ?? []) {
        if (c >> 1 === code >> 1) continue;
        this.pointAt(c >> 1, c & 1, 0, net.length[c >> 1], _b);
        const dot = _a.dx * _b.dx + _a.dz * _b.dz;
        if (dot > straight) [straight, next] = [dot, c];
      }
      if (next < 0 || (net.flags[next >> 1] & net.info.flags.bridge) !== 0) return false;
      left -= L;
      code = next;
      L = net.length[code >> 1];
    }
    this.pointAt(code >> 1, code & 1, 0, L - left, _p);
    return true;
  }

  /** El poste de un acceso, a la derecha de `_p`; falso si ahí no hay dónde. Con `alone`, solo si no hay otro cerca, y junto al carril. */
  private plantSignal(lights: Lights, found: Signal[], alone: boolean): boolean {
    const { reach, radius, place, apart, hooks } = this.cfg.signals;
    if (Math.hypot(_p.x - this.center.x, _p.z - this.center.y) > radius - (alone ? apart : 0)) return true;
    // Desde el carril de la derecha hacia afuera, hasta donde sube la vereda.
    let out = _p.lane / 2;
    if (!alone) {
      while (out < 5 && this.ground.heightmap.rise(_p.x - _p.dz * out, _p.z + _p.dx * out) < 0.08) out += 0.2;
      if (out >= 5) out = _p.lane / 2;
    }
    out += place.inset;
    let [x, z] = [_p.x - _p.dz * out, _p.z + _p.dx * out];
    if (this.fit) {
      // La regla de todo lo que va en la vereda; si a su derecha no hay dónde, no se pone.
      const spot = this.fit.spot(x, z, place);
      if (!spot) return false;
      out = (_p.z - spot.z) * -_p.dx - (spot.x - _p.x) * _p.dz;
      if (out < _p.lane / 2 || out > reach + _p.lane) return false;
      ({ x, z } = spot);
    }
    if (alone && found.some((o) => Math.hypot(o.x - x, o.z - z) < apart)) return false;
    if (found.some((o) => o.dx * _p.dx + o.dz * _p.dz > 0.7 && Math.hypot(o.x - x, o.z - z) < SAME_SIGNAL)) return true;
    const main = Math.abs(_p.dx * lights.dx + _p.dz * lights.dz) >= 0.7;
    found.push({ x, y: this.ground.heightmap.ground(x, z), z, dx: _p.dx, dz: _p.dz, reach: Math.min(reach, out + _p.lane * 0.5), hook: hooks.some(([a, b, r]) => Math.hypot(a - x, b - z) < r), light: () => this.lightOf(lights, main) });
    return true;
  }

  /** 0 = rojo, 1 = amarillo (los últimos segundos del verde), 2 = verde. */
  private lightOf(lights: Lights, main: boolean): number {
    const { green, allRed } = this.cfg.junction.lights;
    const t = (this.clock + lights.offset + (main ? 0 : green + allRed)) % (2 * (green + allRed));
    return t >= green ? 0 : t > green - this.cfg.signals.amber ? 1 : 2;
  }

  private remove(i: number): void {
    const v = this.vehicles[i];
    this.release(v);
    this.vehicles[i] = this.vehicles[this.vehicles.length - 1];
    this.vehicles.pop();
    this.pool[v.kind].push(v);
  }

  /** Un vehículo nuevo en una calle cercana al azar (fuera de la vista si está cerca). */
  private spawn(camera: THREE.Camera, anywhere: boolean, obstacles: readonly TrafficObstacle[]): void {
    const n = this.candidates.length;
    if (!n) return;
    const net = this.net;
    const cfg = this.cfg;
    const total = this.weights[n - 1];
    if (!(total > 0)) return;
    // Tramo al azar según su peso (búsqueda binaria en el acumulado).
    const r = Math.random() * total;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.weights[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    const e = this.candidates[lo];
    // Sentido según sus carriles y el tráfico estimado de cada uno.
    const wF = net.forward[e] * this.flowFactor[net.flowForward[e]];
    const wB = net.backward[e] * this.flowFactor[net.flowBackward[e]];
    const back = Math.random() * (wF + wB) < wF ? 0 : 1;
    const lanes = net.lanes(e, back);
    if (!lanes) return;
    const kind = this.pickKind(net.kind[e]);
    if (kind < 0) return;
    const length = this.types[kind].length;
    const L = net.length[e];
    if (L < length + cfg.minSpacing) return;
    const own = this.kinds[kind];
    const lane = own.stops ? 0 : Math.floor(Math.random() * lanes);
    const s = length / 2 + Math.random() * (L - length);
    // Lejos de los demás de ese carril.
    for (const other of this.vehicles) {
      if (other.edge === e && other.back === back && other.lane === lane && Math.abs(other.s - s) < (length + this.types[other.kind].length) / 2 + cfg.minSpacing) return;
    }
    this.pointAt(e, back, lane, s, _p);
    // Solo la parte del tramo dentro del radio (la que contó gather).
    if (Math.hypot(_p.x - this.center.x, _p.z - this.center.y) > cfg.radius) return;
    const tunnel = (net.flags[e] & TUNNEL_FLAG) !== 0;
    const street = (tunnel && this.ground.tunnels?.under(_p.x, _p.z)) || this.ground.heightmap.sample(_p.x, _p.z);
    // Nunca encima del jugador ni de su carro.
    if (obstacles.some((o) => Math.hypot(_p.x - o.x, _p.z - o.z) < length / 2 + o.radius + cfg.minSpacing)) return;
    if (!anywhere) {
      _v.set(_p.x, street, _p.z);
      if (_v.distanceTo(camera.position) < cfg.popDistance && this.frustum.containsPoint(_v)) return;
    }
    const v = this.pool[kind].pop() ?? this.blank();
    v.kind = kind;
    const colors = this.zones.paint(kind, this.center.x, this.center.y) ?? this.kinds[kind].paint;
    v.color.set(colors[Math.floor(Math.random() * colors.length)]);
    v.edge = e;
    v.back = back;
    v.lane = lane;
    v.s = s;
    v.pace = cfg.driving.pace[0] + Math.random() * (cfg.driving.pace[1] - cfg.driving.pace[0]);
    v.care = between(cfg.driving.care);
    v.push = 0;
    v.side = Math.random() * 2 - 1;
    v.v = this.cruise(v) * cfg.driving.startShare;
    v.prev = -1;
    v.prevLane = lane;
    v.holds = -1;
    v.waited = 0;
    v.brake = 0;
    v.signal = 0;
    v.rolled = Math.random() * 10;
    v.steer = 0;
    v.lean = 0;
    v.pathX = NaN;
    v.slipX = v.slipZ = v.slipTurn = 0;
    v.shoveX = v.shoveZ = v.shoveTurn = v.kickX = v.kickZ = v.kickTurn = v.stun = 0;
    v.room = Infinity;
    v.held = false;
    v.heading = Math.atan2(-_p.dz, _p.dx);
    this.nextStop(v);
    v.wear = Math.floor(Math.random() * 60) + Math.random() * cfg.wear;
    v.level = -1;
    v.done = false;
    // Sobre un puente, el tablero más alto; si no, el suelo (aunque pase un puente por encima).
    const bridge = (net.flags[e] & net.info.flags.bridge) !== 0;
    v.y = this.surface(_p.x, _p.z, bridge ? Infinity : street + cfg.climb);
    v.x = _p.x;
    v.z = _p.z;
    v.dirX = _p.dx;
    v.dirZ = _p.dz;
    v.next = this.choose(v);
    this.vehicles.push(v);
  }

  private blank(): Vehicle {
    const v = { color: new THREE.Color() } as Vehicle;
    v.body = { push: (ix, iz, x, z, moveX, moveZ) => this.bump(v, ix, iz, x, z, moveX, moveZ) };
    return v;
  }

  private massOf(v: Vehicle): number {
    const { length, width, height } = this.types[v.kind];
    return length * width * height * this.cfg.crash.density;
  }

  /** Los vehículos cercanos como cajas que se pueden empujar (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const v of this.vehicles) {
      const { length, width, height } = this.types[v.kind];
      const r = reach + length / 2;
      if (Math.abs(v.x - x) > r || Math.abs(v.z - z) > r) continue;
      const s = out.box('cars', v.x, v.z, v.dirX, v.dirZ, length / 2, width / 2, v.y, v.y + height);
      s.vx = v.dirX * v.v + v.kickX;
      s.vz = v.dirZ * v.v + v.kickZ;
      s.mass = this.massOf(v);
      s.owner = v.body;
    }
  }

  /** Lo chocaron: a lo largo de la calle cambia de velocidad; de costado se corre un poco y se queda frenado un rato. */
  private bump(v: Vehicle, ix: number, iz: number, x: number, z: number, moveX: number, moveZ: number): boolean {
    const { most, spin, seconds } = this.cfg.crash;
    const m = this.massOf(v);
    const { length } = this.types[v.kind];
    const along = (ix * v.dirX + iz * v.dirZ) / m;
    v.v = THREE.MathUtils.clamp(v.v + along, 0, Math.max(v.v, most));
    v.kickX = THREE.MathUtils.clamp(v.kickX + ix / m - v.dirX * along, -most, most);
    v.kickZ = THREE.MathUtils.clamp(v.kickZ + iz / m - v.dirZ * along, -most, most);
    const lever = (z - v.z) * ix - (x - v.x) * iz;
    v.kickTurn = THREE.MathUtils.clamp(v.kickTurn + (lever * 12) / (m * length * length), -spin, spin);
    v.stun = seconds;
    // Lo que se corre para dejar de tocarse: adelante, por su carril y sin encimarse al que sigue.
    const ahead = THREE.MathUtils.clamp(moveX * v.dirX + moveZ * v.dirZ, 0, Math.max(0, v.room - 0.3));
    v.s += ahead;
    v.room -= ahead;
    const back = moveX * v.dirX + moveZ * v.dirZ;
    // Marcha atrás no va.
    return this.shove(v, moveX - v.dirX * back, moveZ - v.dirZ * back, 0) && Math.abs(back - ahead) < Math.hypot(moveX, moveZ) * 0.5;
  }

  /** Lo corre de costado, sin pasar de `reach` m ni meterlo en una pared; falso si no se pudo. */
  private shove(v: Vehicle, dx: number, dz: number, turn: number): boolean {
    const { reach, maxTurn } = this.cfg.crash;
    const nx = v.shoveX + dx;
    const nz = v.shoveZ + dz;
    const nt = THREE.MathUtils.clamp(v.shoveTurn + turn, -maxTurn, maxTurn);
    const far = Math.hypot(nx, nz);
    if (far > reach && far > Math.hypot(v.shoveX, v.shoveZ)) return false;
    const { walled } = this.ground;
    if (walled) {
      const { length, width } = this.types[v.kind];
      const [c, s] = [Math.cos(nt - v.shoveTurn), Math.sin(nt - v.shoveTurn)];
      const [ux, uz] = [v.dirX * c + v.dirZ * s, v.dirZ * c - v.dirX * s];
      for (const l of [-0.5, 0, 0.5]) {
        for (const w of SIDES) {
          const x = v.x + dx + ux * l * length - uz * w * width * 0.5;
          const z = v.z + dz + uz * l * length + ux * w * width * 0.5;
          if (walled(x, z, v.y + 0.5)) return false;
        }
      }
    }
    v.x += dx;
    v.z += dz;
    v.shoveX = nx;
    v.shoveZ = nz;
    v.shoveTurn = nt;
    return true;
  }

  /** Corrido como está, ¿su frente va a dar contra una pared? */
  private pinched(v: Vehicle): boolean {
    const { length, width } = this.types[v.kind];
    const at = length / 2 + 1.5;
    return SIDES.some((w) => this.ground.walled?.(v.x + v.dirX * at - v.dirZ * w * width * 0.6, v.z + v.dirZ * at + v.dirX * w * width * 0.6, v.y + 0.5) ?? false);
  }

  /** Cada cuadro de uno chocado: se sigue corriendo hasta frenar y, ya andando, vuelve a su carril. */
  private recover(v: Vehicle, dt: number): void {
    const { friction, back, hurry } = this.cfg.crash;
    if (v.kickX || v.kickZ || v.kickTurn) {
      const speed = Math.max(Math.hypot(v.kickX, v.kickZ), Math.abs(v.kickTurn));
      const keep = speed > 0.05 && this.shove(v, v.kickX * dt, v.kickZ * dt, v.kickTurn * dt) ? Math.max(0, 1 - (friction * dt) / speed) : 0;
      v.kickX *= keep;
      v.kickZ *= keep;
      v.kickTurn *= keep;
    }
    if (v.stun > 0) v.stun -= dt;
    else if (!v.held && (v.shoveX || v.shoveZ || v.shoveTurn)) {
      // Si por su costado viene una pared, vuelve al carril enseguida.
      const keep = Math.exp(-dt * (v.v / back + (v.v > 0 && this.pinched(v) ? hurry : 0)));
      v.shoveX *= keep;
      v.shoveZ *= keep;
      v.shoveTurn *= keep;
      if (Math.abs(v.shoveX) + Math.abs(v.shoveZ) + Math.abs(v.shoveTurn) < 1e-3) v.shoveX = v.shoveZ = v.shoveTurn = 0;
    }
  }

  /** ¿Avanzar un poco más lo metería en `shape` (el carro del jugador)? */
  private against(v: Vehicle, shape: Solid): boolean {
    const { length, width, height } = this.types[v.kind];
    const reach = length / 2 + shape.halfLength + 1;
    if (Math.abs(shape.x - v.x) > reach || Math.abs(shape.z - v.z) > reach || shape.low > v.y + height || shape.high < v.y) return false;
    const { ahead } = this.cfg.crash;
    _box.x = v.x + v.dirX * (ahead / 2);
    _box.z = v.z + v.dirZ * (ahead / 2);
    _box.dirX = v.dirX;
    _box.dirZ = v.dirZ;
    _box.halfLength = (length + ahead) / 2;
    _box.halfWidth = width / 2;
    // Solo si está adelante: rozándolo de costado o ya pasado, puede irse.
    return (shape.x - v.x) * v.dirX + (shape.z - v.z) * v.dirZ > -length / 4 && touch(_box, shape, 0, _touch) && _touch.nx * v.dirX + _touch.nz * v.dirZ < 0.3;
  }

  /** Tipo de vehículo al azar según `share`, entre los que pueden ir por esa clase de calle. */
  private pickKind(cls: number): number {
    let total = 0;
    const weights = this.zones.at(this.center.x, this.center.y);
    for (let k = 0; k < this.kinds.length; k++) if (this.allowed[k][cls]) total += this.kinds[k].share * weights[k];
    let r = Math.random() * total;
    for (let k = 0; k < this.kinds.length; k++) {
      if (!this.allowed[k][cls]) continue;
      r -= this.kinds[k].share * weights[k];
      if (r <= 0) return k;
    }
    return -1;
  }

  /** Velocidad a la que quiere ir en su tramo (m/s). */
  private cruise(v: Vehicle): number {
    return this.net.speed[v.edge] * KMH * v.pace * this.kinds[v.kind].speedFactor;
  }

  /**
   * Salida al llegar al final del tramo: al azar entre las del nodo, pesadas por lo transitada
   * que es cada calle y por seguir derecho; la vuelta en U solo si no hay otra.
   */
  private choose(v: Vehicle): number {
    const net = this.net;
    const node = net.endNode(v.edge, v.back);
    this.pointAt(v.edge, v.back, 0, net.length[v.edge], _p);
    const dx = _p.dx;
    const dz = _p.dz;
    let total = 0;
    const reverse = v.edge * 2 + (1 - v.back);
    for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
      const code = net.outEdge[k];
      if (code === reverse) continue;
      total += this.exitWeight(code, dx, dz);
    }
    if (total <= 0) {
      // Callejón sin salida: vuelta en U si la calle es de doble sentido.
      return net.lanes(v.edge, 1 - v.back) > 0 ? reverse : -1;
    }
    let r = Math.random() * total;
    for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
      const code = net.outEdge[k];
      if (code === reverse) continue;
      r -= this.exitWeight(code, dx, dz);
      if (r <= 0) return code;
    }
    return -1;
  }

  private exitWeight(code: number, dx: number, dz: number): number {
    const net = this.net;
    const e = code >> 1;
    const back = code & 1;
    this.pointAt(e, back, 0, 0, _q);
    const straight = Math.max(dx * _q.dx + dz * _q.dz, 0);
    const flow = this.flowFactor[net.flow(e, back)];
    return this.density[net.kind[e]] * flow * net.lanes(e, back) * (1 + this.cfg.driving.straightBias * straight);
  }

  /** Vehículos de cada tramo y sentido, ordenados por avance. */
  private sortLanes(): void {
    for (const list of this.lanesOf.values()) {
      list.length = 0;
      this.spareLists.push(list);
    }
    this.lanesOf.clear();
    for (const v of this.vehicles) {
      const key = v.edge * 2 + v.back;
      let list = this.lanesOf.get(key);
      if (!list) {
        list = this.spareLists.pop() ?? [];
        this.lanesOf.set(key, list);
      }
      list.push(v);
    }
    for (const list of this.lanesOf.values()) if (list.length > 1) list.sort(byProgress);
  }

  /** Anota lo que hay adelante si es lo más cercano hasta ahora. */
  private consider(gap: number, speed: number): void {
    if (gap < this.gap) {
      this.gap = gap;
      this.lead = speed;
    }
  }

  /** Avanza un vehículo: IDM contra lo que tenga adelante (vehículo, cruce ocupado, jugador o curva). */
  private drive(v: Vehicle, dt: number, obstacles: TrafficObstacle[]): void {
    const net = this.net;
    const cfg = this.cfg;
    const d = cfg.driving;
    const j = cfg.junction;
    const kind = this.kinds[v.kind];
    const { length } = this.types[v.kind];
    const L = net.length[v.edge];
    const toEnd = L - v.s;
    let v0 = this.cruise(v);
    // Distancia libre y velocidad de lo que va adelante (Infinity = nada).
    this.gap = Infinity;
    this.lead = 0;

    // El de adelante en el mismo carril (en este tramo o, si no hay, en el siguiente).
    const here = this.lanesOf.get(v.edge * 2 + v.back);
    let ahead: Vehicle | null = null;
    if (here) {
      for (const o of here) {
        if (o !== v && o.lane === v.lane && o.s > v.s) {
          ahead = o;
          break;
        }
      }
    }
    if (ahead) this.consider(ahead.s - v.s - (length + this.types[ahead.kind].length) / 2, ahead.v);
    else if (v.next >= 0) {
      const there = this.lanesOf.get(v.next);
      const lanes = net.lanes(v.next >> 1, v.next & 1);
      const lane = Math.min(v.lane, lanes - 1);
      if (there) {
        for (const o of there) {
          if (o.lane === lane) {
            this.consider(toEnd + o.s - (length + this.types[o.kind].length) / 2, o.v);
            break;
          }
        }
      }
    }

    v.room = this.gap;
    if (v.stun > 0) this.consider(0.05, 0);

    // Cruce: al acercarse pide paso (ver enter); sin él, se detiene antes. (Sin salida: sigue
    // hasta el final y se retira.)
    const node = net.endNode(v.edge, v.back);
    if (v.next >= 0 && net.degree[node] >= j.minDegree && v.holds !== node && toEnd < j.lights.notice) {
      // Se detiene antes de la calle que cruza (si en el tramo no cabe, lo más atrás que pueda).
      const line = Math.min(this.acrossOf(v.edge * 2 + v.back, node), Math.max(L - length - j.stopGap, 0));
      const rest = toEnd - length / 2 - line - j.stopGap;
      // En rojo para, salvo que ya esté encima o tenga que frenar muy fuerte.
      const red = rest > -1 && L > length + line && this.isRed(v, node) && v.v * v.v < 2 * d.decel * Math.max(rest, 0.5);
      if (red) this.consider(rest, 0);
      else if (toEnd < j.approach + line) {
        if (this.enter(v, node)) v.waited = 0;
        else {
          this.consider(rest, 0);
          if (v.v < d.stopped) v.waited += dt;
        }
      }
    }

    if (v.stopIn < Infinity) this.serve(v, toEnd, dt);

    // Curva al doblar: la velocidad a la que la aceleración lateral es cómoda.
    if (v.next >= 0) {
      this.pointAt(v.edge, v.back, 0, L, _p);
      this.pointAt(v.next >> 1, v.next & 1, 0, 0, _q);
      const cos = THREE.MathUtils.clamp(_p.dx * _q.dx + _p.dz * _q.dz, -1, 1);
      const half = Math.acos(cos) / 2;
      if (half > d.signalTurn && toEnd < d.signalDistance) v.signal = _q.dz * _p.dx - _q.dx * _p.dz > 0 ? 1 : -1;
      else if (v.s > length && !v.dwell) v.signal = 0;
      if (half > 1e-3) {
        // Radio del arco que empieza a `cornerLength` m de la esquina: esa distancia / tan(ángulo / 2).
        const turn = Math.sqrt((d.lateralAccel * d.cornerLength) / Math.tan(half));
        v0 = Math.min(v0, Math.sqrt(turn * turn + 2 * d.comfort * Math.max(toEnd - length / 2, 0)));
      }
    }

    // El jugador (o su carro) en el carril, adelante.
    this.pointAt(v.edge, v.back, v.lane, v.s, _p);
    let held = false;
    for (const o of obstacles) {
      if (o.loose && (o.still ?? 0) > cfg.obstacles.patience) continue;
      if (o.shape && !o.loose && this.against(v, o.shape)) held = true;
      const rx = o.x - _p.x;
      const rz = o.z - _p.z;
      const along = rx * _p.dx + rz * _p.dz;
      const side = Math.abs(rx * _p.dz - rz * _p.dx);
      if (along > (o.loose ? length / 2 + o.radius : 0) && along < cfg.obstacles.lookAhead && side < this.net.info.laneWidth / 2 + o.radius) {
        this.consider(along - length / 2 - o.radius, 0);
      }
    }

    // IDM.
    const speedTerm = Math.pow(v.v / Math.max(v0, 0.1), d.exponent);
    const push = d.accel * kind.accel;
    let accel = push * (1 - speedTerm);
    if (this.gap < Infinity) {
      const desired = d.minGap * v.care + Math.max(0, v.v * d.headway * v.care + (v.v * (v.v - this.lead)) / (2 * Math.sqrt(push * d.decel)));
      accel -= push * (desired / Math.max(this.gap, 0.1)) ** 2;
    }
    accel = Math.max(accel, -d.maxDecel);
    // Pisa los pedales de a poco, salvo en una emergencia.
    v.push = accel < -d.decel ? accel : v.push + THREE.MathUtils.clamp(accel - v.push, -d.jerk * dt, d.jerk * dt);
    v.v = Math.max(0, v.v + v.push * dt);
    v.held = held;
    if (held) v.v = 0;
    if (v.v === 0) v.push = Math.max(v.push, 0);
    const braking = v.push < -d.brakeLights || v.v < d.stopped ? 1 : 0;
    v.brake += (braking - v.brake) * Math.min(1, dt * d.brakeFade);
    v.s += v.v * dt;
    v.rolled += v.v * dt;

    // Cambio de tramo (varios si son cortos).
    while (v.s > net.length[v.edge] && !v.done) {
      if (v.next < 0) {
        v.done = true;
        break;
      }
      v.s -= net.length[v.edge];
      v.prev = v.edge * 2 + v.back;
      v.prevLane = v.lane;
      v.edge = v.next >> 1;
      v.back = v.next & 1;
      v.lane = Math.min(v.lane, net.lanes(v.edge, v.back) - 1);
      v.next = this.choose(v);
    }
    // Suelta el cruce cuando ya lo pasó entero.
    if (v.holds >= 0 && v.holds !== net.endNode(v.edge, v.back) && v.s > length + j.clearance) this.release(v);
  }

  /** Sortea a cuántos metros para de nuevo, y por cuánto tiempo. */
  private nextStop(v: Vehicle): void {
    const { every } = this.cfg.busStops;
    v.dwell = 0;
    v.stopIn = this.kinds[v.kind].stops ? between(every) : Infinity;
  }

  /** Parada de un bus: frena junto a la vereda, espera y sigue. No para encima de un cruce. */
  private serve(v: Vehicle, toEnd: number, dt: number): void {
    const { seconds, clear, notice } = this.cfg.busStops;
    v.stopIn -= v.v * dt;
    if (v.stopIn > notice) return;
    if (v.lane !== 0 || toEnd - v.stopIn < clear || v.s + v.stopIn < clear) {
      if (!v.dwell) v.stopIn += clear;
      return;
    }
    if (!v.dwell) v.dwell = between(seconds);
    v.signal = 1;
    this.consider(Math.max(v.stopIn, 0) + this.cfg.driving.minGap * 0.5, 0);
    if (v.v < this.cfg.driving.stopped && (v.dwell -= dt) <= 0) {
      this.nextStop(v);
      v.signal = -1;
    }
  }

  /**
   * Paso por un cruce, por turnos de acceso como un semáforo que se adapta: pasan juntos todos
   * los que vienen del mismo tramo (en fila o por carriles paralelos no se cruzan); si llega
   * alguien por otro acceso, espera a que el cruce se vacíe, y el acceso con paso deja de
   * admitir nuevos cuando lleva `green` s con otros esperando. Quien espera más de `patience` s
   * pasa igual (para no trabarse nunca).
   */
  private enter(v: Vehicle, node: number): boolean {
    const j = this.cfg.junction;
    const approach = v.edge * 2 + v.back;
    let turn = this.turns.get(node);
    if (!turn) {
      turn = { approach, crossing: 0, since: this.clock, waitingAt: -Infinity };
      this.turns.set(node, turn);
    }
    // Alguien de otro acceso pidió paso hace menos de `memory` s y este ya tuvo su verde.
    const expired = this.clock - turn.waitingAt < j.memory && this.clock - turn.since > j.green;
    const allowed = turn.approach === approach ? !expired : turn.crossing === 0;
    if (!allowed && v.waited <= j.patience) {
      if (turn.approach !== approach) turn.waitingAt = this.clock;
      return false;
    }
    if (turn.approach !== approach) {
      turn.approach = approach;
      turn.since = this.clock;
      turn.waitingAt = -Infinity;
    }
    this.release(v);
    turn.crossing++;
    v.holds = node;
    return true;
  }

  /** Media calzada (m) de la calle más ancha que corta al acceso `code` al llegar a `node`. */
  private acrossOf(code: number, node: number): number {
    let half = this.widths.get(code);
    if (half !== undefined) return half;
    half = 0;
    const net = this.net;
    this.pointAt(code >> 1, code & 1, 0, net.length[code >> 1], _a);
    for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
      const e = net.outEdge[k] >> 1;
      this.pointAt(e, net.outEdge[k] & 1, 0, 0, _b);
      if (e !== code >> 1 && Math.abs(_a.dx * _b.dx + _a.dz * _b.dz) < 0.8) half = Math.max(half, ((net.forward[e] + net.backward[e]) * net.info.laneWidth) / 2);
    }
    this.widths.set(code, half);
    return half;
  }

  /** El semáforo de un cruce, si ahí se cortan dos calles principales. */
  private lightsAt(node: number): Lights | null {
    const known = this.lights.get(node);
    if (known !== undefined) return known;
    const net = this.net;
    const { classes, block, shown, also } = this.cfg.junction.lights;
    let main = -1;
    let found: Lights | null = null;
    this.pointAt(net.outEdge[net.outStart[node]] >> 1, net.outEdge[net.outStart[node]] & 1, 0, 0, _a);
    const [x, z] = [_a.x, _a.z];
    const seen = shown.some((p) => Math.hypot(p[0] - x, p[1] - z) < SHOWN);
    const major = (e: number): boolean => {
      const name = net.info.classes[net.kind[e]];
      return (classes.includes(name) || (seen && also.includes(name))) && !(net.flags[e] & net.info.flags.roundabout);
    };
    for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
      const code = net.outEdge[k];
      // Las clases van de la más a la menos importante.
      if (major(code >> 1) && (main < 0 || net.kind[code >> 1] < net.kind[main >> 1])) main = code;
    }
    if (main >= 0) {
      this.pointAt(main >> 1, main & 1, 0, 0, _a);
      for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
        const code = net.outEdge[k];
        if (!major(code >> 1)) continue;
        this.pointAt(code >> 1, code & 1, 0, 0, _b);
        // Los nodos de una misma esquina (calles de dos calzadas) van a la par.
        const phase = Math.abs(Math.sin(Math.round(_a.x / block) * 12.9 + Math.round(_a.z / block) * 78.2)) * 100;
        if (Math.abs(_a.dx * _b.dx + _a.dz * _b.dz) < 0.7) found = { dx: _a.dx, dz: _a.dz, offset: phase };
      }
    }
    this.lights.set(node, found);
    return found;
  }

  /** ¿Tiene en rojo el cruce al que llega? */
  private isRed(v: Vehicle, node: number): boolean {
    const lights = this.lightsAt(node);
    if (!lights) return false;
    const { green, allRed } = this.cfg.junction.lights;
    this.pointAt(v.edge, v.back, 0, this.net.length[v.edge], _a);
    const main = Math.abs(_a.dx * lights.dx + _a.dz * lights.dz) >= 0.7;
    const t = (this.clock + lights.offset) % (2 * (green + allRed));
    return main ? t >= green : t < green + allRed || t >= 2 * green + allRed;
  }

  /** Corre el punto hacia el lado del carril por el que va, con un vaivén suave a medida que avanza. */
  private drift(v: Vehicle, offset: number, p: LanePoint): LanePoint {
    const { margin, side, sway, length } = this.cfg.driving.drift;
    const room = Math.max((p.lane - this.types[v.kind].width) / 2 - margin, 0);
    const shift = room * (v.side * side + Math.sin((v.rolled + offset) / (length / (2 * Math.PI) / (1 + v.side * 0.3)) + v.wear) * sway);
    p.x -= p.dz * shift;
    p.z += p.dx * shift;
    return p;
  }

  /** Deja el cruce que estaba pasando. */
  private release(v: Vehicle): void {
    if (v.holds < 0) return;
    const turn = this.turns.get(v.holds);
    if (turn) {
      turn.crossing = Math.max(turn.crossing - 1, 0);
      // Cruces vacíos y sin nadie esperando: no se guardan (el mapa no crece con la ciudad).
      if (turn.crossing === 0 && this.clock - turn.waitingAt > this.cfg.junction.memory) this.turns.delete(v.holds);
    }
    v.holds = -1;
  }

  /**
   * Punto del carril a `s` m del comienzo del tramo en el sentido de avance: sobre el eje, corrido
   * a la derecha hasta el centro del carril (la calle ocupa todos sus carriles, los de este
   * sentido a la derecha). s fuera del tramo sigue por el anterior o el siguiente del vehículo
   * si se pasan (ver poseOf); acá se limita al tramo.
   */
  private pointAt(e: number, back: number, lane: number, s: number, out: LanePoint): LanePoint {
    const net = this.net;
    const L = net.length[e];
    const along = THREE.MathUtils.clamp(back ? L - s : s, 0, L);
    const a = net.start[e];
    const b = net.start[e + 1] - 1;
    // Búsqueda binaria del segmento.
    let lo = a;
    let hi = b;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (net.arc[mid] <= along) lo = mid;
      else hi = mid;
    }
    const seg = Math.max(net.arc[hi] - net.arc[lo], 1e-6);
    const t = THREE.MathUtils.clamp((along - net.arc[lo]) / seg, 0, 1);
    let dx = (net.x[hi] - net.x[lo]) / seg;
    let dz = (net.z[hi] - net.z[lo]) / seg;
    if (back) {
      dx = -dx;
      dz = -dz;
    }
    const lanesHere = net.lanes(e, back);
    const lanesThere = net.lanes(e, 1 - back);
    // A la derecha del avance (x, z) → (-dz, dx), con x al este y z al sur.
    out.lane = net.info.laneWidth;
    let middle = 0;
    let width = Infinity;
    // Donde la calzada se angostó o se corrió, los carriles van con ella.
    if (this.fit?.edge('drive', e, along / (L || 1), _section)) {
      // Sin desarmar el arreglo: en uno tipado eso crea un iterador por carro y cuadro.
      const left = _section[0];
      const right = _section[1];
      width = left + right;
      out.lane = Math.min(out.lane, width / (lanesHere + lanesThere || 1));
      middle = ((right - left) / 2) * (back ? -1 : 1);
    }
    const offset = laneOffset(lanesHere + lanesThere, lane, out.lane, width) + middle;
    out.x = net.x[lo] + (net.x[hi] - net.x[lo]) * t - dz * offset;
    out.z = net.z[lo] + (net.z[hi] - net.z[lo]) * t + dx * offset;
    out.dx = dx;
    out.dz = dz;
    out.bridge = (net.flags[e] & net.info.flags.bridge) !== 0;
    return out;
  }

  /**
   * Punto del recorrido del vehículo a `offset` m de su centro (adelante > 0). Alrededor de cada nodo va por
   * una curva que une los dos carriles: por el eje de cada calle, la esquina sería un salto.
   */
  private poseOf(v: Vehicle, offset: number, out: LanePoint): LanePoint {
    const net = this.net;
    const s = v.s + offset;
    const L = net.length[v.edge];
    if (v.next >= 0) {
      const lane = Math.min(v.lane, net.lanes(v.next >> 1, v.next & 1) - 1);
      const r = this.bend(v.edge, v.next >> 1);
      if (s > L + r) return this.pointAt(v.next >> 1, v.next & 1, lane, s - L, out);
      if (s > L - r) return this.corner(v.edge * 2 + v.back, v.lane, v.next, lane, r, (s - L + r) / (2 * r), out);
    }
    if (v.prev >= 0) {
      const r = this.bend(v.prev >> 1, v.edge);
      if (s < -r) return this.pointAt(v.prev >> 1, v.prev & 1, v.prevLane, net.length[v.prev >> 1] + s, out);
      if (s < r) return this.corner(v.prev, v.prevLane, v.edge * 2 + v.back, v.lane, r, (s + r) / (2 * r), out);
    }
    return this.pointAt(v.edge, v.back, v.lane, s, out);
  }

  /** A cuántos metros del nodo empieza la curva entre dos tramos (menos si alguno es corto). */
  private bend(a: number, b: number): number {
    return Math.min(this.cfg.driving.cornerLength, this.net.length[a] * 0.45, this.net.length[b] * 0.45);
  }

  /** Curva (Bézier) del final de un carril al comienzo del siguiente, en `t` (0 a 1). */
  private corner(from: number, laneA: number, to: number, laneB: number, r: number, t: number, out: LanePoint): LanePoint {
    this.pointAt(from >> 1, from & 1, laneA, this.net.length[from >> 1] - r, _a);
    this.pointAt(to >> 1, to & 1, laneB, r, _b);
    const cross = _a.dx * _b.dz - _a.dz * _b.dx;
    const [gx, gz] = [_b.x - _a.x, _b.z - _a.z];
    // Donde se cortan los dos carriles; si van casi en línea (o es una vuelta en U), un punto adelante.
    let along = Math.abs(cross) > 0.2 ? (gx * _b.dz - gz * _b.dx) / cross : Math.hypot(gx, gz) / 2;
    along = THREE.MathUtils.clamp(along, 0, r * 2);
    const [cx, cz] = [_a.x + _a.dx * along, _a.z + _a.dz * along];
    const u = 1 - t;
    out.x = u * u * _a.x + 2 * u * t * cx + t * t * _b.x;
    out.z = u * u * _a.z + 2 * u * t * cz + t * t * _b.z;
    const [tx, tz] = [u * (cx - _a.x) + t * (_b.x - cx), u * (cz - _a.z) + t * (_b.z - cz)];
    const l = Math.hypot(tx, tz) || 1;
    out.dx = tx / l;
    out.dz = tz / l;
    out.lane = Math.min(_a.lane, _b.lane);
    out.bridge = _a.bridge || _b.bridge;
    return out;
  }

  /** Alto de la calzada: el tablero de un puente (hasta `maxY`) o el suelo. */
  private surface(x: number, z: number, maxY: number): number {
    const floor = this.ground.tunnels?.floorAt(x, z, maxY) ?? NaN;
    return Number.isNaN(floor) ? Math.max(this.ground.heightmap.sample(x, z), this.ground.deckAt(x, z, maxY)) : floor;
  }

  /** Dónde queda cada vehículo, con qué detalle se dibuja, y sus halos. */
  private draw(dt: number, camera: THREE.PerspectiveCamera): void {
    const cfg = this.cfg;
    const d = cfg.driving;
    this.fleet.begin();
    const night = nightLight.uLightsOn.value;
    const lights = night > 0;
    const head = _c1.set(cfg.lights.head.color).multiplyScalar(cfg.lights.head.halo);
    const tail = _c2.set(cfg.lights.tail.color);
    // Con zoom, lo lejano se ve como si estuviera más cerca.
    const zoom = Math.tan((camera.fov * Math.PI) / 360) / Math.tan((cfg.detail.fov * Math.PI) / 360);
    let h = 0;
    for (const v of this.vehicles) {
      this.recover(v, dt);
      const type = this.types[v.kind];
      const axles = type.wheels;
      const [frontAxle, rearAxle] = [axles[0].x, axles[axles.length - 1].x];
      const front = this.drift(v, frontAxle, this.poseOf(v, frontAxle, _p));
      const rear = this.drift(v, rearAxle, this.poseOf(v, rearAxle, _q));
      // Sube o baja a lo más `climb` por cuadro (rampas de los puentes).
      const maxY = v.y + cfg.climb;
      const yf = this.surface(front.x, front.z, maxY);
      const yr = this.surface(rear.x, rear.z, maxY);
      const share = -rearAxle / (frontAxle - rearAxle);
      v.y = yr + (yf - yr) * share;
      const dx = front.x - rear.x;
      const dz = front.z - rear.z;
      const flat = Math.max(Math.hypot(dx, dz), 1e-3);
      let heading = Math.atan2(-dz, dx);
      const pitch = Math.atan2(yf - yr, flat);
      const [px, pz] = [rear.x + dx * share, rear.z + dz * share];
      const turned = this.settle(v, px, pz, heading, dt);
      heading += v.slipTurn + v.shoveTurn;
      const ease = Math.min(1, dt * d.steerRate);
      // Las ruedas de adelante miran por donde va la calle.
      const aim = Math.atan2(-front.dz, front.dx) - v.heading;
      v.steer += (THREE.MathUtils.clamp(Math.atan2(Math.sin(aim), Math.cos(aim)), -d.maxSteer, d.maxSteer) - v.steer) * ease;
      if (this.kinds[v.kind].leans && dt > 0) {
        const lean = THREE.MathUtils.clamp(Math.atan((v.v * turned) / dt / 9.8), -d.maxLean, d.maxLean);
        v.lean += (lean - v.lean) * ease * 0.5;
      }
      _e.set(-v.lean, heading, pitch, 'YZX');
      _quat.setFromEuler(_e);
      _pos.set(px + v.slipX + v.shoveX, v.y, pz + v.slipZ + v.shoveZ);
      _m.compose(_pos, _quat, _one);
      v.x = _pos.x;
      v.z = _pos.z;
      v.dirX = Math.cos(heading);
      v.dirZ = -Math.sin(heading);
      const distance = _pos.distanceTo(camera.position);
      _sphere.center.copy(_pos);
      _sphere.radius = type.length / 2 + type.height;
      // Los de al lado se dibujan aunque no se vean: su sombra sí puede verse.
      if (distance < cfg.detail.shadows || this.frustum.intersectsSphere(_sphere)) {
        v.level = detailAt(distance * zoom, v.level, this.detail);
        const spin = (v.rolled / axles[0].radius) % (Math.PI * 2);
        const signals = Math.min(v.brake, 0.99) + SIGNAL.driven + (this.net.flags[v.edge] & TUNNEL_FLAG ? SIGNAL.lit : 0) + (v.signal < 0 ? SIGNAL.left : v.signal > 0 ? SIGNAL.right : 0);
        this.fleet.add(v.kind, v.level, _m.elements, 0, v.color, spin, v.steer, signals, v.wear);
      }
      if (!lights) continue;
      // Halos: los faros adelante y las luces atrás.
      _c3.copy(tail).multiplyScalar(cfg.lights.tail.halo * (1 + v.brake * cfg.lights.brake));
      for (const side of SIDES) {
        if (type.head[2] || side > 0) this.halo(h++, type.head, side, head, 1);
        if (type.tail[2] || side > 0) this.halo(h++, type.tail, side, _c3, -1);
      }
    }
    this.fleet.end();
    this.halos.visible = lights && h > 0;
    if (this.halos.visible) {
      this.halos.show(h);
      for (const attribute of this.haloLights) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, h * 3);
        attribute.needsUpdate = true;
      }
    }
  }

  /** Suaviza los quiebres del recorrido y devuelve cuánto dobló en este cuadro (rad). */
  private settle(v: Vehicle, x: number, z: number, heading: number, dt: number): number {
    const { turn, move, seconds } = this.cfg.driving.smooth;
    const turned = Math.atan2(Math.sin(heading - v.heading), Math.cos(heading - v.heading));
    const fade = Math.exp(-dt / seconds);
    v.slipX *= fade;
    v.slipZ *= fade;
    v.slipTurn *= fade;
    const fresh = Number.isNaN(v.pathX);
    if (!fresh) {
      const [mx, mz] = [x - v.pathX, z - v.pathZ];
      const far = Math.hypot(mx, mz);
      const due = v.v * dt;
      if (far > due * 1.4 + move) {
        v.slipX -= mx * (1 - due / far);
        v.slipZ -= mz * (1 - due / far);
      }
      if (Math.abs(turned) > turn) v.slipTurn -= turned;
    }
    v.pathX = x;
    v.pathZ = z;
    v.heading = heading;
    return fresh ? 0 : turned;
  }

  /** Cuánto se dibuja ahora (para depurar). */
  get drawn(): Fleet['drawn'] {
    return this.fleet.drawn;
  }

  /** Un halo en la luz `spot` (del lado `side`) del vehículo recién puesto en _m, apuntando a `facing` (1 adelante, -1 atrás). */
  private halo(i: number, spot: readonly number[], side: number, tint: THREE.Color, facing: number): void {
    const o = i * 3;
    _v.set(spot[0], spot[1], spot[2] * side).applyMatrix4(_m);
    this.haloPositions[o] = _v.x;
    this.haloPositions[o + 1] = _v.y;
    this.haloPositions[o + 2] = _v.z;
    this.haloTints[o] = tint.r;
    this.haloTints[o + 1] = tint.g;
    this.haloTints[o + 2] = tint.b;
    _v.set(facing, 0, 0).applyQuaternion(_quat);
    this.haloFacing[o] = _v.x;
    this.haloFacing[o + 1] = _v.y;
    this.haloFacing[o + 2] = _v.z;
  }
}

const SIDES = [-1, 1] as const;
const byProgress = (a: Vehicle, b: Vehicle): number => a.s - b.s;
const _box = newSolid();
const _touch: Touch = { x: 0, z: 0, nx: 0, nz: 0, depth: 0 };
const _section = new Float32Array(6);
const _p: LanePoint = { x: 0, z: 0, dx: 1, dz: 0, lane: 3, bridge: false };
const _q: LanePoint = { x: 0, z: 0, dx: 1, dz: 0, lane: 3, bridge: false };
const _a: LanePoint = { x: 0, z: 0, dx: 1, dz: 0, lane: 3, bridge: false };
const _b: LanePoint = { x: 0, z: 0, dx: 1, dz: 0, lane: 3, bridge: false };
const between = ([a, b]: readonly number[]): number => a + Math.random() * (b - a);
const _sphere = new THREE.Sphere();
const _v = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _matrix = new THREE.Matrix4();
const _c1 = new THREE.Color();
const _c2 = new THREE.Color();
const _c3 = new THREE.Color();
