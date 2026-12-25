import * as THREE from 'three/webgpu';
import people from '../../config/people.json';
import type { GameConfig, WorldManifest } from '../core/types';
import { nextFrame } from '../core/pace';
import { contentOf } from '../core/packed';
import { download } from '../core/retry';
import type { Uploads } from '../render/uploads';
import { EdgeGraph, indexed, STEP } from './graph';
import type { Heightmap } from './heightmap';
import { type Character, type Figure, People, type PeopleClip, PROPS } from './people';
import type { Crossing } from './footbridge';
import type { StreetFit } from './streets/fit';
import type { TrafficObstacle } from './traffic';

type PedestriansConfig = GameConfig['pedestrians'];
type WalksInfo = NonNullable<WorldManifest['walks']>;

const _section = new Float32Array(6);
/** Vereda mínima (m) para caminar por el lado de una calle que en los datos no la tiene. */
const WALKABLE = 0.9;
/** Cada cuánto se prueba un tramo que pasa por una zona con suelo propio (m). */
const PROBE = 0.5;
/** A cuánto de un corte se da la vuelta (m). */
const TURN = 0.8;
/** Ningún trozo. */
const NOWHERE: readonly [number, number] = [0, 0];
/** Más alto que cualquier tablero (m). */
const HIGH = 1000;

/**
 * Red peatonal (pipeline/build_world.py, paso `walks`): tramos entre cruces con su eje, el medio
 * ancho de la calzada de circulación, la vereda a cada lado (0 = sin vereda; si no hay ninguna es
 * un sendero y se camina por el medio), el estacionamiento a cada lado (entre la calzada y la
 * vereda), cuánto antes de cada punta parar para no pisar las otras vías del cruce (por lado),
 * la clase y banderas. Por nodo, los tramos que salen (tramo·2 + 1 si es por su final, al revés
 * del dibujo).
 */
class WalkNetwork extends EdgeGraph {
  readonly half: Float32Array;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly parkLeft: Float32Array;
  readonly parkRight: Float32Array;
  /** Recortes (m) por tramo: al inicio izquierda y derecha, al final izquierda y derecha. */
  readonly trim: Float32Array;
  readonly kind: Uint8Array;
  readonly flags: Uint8Array;
  outStart = new Uint32Array(0);
  outEdge = new Uint32Array(0);

  constructor(
    buffer: ArrayBuffer,
    readonly info: WalksInfo,
    cell: number,
    private readonly fit: StreetFit | null,
  ) {
    super(buffer, info, cell);
    const E = this.edges;
    const meters = (c: Uint8Array): Float32Array => Float32Array.from(c, (v) => v * info.widthUnit);
    this.half = meters(this.column());
    this.left = meters(this.column());
    this.right = meters(this.column());
    this.parkLeft = meters(this.column());
    this.parkRight = meters(this.column());
    const trims = [this.column(), this.column(), this.column(), this.column()];
    this.trim = new Float32Array(E * 4);
    for (let e = 0; e < E; e++) for (let k = 0; k < 4; k++) this.trim[e * 4 + k] = trims[k][e] * info.widthUnit;
    this.kind = this.column();
    this.flags = this.column();
    this.finish('walks.bin');
  }

  override *index(): Generator<void> {
    yield* super.index();
    const { fit, edges: E } = this;
    // La vereda que la calle ganó al angostarse también se camina, si está en todo el tramo.
    for (let e = 0; fit && e < E; e++) {
      if (e % STEP === STEP - 1) yield;
      if (this.left[e] > 0 && this.right[e] > 0) continue;
      let [left, right] = [Infinity, Infinity];
      for (let f = 0.1; f < 1 && Math.max(left, right) > WALKABLE; f += 0.2) {
        if (!fit.edge('walk', e, f, _section)) left = right = 0;
        else [left, right] = [Math.min(left, _section[4]), Math.min(right, _section[5])];
      }
      if (!this.left[e] && left >= WALKABLE) this.left[e] = left;
      if (!this.right[e] && right >= WALKABLE) this.right[e] = right;
    }

    yield;
    const N = this.nodes;
    const counts = new Uint32Array(N + 1);
    for (let e = 0; e < E; e++) {
      counts[this.from[e] + 1]++;
      counts[this.to[e] + 1]++;
    }
    for (let n = 0; n < N; n++) counts[n + 1] += counts[n];
    this.outStart = counts.slice();
    this.outEdge = new Uint32Array(counts[N]);
    const fill = counts.slice(0, N);
    for (let e = 0; e < E; e++) {
      this.outEdge[fill[this.from[e]]++] = e * 2;
      this.outEdge[fill[this.to[e]]++] = e * 2 + 1;
    }
  }

  /** Sin veredas: se camina por el medio (footway, pedestrian…). */
  isPath(e: number): boolean {
    return this.left[e] === 0 && this.right[e] === 0;
  }

  /**
   * Del eje al bordillo del lado `side` (−1 izquierda, 1 derecha: la calzada más su estacionamiento) y ancho de
   * esa vereda, a `s` m del inicio del dibujo.
   */
  sidewalk(e: number, side: number, s: number): [curb: number, walk: number] {
    const k = side < 0 ? 0 : 1;
    if (this.fit?.edge('walk', e, s / (this.length[e] || 1), _section)) return [_section[k] + _section[2 + k], _section[4 + k]];
    return [this.half[e] + (k ? this.parkRight[e] : this.parkLeft[e]), k ? this.right[e] : this.left[e]];
  }
}

/** Un sitio donde alguien se queda: atendiendo un puesto, esperando el bus o sentado en una banca. */
export interface StandingPlace {
  kind: 'vendor' | 'wait' | 'seat';
  x: number;
  z: number;
  /** Hacia dónde mira: rad, atan2(z, x). */
  face: number;
  /** Alto del asiento sobre el piso (m). */
  seat?: number;
}

/** Qué hace cada persona. */
const WALK = 0;
/** De un tramo al siguiente: una esquina o, si es largo, cruzando la calle. */
const HOP = 1;
/** En el borde, esperando que pasen los carros para cruzar. */
const WAIT = 2;
/** Parada un rato (mirando una vitrina, esperando a alguien). */
const PAUSE = 3;
/** Conversando con otra persona. */
const CHAT = 4;
/** Parada junto a la pared o en la esquina: espera, habla por teléfono o mira la pantalla. */
const STAND = 5;

interface Person extends Figure {
  walk: PeopleClip;
  idle: PeopleClip;
  /** Tramo, sentido (0 = el del dibujo) y lado: -1 vereda izquierda, 1 derecha, 0 sendero. */
  edge: number;
  back: number;
  side: number;
  /** Al azar de cada persona (0..1): de él sale por dónde va a lo ancho de la vereda o sendero. */
  u: number;
  /**
   * Desplazamiento a lo ancho (m, positivo a la derecha del dibujo): al que va y el de ahora
   * (se acerca de a poco: no salta al darse la vuelta). Y lo recorrido en el tramo (m).
   */
  offset: number;
  lateral: number;
  /** Por dónde hay paso libre a lo ancho (m; ver `steer`), y hasta dónde del tramo está mirado. */
  lane: number;
  looked: number;
  /** Su vereda se acabó antes de la punta. */
  ended: boolean;
  /** Lo que carga siempre (mochila, funda): PROPS. */
  carry: number;
  /** El sitio fijo que ocupa (ver `post`), o null si anda por ahí. */
  place: string | null;
  /** Cuánto queda por encima del piso (m): sentado. */
  lift: number;
  /** Piso del portal en que está, y dónde se miró. */
  floor: number;
  floorX: number;
  floorZ: number;
  s: number;
  /** Velocidad a la que le gusta caminar y la de ahora (m/s). */
  speed: number;
  v: number;
  mode: number;
  /** Cuánto le queda parada o conversando (s), o cuánto lleva esperando para cruzar. */
  timer: number;
  /** Tramo, sentido y lado al que va (en HOP y WAIT), y el trayecto hasta allá. */
  nextEdge: number;
  nextBack: number;
  nextSide: number;
  /** A qué distancia del comienzo del siguiente entra. */
  nextS: number;
  hop: { x0: number; z0: number; x1: number; z1: number; length: number; s: number };
  crossing: boolean;
  /** Cuánto lleva detenida frente a algo (el jugador): al rato se da la vuelta. */
  blocked: number;
  partner: Person | null;
  /** Hacia dónde mira mientras está parada. */
  face: number;
  /** Cuánto se apartó de su lugar para dejar pasar al carro del jugador (m), y a qué velocidad. */
  awayX: number;
  awayZ: number;
  haste: number;
  /** Tenía encima al jugador o su carro cuando volvió a hacerles caso: no salta, espera a que salgan. */
  covered: boolean;
  clip: PeopleClip;
  phase: number;
  prev: PeopleClip | null;
  prevPhase: number;
  fade: number;
  /** Si salió en la última imagen, y cuánto tiempo (s) lleva sin andar. */
  seen: boolean;
  owed: number;
}

/** Punto de un tramo: posición en el eje, dirección del dibujo y normal hacia su derecha (suavizada en los vértices). */
interface EdgePoint {
  x: number;
  z: number;
  dx: number;
  dz: number;
  nx: number;
  nz: number;
}

/** Lo que los peatones necesitan del mundo: alto del suelo y de los tableros. */
export interface PedestrianGround {
  heightmap: Heightmap;
  deckAt: (x: number, z: number, maxY: number) => number;
  /** Piso del portal en ese punto, o −Infinity. */
  floorAt: (x: number, z: number, y: number) => number;
  /** ¿Hay una pared, una columna o un carro estacionado en ese punto, a esa altura? */
  solid: (x: number, z: number, y: number) => boolean;
  /** ¿Es la calzada de los carros? */
  roadway: (x: number, z: number) => boolean;
  /** Las pasarelas modeladas (world/footbridge.ts): el alto de su tablero lo da `floorAt`. */
  footbridges: readonly Crossing[];
  /** ¿Ya llegó lo modelado que hay en ese punto? */
  settled: (x: number, z: number) => boolean;
  /** Los sitios cargados donde siempre hay alguien (o casi). */
  places: () => Iterable<StandingPlace>;
}

/** Lo que necesitan del tráfico: saber si pueden cruzar. */
export interface PedestrianTraffic {
  clearOf(x0: number, z0: number, x1: number, z1: number, clear: number, near: number, moving: number): boolean;
}

/**
 * Peatones por las veredas y senderos reales alrededor del jugador (red del paso `walks`):
 * caminan a su ritmo (cada uno con su estatura, ropa, pelo y piel), doblan en las esquinas o
 * cruzan la calle esperando que no vengan carros (y los carros frenan ante quien cruza), se
 * detienen a ratos, algunos conversan de a dos y otros esperan junto a la pared o en la esquina.
 * Cuántos hay depende de la calle y de la hora. Los dibuja People (world/people.ts).
 */
export class Pedestrians {
  readonly group: THREE.Group;
  private readonly people: Person[] = [];
  private readonly pool: Person[] = [];
  private readonly density: Float32Array;
  private readonly shares: number[];
  private hours = 12;
  private readonly frustum = new THREE.Frustum();
  private readonly center = new THREE.Vector2(Infinity, Infinity);
  private candidates: number[] = [];
  private readonly seen = new Set<number>();
  /** Por tramo ya mirado: la parte que se puede recorrer (ver stretch). */
  private readonly stretches = new Map<number, readonly [number, number]>();
  /** La altura del tablero de los tramos que van por una pasarela modelada. */
  private readonly decks = new Map<number, number>();
  /** La pasarela modelada de cada tramo de puente que ya se miró. */
  private readonly crossings = new Map<number, Crossing | undefined>();
  private weights = new Float64Array(0);
  private expected = 0;
  /** Quién ocupa cada sitio fijo, por su posición. */
  private readonly posted = new Map<string, Person>();
  /** Segundos desde que se llegó aquí y hasta volver a mirar los sitios fijos. */
  private arrived = 0;
  private placesIn = 0;
  private filling: number;
  private hourFactor = 1;
  private readonly crossers: TrafficObstacle[] = [];
  private crossing = 0;
  private turn = 0;
  /** Quienes están en cada tramo (para esquivarse), armado en cada cuadro. */
  private readonly byEdge = new Map<number, Person[]>();
  /** Duración del cuadro en curso (s). */
  private dt = 0;

  private constructor(
    private readonly net: WalkNetwork,
    private readonly cfg: PedestriansConfig,
    private readonly crowd: People,
    private readonly ground: PedestrianGround,
  ) {
    const classes = net.info.classes;
    const density: Record<string, number> = cfg.density;
    this.density = Float32Array.from(classes, (name) => density[name] ?? 0);
    this.shares = new Array<number>(crowd.characters.length).fill(0);
    this.group = crowd.group;
    this.filling = cfg.maxPeople;
  }

  /** Descarga la red y a las personas. */
  static async load(
    baseUrl: string,
    manifest: WorldManifest,
    cfg: PedestriansConfig,
    ground: PedestrianGround,
    renderer: THREE.WebGPURenderer,
    uploads: Uploads,
    fit: StreetFit | null,
    budgetMs: number,
  ): Promise<Pedestrians | null> {
    const info = manifest.walks;
    if (!info) return null;
    await fit?.whole();
    const [network, crowd] = await Promise.all([
      download(new URL(info.url, baseUrl)).then(async (res) => indexed(new WalkNetwork(await contentOf(res, info.packed), info, cfg.cell, fit), budgetMs)),
      People.load(renderer, uploads, document.baseURI, cfg.maxPeople),
    ]);
    await nextFrame();
    return new Pedestrians(network, cfg, crowd, ground);
  }

  /** Personas en la calle ahora. */
  get count(): number {
    return this.people.length;
  }

  /** Corre `compile` (compilar sus shaders) con todas las mallas a la vista. */
  warm<T>(compile: (group: THREE.Group) => T): T {
    return this.crowd.warm(compile);
  }

  /**
   * Cada cuadro: elige las veredas cercanas (al moverse), retira a los lejanos, hace aparecer a
   * los que faltan, mueve a todos y los dibuja. `hours`: la hora del día (cuánta gente hay);
   * `obstacles`: el jugador o su carro (se detienen ante ellos).
   */
  update(
    dt: number,
    focusX: number,
    focusZ: number,
    hours: number,
    camera: THREE.PerspectiveCamera,
    traffic: PedestrianTraffic | null,
    obstacles: readonly TrafficObstacle[],
  ): void {
    const cfg = this.cfg;
    const jumped = Math.hypot(focusX - this.center.x, focusZ - this.center.y) > cfg.radius;
    this.hours = ((hours % 24) + 24) % 24;
    if (jumped) this.clear();
    const factor = this.hoursFactor(hours);
    if (jumped || factor !== this.hourFactor || Math.hypot(focusX - this.center.x, focusZ - this.center.y) > cfg.recenter) {
      this.hourFactor = factor;
      this.gather(focusX, focusZ);
    }
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(_matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

    // Retirar a los lejanos.
    const far = cfg.radius + cfg.hysteresis;
    for (let i = this.people.length - 1; i >= 0; i--) {
      const p = this.people[i];
      if (Math.hypot(p.x - focusX, p.z - focusZ) > far) this.remove(i);
    }
    const target = Math.min(cfg.maxPeople, Math.round(this.expected));
    // Recién llegado aparecen todos, repartidos en unos pocos cuadros; después, de a poco y sin que se note.
    const start = performance.now();
    if (this.people.length >= target) this.filling = 0;
    for (let t = 0; this.people.length < target && (this.filling > 0 ? performance.now() - start < cfg.fillMs : t < cfg.spawnPerFrame); t++) {
      this.spawn(camera, this.filling > 0);
      this.filling--;
    }
    this.arrived += dt;
    this.post(dt, focusX, focusZ, camera);
    // Si sobra gente (se hizo tarde), se van de a poco quienes no están a la vista ni conversando.
    let extra = Math.min(this.people.length - target, cfg.spawnPerFrame);
    for (let i = this.people.length - 1; i >= 0 && extra > 0; i--) {
      const p = this.people[i];
      if (p.partner || p.place || this.visible(p, camera)) continue;
      this.remove(i);
      extra--;
    }

    this.crossing = 0;
    this.sortEdges();
    // A quien no se ve (y no está cruzando, que lo miran los carros) le toca uno de cada `unseenEvery` cuadros, con lo que lleva sin andar.
    this.turn++;
    this.people.forEach((p, i) => {
      p.owed += dt;
      if (!p.seen && p.mode !== HOP && (this.turn + i) % cfg.unseenEvery) return;
      this.step(p, p.owed, traffic, obstacles);
      p.owed = 0;
    });
    this.draw(camera);
  }

  /** Reparte a quienes están en un tramo (no cruzando de uno a otro) por tramo. */
  private sortEdges(): void {
    if (this.byEdge.size > MAX_EDGE_LISTS) this.byEdge.clear();
    for (const list of this.byEdge.values()) list.length = 0;
    for (const p of this.people) {
      if (p.mode === HOP) continue;
      const list = this.byEdge.get(p.edge);
      if (list) list.push(p);
      else this.byEdge.set(p.edge, [p]);
    }
  }

  /** Por dónde se puede ir a lo ancho (m desde el eje, positivo a la derecha del dibujo): la vereda o el sendero. */
  private bounds(e: number, side: number, s: number, out: [number, number]): [number, number] {
    const net = this.net;
    const margin = this.cfg.avoid.edgeMargin;
    if (side === 0) {
      const w = net.half[e] * this.cfg.walking.pathLane;
      out[0] = -w;
      out[1] = w;
      return out;
    }
    const [curb, sidewalk] = net.sidewalk(e, side, s);
    const a = side * (curb + margin * sidewalk);
    const b = side * (curb + (1 - margin) * sidewalk);
    out[0] = Math.min(a, b);
    out[1] = Math.max(a, b);
    return out;
  }

  /**
   * A lo ancho, por dónde pasar a `other` (m, marco del dibujo) si estorba a quien quiere ir
   * por `lane`: su costado más cercano a `lane` que quepa en [lo, hi]; NaN si no hay espacio.
   */
  private passBy(lane: number, other: number, reach: number, lo: number, hi: number): number {
    const first = lane <= other ? other - reach : other + reach;
    const second = lane <= other ? other + reach : other - reach;
    if (first >= lo && first <= hi) return first;
    if (second >= lo && second <= hi) return second;
    return NaN;
  }

  /**
   * Esquivar mientras camina: a quien va adelante en su tramo (parado, más lento o de frente)
   * y al jugador o su carro. Se corre hacia el costado con espacio; si no cabe, frena detrás
   * de quien va en su mismo sentido o se detiene. Devuelve la velocidad a la que puede ir.
   */
  private avoid(p: Person, target: number, obstacles: readonly TrafficObstacle[]): number {
    const a = this.cfg.avoid;
    const L = this.net.length[p.edge];
    const [lo, hi] = this.bounds(p.edge, p.side, p.back ? L - p.s : p.s, _bounds);
    let speed = target;
    let blocked = !this.steer(p);
    if (blocked) speed = 0;
    let lane = p.lane;
    for (const q of this.byEdge.get(p.edge) ?? NOBODY) {
      if (q === p || q.side !== p.side) continue;
      const ahead = (q.back === p.back ? q.s : L - q.s) - p.s;
      if (ahead <= 0 || ahead > a.lookAhead || Math.abs(q.lateral - lane) >= a.space) continue;
      const along = q.back === p.back && q.mode === WALK;
      if (along && q.v >= p.v) continue;
      const pass = this.passBy(lane, q.lateral, a.pass, lo, hi);
      if (Number.isNaN(pass)) {
        speed = Math.min(speed, along ? q.v : 0);
        blocked = !along;
      } else lane = pass;
    }
    // El jugador (o su carro): mismo trato, con su radio.
    if (obstacles.length) {
      this.centerAt(p.edge, p.back ? L - p.s : p.s, _edge2);
      const sign = p.back ? -1 : 1;
      for (const o of obstacles) {
        const along = ((o.x - p.x) * _edge2.dx + (o.z - p.z) * _edge2.dz) * sign;
        if (along <= 0 || along > a.lookAhead + o.radius) continue;
        const across = (o.x - _edge2.x) * _edge2.nx + (o.z - _edge2.z) * _edge2.nz;
        if (Math.abs(across - lane) >= a.space + o.radius) continue;
        const pass = this.passBy(lane, across, a.pass + o.radius, lo, hi);
        if (Number.isNaN(pass)) {
          speed = 0;
          blocked = true;
        } else lane = pass;
      }
    }
    // Hacerse a un lado no puede ser contra un poste ni bajando a la calzada.
    if (lane !== p.lane) {
      const free = this.freeLane(p.edge, p.back, p.side, Math.min(p.s + this.cfg.clearance.ahead, L), lane, p.y);
      if (!(Math.abs(free - lane) < 1e-3)) {
        lane = p.lane;
        speed = 0;
        blocked = true;
      }
    }
    p.offset = lane;
    if (blocked) {
      p.blocked += this.dt;
      if (p.blocked > this.cfg.player.patience) this.turnAround(p);
    } else p.blocked = 0;
    return speed;
  }

  /**
   * A lo ancho, por dónde hay paso a `s` m del comienzo del tramo: su lugar de siempre o, si ahí hay una
   * columna, una pared o la calzada (la calle dibujada puede ser más ancha que en la red), lo libre más
   * cercano. NaN si no hay por dónde: por la calzada solo se cruza. Con `from`, libre desde ahí hasta `s`
   * (si no, volvería a su lugar antes de terminar de pasar el poste).
   */
  private freeLane(e: number, back: number, side: number, s: number, lane: number, y: number, from = s): number {
    const { ground } = this;
    const c = this.cfg.clearance;
    const looks = s > from ? _looks.length : 1;
    for (let k = 0; k < looks; k++) {
      const at = s + ((from - s) * k) / Math.max(1, looks - 1);
      this.centerAt(e, back ? this.net.length[e] - at : at, _looks[k]);
    }
    const free = (at: number): boolean => {
      for (let k = 0; k < looks; k++) {
        const { x, z, nx, nz } = _looks[k];
        // Con un margen: los pies tampoco pisan el borde del bordillo.
        const curb = at - side * c.curb;
        if (side && ground.roadway(x + nx * curb, z + nz * curb)) return false;
        for (const q of this.posted.values()) if (Math.abs(q.x - x - nx * at) + Math.abs(q.z - z - nz * at) < c.post) return false;
        for (const d of [-c.side, c.side]) if (ground.solid(x + nx * (at + d), z + nz * (at + d), y + c.height)) return false;
      }
      return true;
    };
    for (let k = 0; k <= c.steps * 2; k++) {
      // 0, 1, −1, 2, −2… pasos: el más cercano primero, y antes hacia la pared.
      const at = lane + ((k & 1 ? 1 : -1) * Math.ceil(k / 2) * c.step * (side || 1));
      if (side && at * side < 0) continue;
      if (free(at)) return at;
    }
    return NaN;
  }

  /** Mira un poco más adelante de vez en cuando y corrige por dónde va; falso si no hay paso. */
  private steer(p: Person): boolean {
    const c = this.cfg.clearance;
    if (p.s < p.looked) return true;
    const [, s1] = this.range(p.edge, p.back, p.side);
    const s = Math.min(p.s + c.ahead, Math.max(s1, p.s));
    const lane = this.freeLane(p.edge, p.back, p.side, s, this.offsetFor(p.edge, p.back, p.side, p.u, s), p.y, p.s);
    if (Number.isNaN(lane)) {
      // Cerca de la punta (la esquina redondeada, un poste): ahí termina su vereda y sigue por otra.
      p.ended = s1 - p.s < c.corner;
      return p.ended;
    }
    p.lane = lane;
    // De lejos no se nota si roza algo: mira más espaciado.
    p.looked = p.s + c.every * (Math.hypot(p.x - this.center.x, p.z - this.center.y) > c.near ? c.sparse : 1);
    return true;
  }

  /** Quienes están cruzando la calle ahora (los carros frenan ante ellos). */
  obstacles(out: TrafficObstacle[]): void {
    for (let k = 0; k < this.crossing; k++) out.push(this.crossers[k]);
  }

  /** Cuánta gente hay a esta hora (config → hours: [hora, factor], interpolado). */
  private hoursFactor(hours: number): number {
    const table = this.cfg.hours;
    const h = ((hours % 24) + 24) % 24;
    for (let k = 1; k < table.length; k++) {
      const [h1, f1] = table[k];
      if (h <= h1) {
        const [h0, f0] = table[k - 1];
        // Redondeado: no hace falta rehacer el reparto por cambios diminutos.
        return Math.round((f0 + ((f1 - f0) * (h - h0)) / Math.max(h1 - h0, 1e-6)) * 20) / 20;
      }
    }
    return table[table.length - 1][1];
  }

  private clear(): void {
    for (let i = this.people.length - 1; i >= 0; i--) this.remove(i);
    this.filling = this.cfg.maxPeople;
    this.arrived = this.placesIn = 0;
  }

  /** Personas que le tocan a cada tramo cercano: largo dentro del radio × veredas × densidad de su clase × hora. */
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
      const [lo, hi] = this.stretch(e);
      for (let k = net.start[e] + 1; k < net.start[e + 1]; k++) {
        if (net.arc[k] <= lo || net.arc[k - 1] >= hi) continue;
        const mx = (net.x[k] + net.x[k - 1]) / 2 - x;
        const mz = (net.z[k] + net.z[k - 1]) / 2 - z;
        if (mx * mx + mz * mz <= r2) inside += net.arc[k] - net.arc[k - 1];
      }
      const sides = net.isPath(e) ? 1 : (net.left[e] > 0 ? 1 : 0) + (net.right[e] > 0 ? 1 : 0);
      total += ((inside * sides) / 1000) * this.density[net.kind[e]] * this.hourFactor;
      this.weights[i] = total;
    }
    this.expected = total;
  }

  /**
   * La parte del tramo que se puede recorrer (m desde el inicio del dibujo). La red viene del mapa, y dentro de una
   * zona con suelo propio puede atravesar un estanque o un muro: queda el trozo libre más largo. Se mira una sola
   * vez, cuando hace falta.
   */
  private stretch(e: number): readonly [number, number] {
    let found = this.stretches.get(e);
    // Por una pasarela que todavía no llega no va nadie: sin su tablero no se sabe por dónde.
    if (!found && !this.decked(e)) return NOWHERE;
    if (!found) this.stretches.set(e, (found = this.longestFree(e)));
    return found;
  }

  /** ¿Se sabe ya cómo es el tablero de ese tramo? */
  private decked(e: number): boolean {
    const { net, ground } = this;
    const at = net.flags[e] & net.info.flags.bridge ? this.footbridge(e)?.at : undefined;
    return !at || ground.settled(at[0], at[1]);
  }

  private longestFree(e: number): readonly [number, number] {
    const deck = this.modeledDeck(e);
    if (deck) return deck;
    const net = this.net;
    const L = net.length[e];
    const grounds = this.ground.heightmap.grounds;
    let own = false;
    for (let k = net.start[e]; k < net.start[e + 1] && !own; k++) own = !!grounds?.near(net.x[k], net.z[k], net.half[e] + 1);
    if (!grounds || !own) return [0, L];
    const { stepHeight } = this.cfg.walking;
    const n = Math.max(1, Math.ceil(L / PROBE));
    const sides = net.isPath(e) ? [0] : SIDES.filter((v) => (v < 0 ? net.left[e] : net.right[e]) > 0);
    const lanes = sides.flatMap((side) => [0, 0.5, 1].map((f) => ({ side, f, y: NaN })));
    let [best0, best1, from] = [0, 0, 0];
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * L;
      let free = true;
      for (const lane of lanes) {
        this.bounds(e, lane.side, s, _span);
        this.centerAt(e, s, _edge);
        const across = _span[0] + lane.f * (_span[1] - _span[0]);
        const [x, z] = [_edge.x + _edge.nx * across, _edge.z + _edge.nz * across];
        const y = this.surface(x, z, (Number.isNaN(lane.y) ? this.ground.heightmap.ground(x, z) : lane.y) + stepHeight);
        // Tampoco va nadie por la rampa de un túnel ni por su ladera.
        const wet = y < grounds.waterAt(x, z) || grounds.sunken(x, z);
        if (wet || Math.abs(y - lane.y) > stepHeight) free = false;
        lane.y = wet ? NaN : y;
      }
      if (!free) from = s;
      else if (s - from > best1 - best0) [best0, best1] = [from, s];
    }
    if (best1 - best0 >= L - 1e-6) return [0, L];
    // Lejos de lo que lo corta: ahí se da la vuelta.
    if (best0 > 0) best0 += TURN;
    if (best1 < L - 1e-6) best1 -= TURN;
    return best1 - best0 > TURN * 4 ? [best0, best1] : NOWHERE;
  }

  /**
   * En una pasarela modelada se camina por su tablero de torre a torre, y por las escaleras que traían los datos
   * no va nadie: las suyas están en otro lado. Null si el tramo no es de una.
   */
  private modeledDeck(e: number): readonly [number, number] | null {
    const { net, ground } = this;
    const { bridge, steps } = net.info.flags;
    if (net.flags[e] & steps) {
      const ends = [net.from[e], net.to[e]].flatMap((n) => [...net.outEdge.subarray(net.outStart[n], net.outStart[n + 1])]);
      return ends.some((out) => net.flags[out >> 1] & bridge && this.footbridge(out >> 1)) ? NOWHERE : null;
    }
    const at = net.flags[e] & bridge ? this.footbridge(e) : undefined;
    if (!at) return null;
    const { stepHeight } = this.cfg.walking;
    const [dx, dz] = at.shift;
    for (let k = net.start[e]; k < net.start[e + 1]; k++) {
      net.x[k] += dx;
      net.z[k] += dz;
    }
    const y = ground.floorAt(at.at[0] + dx, at.at[1] + dz, HIGH);
    const L = net.length[e];
    const reach = (sign: number): number => {
      let s = L / 2;
      while (s + sign * PROBE > 0 && s + sign * PROBE < L) {
        this.centerAt(e, s + sign * PROBE, _edge);
        if (!(Math.abs(ground.floorAt(_edge.x, _edge.z, y + stepHeight) - y) < 0.05)) break;
        s += sign * PROBE;
      }
      return s;
    };
    this.decks.set(e, y);
    return [reach(-1) + TURN, reach(1) - TURN];
  }

  /** La pasarela modelada por la que va ese tramo. */
  private footbridge(e: number): Crossing | undefined {
    if (this.crossings.has(e)) return this.crossings.get(e);
    const { net } = this;
    const found = this.ground.footbridges.find(({ at: [x, z] }) => {
      for (let k = net.start[e]; k + 1 < net.start[e + 1]; k++) {
        const [ax, az, dx, dz] = [net.x[k], net.z[k], net.x[k + 1] - net.x[k], net.z[k + 1] - net.z[k]];
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - ax - dx * t, z - az - dz * t) < 2) return true;
      }
      return false;
    });
    this.crossings.set(e, found);
    return found;
  }

  private remove(i: number): void {
    const p = this.people[i];
    if (p.partner) p.partner.partner = null;
    p.partner = null;
    if (p.place) this.posted.delete(p.place);
    p.place = null;
    this.people[i] = this.people[this.people.length - 1];
    this.people.pop();
    this.pool.push(p);
  }

  /** Índice al azar según sus pesos. */
  private pick(shares: readonly number[]): number {
    let total = 0;
    for (const s of shares) total += s;
    let r = Math.random() * total;
    for (let k = 0; k < shares.length; k++) {
      r -= shares[k];
      if (r <= 0) return k;
    }
    return shares.length - 1;
  }

  /** Una persona nueva (o una pareja conversando) en una vereda cercana al azar, fuera de la vista si está cerca. */
  private spawn(camera: THREE.Camera, anywhere: boolean): void {
    const n = this.candidates.length;
    if (!n) return;
    const cfg = this.cfg;
    const total = this.weights[n - 1];
    if (!(total > 0)) return;
    const r = Math.random() * total;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.weights[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    const e = this.candidates[lo];
    const side = this.randomSide(e);
    const back = Math.random() < 0.5 ? 0 : 1;
    const [s0, s1] = this.range(e, back, side);
    const s = s0 + Math.random() * (s1 - s0);
    const chat = Math.random() < cfg.chat.chance && s1 - s0 > cfg.chat.distance * 2;
    const stand = !chat && Math.random() < cfg.standing.chance;
    const p = this.create(e, back, side, s, chat || stand);
    if (stand && !this.stand(p)) {
      this.pool.push(p);
      return;
    }
    if (p.mode === WALK) {
      const y = this.decks.get(e) ?? this.surface(p.x, p.z, p.y + cfg.walking.stepHeight);
      const lane = this.freeLane(e, back, side, s, p.offset, y);
      // En medio de la calzada o de una pared no aparece nadie.
      if (Number.isNaN(lane)) {
        this.pool.push(p);
        return;
      }
      p.lane = p.offset = p.lateral = lane;
      this.place(p);
    }
    // Solo la parte del tramo dentro del radio (la que contó gather), y sin aparecer a la vista.
    if (Math.hypot(p.x - this.center.x, p.z - this.center.y) > cfg.radius || (!anywhere && this.visible(p, camera))) {
      this.pool.push(p);
      return;
    }
    this.people.push(p);
    if (stand) return;
    if (!chat) {
      p.mode = WALK;
      p.v = p.speed;
      this.setClip(p, p.walk, true);
      return;
    }
    // Conversando: la otra persona enfrente, un poco más allá en la misma vereda.
    const q = this.create(e, back, side, Math.min(s + cfg.chat.distance, s1), true);
    q.u = p.u;
    q.lane = q.offset = q.lateral = p.lateral;
    this.place(q);
    if (this.ground.solid(q.x, q.z, q.y + cfg.clearance.height) || (side && this.ground.roadway(q.x, q.z))) {
      this.pool.push(q);
      return;
    }
    this.people.push(q);
    const seconds = THREE.MathUtils.randFloat(cfg.chat.seconds[0], cfg.chat.seconds[1]);
    for (const [a, b] of [
      [p, q],
      [q, p],
    ] as const) {
      a.mode = CHAT;
      a.timer = seconds;
      a.partner = b;
      // Conversando se mueven las manos.
      if (a.prop === PROPS.bag) a.prop = a.carry = PROPS.none;
      a.v = 0;
      this.setClip(a, this.crowd.clip(a.character, a === p ? 'talk' : 'listen'), true);
      a.heading = Math.atan2(-(b.z - a.z), b.x - a.x);
    }
  }

  /** La deja parada junto a la pared mirando a la calle, o en la esquina; falso si ahí no cabe. */
  private stand(p: Person): boolean {
    const { standing } = this.cfg;
    const net = this.net;
    const vendor = Math.random() < standing.vendor;
    const corner = vendor || Math.random() < standing.corner;
    const [s0, s1] = this.range(p.edge, p.back, p.side);
    if (corner) p.s = Math.max(s0, s1 - Math.random() * (vendor ? standing.vendorReach : standing.cornerReach));
    const [lo, hi] = vendor ? standing.vendorLane : corner ? standing.curbLane : standing.wallLane;
    const lane = THREE.MathUtils.randFloat(lo, hi);
    const [curb, sidewalk] = net.sidewalk(p.edge, p.side, p.back ? net.length[p.edge] - p.s : p.s);
    p.lateral = p.side ? p.side * (curb + lane * sidewalk) : (p.back ? -1 : 1) * net.half[p.edge] * lane;
    p.offset = p.lateral;
    this.place(p);
    const room = vendor ? standing.vendorRoom : standing.room;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (this.ground.solid(p.x + dx * room, p.z + dz * room, p.y + this.cfg.clearance.height)) return false;
    }
    if (p.side && this.ground.roadway(p.x, p.z)) return false;
    p.lane = p.lateral;
    for (const q of this.people) if (Math.hypot(q.x - p.x, q.z - p.z) < (vendor || q.prop === PROPS.cart ? standing.vendorApart : standing.apart)) return false;
    // De espaldas a la pared (o hacia el centro del sendero), más o menos.
    // Quien vende, al revés: de espaldas a la calle, con el carrito al lado.
    const out = (-Math.sign(p.lateral) || 1) * (vendor && p.side ? -1 : 1);
    p.face = Math.atan2(-_edge.nz * out, _edge.nx * out) + THREE.MathUtils.randFloatSpread(vendor ? 0 : standing.spread);
    p.heading = p.face;
    p.mode = STAND;
    p.timer = THREE.MathUtils.randFloat(standing.seconds[0], standing.seconds[1]);
    const clip = this.pickClip(p, vendor ? people.idle : standing.clips);
    this.setClip(p, clip, true);
    if (vendor) {
      p.prop = PROPS.cart;
      p.timer = Infinity;
    } else p.prop = PROPS[clip.name as keyof typeof PROPS] ?? p.carry;
    return true;
  }

  /** Lado al azar de un tramo (entre los que tienen vereda), o 0 si es un sendero. */
  private randomSide(e: number): number {
    const net = this.net;
    if (net.isPath(e)) return 0;
    if (net.left[e] > 0 && net.right[e] > 0) return Math.random() < 0.5 ? -1 : 1;
    return net.left[e] > 0 ? -1 : 1;
  }

  /** Alguien al azar que no esté ya cerca (dos iguales no van juntos) y que salga a esta hora. */
  private cast(x: number, z: number, adult: boolean): number {
    const { characters } = this.crowd;
    const { apart } = this.cfg.cast;
    characters.forEach(({ cfg }, k) => {
      const out = (adult && cfg.kind === 'child') || (cfg.hours && (this.hours < cfg.hours[0] || this.hours > cfg.hours[1]));
      this.shares[k] = out ? 0 : cfg.share;
    });
    // Cuanto más cerca está su doble, menos sale.
    for (const p of this.people) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < apart) this.shares[p.character] *= (d / apart) ** 4 * 0.2;
    }
    return this.pick(this.shares);
  }

  /** La ropa: casi siempre de otro color que la del modelo, con la misma tela. */
  private dress(p: Person, { data }: Character): void {
    const { look } = people;
    const color = (list: readonly string[], mean: number, at: number): void => {
      if (!mean || Math.random() < look.own) {
        p.look[at] = -1;
        return;
      }
      // Una tela muy oscura no guarda pliegues para aclararla: se queda en tonos oscuros.
      let tries = list.length;
      do _color.set(list[Math.floor(Math.random() * list.length)]);
      while (--tries && 0.2126 * _color.r + 0.7152 * _color.g + 0.0722 * _color.b > mean * look.lighten);
      if (!tries) {
        p.look[at] = -1;
        return;
      }
      _color.multiplyScalar(1 / mean);
      _color.toArray(p.look, at);
    };
    color(look.tops, data.means.top, 0);
    color(look.bottoms, data.means.bottom, 4);
    p.look[3] = THREE.MathUtils.randFloat(look.skin[0], look.skin[1]);
  }

  /** Lo que lleva encima, con su color. */
  private load(p: Person, { cfg }: Character): number {
    const { carry } = people;
    const share = cfg.kind === 'child' ? carry.child : carry.adult;
    const luck = Math.random();
    const what = luck < share.backpack ? 'backpack' : luck < share.backpack + share.bag ? 'bag' : null;
    if (!what) return PROPS.none;
    const colors = carry.colors[what];
    p.look[7] = Number.parseInt(colors[Math.floor(Math.random() * colors.length)].slice(1), 16);
    return PROPS[what];
  }

  /** Arma una persona al azar (quién es, estatura, ropa…) parada en ese punto. */
  private create(e: number, back: number, side: number, s: number, adult = false, at: { x: number; z: number } = this.centerAt(e, back ? this.net.length[e] - s : s, _edge)): Person {
    const cfg = this.cfg;
    const p =
      this.pool.pop() ??
      ({
        look: new Float32Array(8),
        hop: { x0: 0, z0: 0, x1: 0, z1: 0, length: 0, s: 0 },
      } as Person);
    p.character = this.cast(at.x, at.z, adult);
    const character = this.crowd.characters[p.character];
    const [low, high] = people.stature[character.cfg.kind as keyof typeof people.stature];
    p.scale = THREE.MathUtils.randFloat(low, high) / character.data.height;
    p.girth = THREE.MathUtils.randFloat(people.girth[0], people.girth[1]);
    p.shown = 0;
    this.dress(p, character);
    p.prop = p.carry = this.load(p, character);
    p.place = null;
    p.lift = 0;
    p.awayX = p.awayZ = p.haste = 0;
    p.seen = true;
    p.owed = 0;
    p.covered = false;
    p.walk = character.cfg.slow ? this.crowd.clip(p.character, 'stroll') : this.pickClip(p, people.walk);
    p.idle = this.pickClip(p, people.idle);
    p.edge = e;
    p.back = back;
    p.side = side;
    p.u = Math.random();
    p.offset = this.offsetFor(e, back, side, p.u, p.s);
    p.lateral = p.offset;
    p.lane = p.offset;
    p.looked = -1;
    p.ended = false;
    p.floorX = p.floorZ = Infinity;
    p.floor = -Infinity;
    p.s = s;
    // A su paso: el del clip, un poco más o menos apurado.
    p.speed = p.walk.stride * p.scale * THREE.MathUtils.randFloat(people.pace[0], people.pace[1]);
    p.v = 0;
    p.mode = WALK;
    p.timer = 0;
    p.crossing = false;
    p.blocked = 0;
    p.partner = null;
    p.prev = null;
    p.fade = 0;
    p.phase = Math.random();
    p.clip = p.walk;
    this.place(p);
    // Sobre un puente, el tablero más alto; si no, el suelo (aunque pase un puente por encima).
    const bridge = (this.net.flags[e] & this.net.info.flags.bridge) !== 0;
    p.y = this.decks.get(e) ?? this.surface(p.x, p.z, bridge ? Infinity : this.ground.heightmap.ground(p.x, p.z) + cfg.walking.stepHeight);
    this.centerAt(e, back ? this.net.length[e] - s : s, _edge);
    const sign = back ? -1 : 1;
    p.heading = Math.atan2(-_edge.dz * sign, _edge.dx * sign);
    return p;
  }

  /** Animación de una lista de la config (según `share`). */
  private pickClip(p: Person, list: readonly { clip: string; share: number }[]): PeopleClip {
    return this.crowd.clip(p.character, list[this.pick(list.map((c) => c.share))].clip);
  }

  /** Cambia de animación mezclando con la anterior (o de golpe con `now`). */
  private setClip(p: Person, clip: PeopleClip, now = false): void {
    if (p.clip === clip && !now) return;
    if (now) {
      p.prev = null;
      p.fade = 0;
    } else {
      p.prev = p.clip;
      p.prevPhase = p.phase;
      p.fade = this.cfg.blend;
    }
    p.clip = clip;
    p.phase = now ? Math.random() : 0;
  }

  /**
   * Parte del tramo por la que se camina (m desde el nodo de partida): sin pisar la calzada de
   * las otras vías en cada punta (recorte de su lado; en un sendero, el mayor). Si el tramo es
   * más corto que los recortes, un solo punto.
   */
  private range(e: number, back: number, side: number): [number, number] {
    const t = this.net.trim;
    const L = this.net.length[e];
    const atFrom = side < 0 ? t[e * 4] : side > 0 ? t[e * 4 + 1] : Math.max(t[e * 4], t[e * 4 + 1]);
    const atTo = side < 0 ? t[e * 4 + 2] : side > 0 ? t[e * 4 + 3] : Math.max(t[e * 4 + 2], t[e * 4 + 3]);
    const first = back ? atTo : atFrom;
    const last = back ? atFrom : atTo;
    const [lo, hi] = this.stretch(e);
    const s0 = Math.max(first, back ? L - hi : lo);
    const s1 = Math.min(L - last, back ? L - lo : hi);
    if (s0 <= s1) return [s0, s1];
    const s = (L * first) / Math.max(first + last, 1e-6);
    return [s, s];
  }

  /** ¿Se llega caminando hasta esa punta del tramo? (`end`: 0 el inicio del dibujo, 1 el final). */
  private reaches(e: number, end: number): boolean {
    const [lo, hi] = this.stretch(e);
    return hi > lo && (end ? hi >= this.net.length[e] : lo <= 0);
  }

  /**
   * A lo ancho (m desde el eje, positivo a la derecha del dibujo): en una vereda, entre el
   * bordillo y la pared según `walking.lane`, cada uno por la mitad que le queda a su derecha
   * (así los que van y los que vienen no se chocan); en un sendero, por su derecha.
   */
  private offsetFor(e: number, back: number, side: number, u: number, s: number): number {
    const net = this.net;
    const w = this.cfg.walking;
    if (side === 0) return (back ? -1 : 1) * (0.1 + 0.9 * u) * net.half[e] * w.pathLane;
    const [lo, hi] = w.lane;
    const mid = (lo + hi) / 2;
    // Su derecha da hacia la pared si va en el sentido del dibujo por la vereda derecha (o al revés por la izquierda).
    const outer = side > 0 === (back === 0);
    const lane = outer ? mid + u * (hi - mid) : lo + u * (mid - lo);
    const [curb, sidewalk] = net.sidewalk(e, side, back ? net.length[e] - s : s);
    return side * (curb + lane * sidewalk);
  }

  /** Punto del eje de un tramo a `a` m de su inicio (en el sentido del dibujo). */
  private centerAt(e: number, a: number, out: EdgePoint): EdgePoint {
    const net = this.net;
    const k0 = net.start[e];
    const k1 = net.start[e + 1] - 1;
    let lo = k0;
    let hi = k1 - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (net.arc[mid] <= a) lo = mid;
      else hi = mid - 1;
    }
    const k = lo;
    const seg = net.arc[k + 1] - net.arc[k];
    const t = seg > 0 ? THREE.MathUtils.clamp((a - net.arc[k]) / seg, 0, 1) : 0;
    const ex = net.x[k + 1] - net.x[k];
    const ez = net.z[k + 1] - net.z[k];
    const len = Math.hypot(ex, ez) || 1;
    out.x = net.x[k] + ex * t;
    out.z = net.z[k] + ez * t;
    out.dx = ex / len;
    out.dz = ez / len;
    // Normal de cada vértice = promedio de sus dos tramos: la vereda no salta en los quiebres.
    const n0x = -out.dz;
    const n0z = out.dx;
    let ax = n0x;
    let az = n0z;
    let bx = n0x;
    let bz = n0z;
    if (k > k0) {
      const px = net.x[k] - net.x[k - 1];
      const pz = net.z[k] - net.z[k - 1];
      const pl = Math.hypot(px, pz) || 1;
      ax = (n0x - pz / pl) / 2;
      az = (n0z + px / pl) / 2;
    }
    if (k + 1 < k1) {
      const qx = net.x[k + 2] - net.x[k + 1];
      const qz = net.z[k + 2] - net.z[k + 1];
      const ql = Math.hypot(qx, qz) || 1;
      bx = (n0x - qz / ql) / 2;
      bz = (n0z + qx / ql) / 2;
    }
    const nx = ax + (bx - ax) * t;
    const nz = az + (bz - az) * t;
    const nl = Math.hypot(nx, nz) || 1;
    out.nx = nx / nl;
    out.nz = nz / nl;
    return out;
  }

  /** Dónde queda la persona en su tramo (x, z), con su desplazamiento a lo ancho. */
  private place(p: Person): void {
    const L = this.net.length[p.edge];
    this.centerAt(p.edge, p.back ? L - p.s : p.s, _edge);
    p.x = _edge.x + _edge.nx * p.lateral;
    p.z = _edge.z + _edge.nz * p.lateral;
  }

  /**
   * Punto de partida en un tramo (su comienzo en ese lado y sentido) para alguien con ese desplazamiento;
   * con `y`, el primero donde haya paso (en la punta puede haber un poste o la esquina redondeada).
   */
  private entry(e: number, back: number, side: number, u: number, out: { x: number; z: number; lane: number; s: number }, y?: number): void {
    const c = this.cfg.clearance;
    const [s0, s1] = this.range(e, back, side);
    const L = this.net.length[e];
    let s = s0;
    const offset = this.offsetFor(e, back, side, u, s);
    let lane = y === undefined ? offset : NaN;
    for (let at = s0; Number.isNaN(lane) && at <= Math.min(s0 + c.corner, s1); at += c.ahead) {
      lane = this.freeLane(e, back, side, (s = at), this.offsetFor(e, back, side, u, at), y!);
    }
    if (Number.isNaN(lane)) lane = this.offsetFor(e, back, side, u, (s = s0));
    this.centerAt(e, back ? L - s : s, _edge);
    out.s = s;
    out.lane = lane;
    out.x = _edge.x + _edge.nx * lane;
    out.z = _edge.z + _edge.nz * lane;
  }

  /** Suelo o tablero más alto por debajo de maxY. */
  private surface(x: number, z: number, maxY: number): number {
    return Math.max(this.ground.heightmap.ground(x, z), this.ground.deckAt(x, z, maxY));
  }

  /** ¿Se vería aparecer? (cerca y dentro del cuadro). */
  private visible(p: Person, camera: THREE.Camera): boolean {
    _v.set(p.x, this.ground.heightmap.ground(p.x, p.z) + 1, p.z);
    return _v.distanceTo(camera.position) < this.cfg.popDistance && this.frustum.containsPoint(_v);
  }

  /**
   * Salida al llegar a la punta del tramo: al azar entre los tramos del nodo, pesados por lo
   * concurrida que es cada vía y un poco por seguir derecho; volver por donde vino, solo si no
   * hay otra. Del tramo elegido, el lado cuya punta queda más cerca (dobla la esquina por su
   * vereda o, si hace falta, cruza la calle).
   */
  private choose(p: Person): void {
    const net = this.net;
    const node = net.endNode(p.edge, p.back);
    const L = net.length[p.edge];
    this.centerAt(p.edge, p.back ? 0 : L, _edge);
    const sign = p.back ? -1 : 1;
    const dx = _edge.dx * sign;
    const dz = _edge.dz * sign;
    const reverse = p.edge * 2 + (1 - p.back);
    let total = 0;
    let options = 0;
    // Si algo corta el tramo antes de su punta, ahí se da la vuelta.
    const arrived = this.reaches(p.edge, p.back ? 0 : 1);
    for (let k = net.outStart[node]; arrived && k < net.outStart[node + 1]; k++) {
      const code = net.outEdge[k];
      if (code === reverse) continue;
      total += this.exitWeight(code, dx, dz);
      options++;
    }
    let code = reverse;
    if (options > 0 && total > 0) {
      let r = Math.random() * total;
      for (let k = net.outStart[node]; k < net.outStart[node + 1]; k++) {
        const c = net.outEdge[k];
        if (c === reverse) continue;
        r -= this.exitWeight(c, dx, dz);
        if (r <= 0) {
          code = c;
          break;
        }
      }
    }
    const e = code >> 1;
    const back = code & 1;
    let side = 0;
    if (!net.isPath(e)) {
      // El lado cuya punta queda más cerca de donde está.
      let best = Infinity;
      for (const s of SIDES) {
        if ((s < 0 ? net.left[e] : net.right[e]) <= 0) continue;
        this.entry(e, back, s, p.u, _point);
        const d = Math.hypot(_point.x - p.x, _point.z - p.z);
        if (d < best) {
          best = d;
          side = s;
        }
      }
    }
    p.nextEdge = e;
    p.nextBack = back;
    p.nextSide = side;
    this.entry(e, back, side, p.u, _point, p.y);
    p.lane = _point.lane;
    p.nextS = _point.s;
    const h = p.hop;
    h.x0 = p.x;
    h.z0 = p.z;
    h.x1 = _point.x;
    h.z1 = _point.z;
    h.length = Math.hypot(h.x1 - h.x0, h.z1 - h.z0);
    h.s = 0;
    p.crossing = h.length > this.cfg.walking.crossingMin || this.ground.roadway((h.x0 + h.x1) / 2, (h.z0 + h.z1) / 2);
  }

  private exitWeight(code: number, dx: number, dz: number): number {
    const net = this.net;
    const e = code >> 1;
    if (!this.reaches(e, code & 1)) return 0;
    this.centerAt(e, code & 1 ? net.length[e] : 0, _edge2);
    const sign = code & 1 ? -1 : 1;
    const straight = Math.max(0, dx * _edge2.dx * sign + dz * _edge2.dz * sign);
    return (this.density[net.kind[e]] + 1) * (1 + this.cfg.walking.straightBias * straight);
  }

  /** Desde ahora la gente vuelve a apartarse; quien tiene encima al jugador o su carro, recién cuando salen. */
  notice(obstacles: readonly TrafficObstacle[]): void {
    for (const p of this.people) p.covered = this.under(p, obstacles);
  }

  /** ¿Tiene encima al jugador o su carro? */
  private under(p: Person, obstacles: readonly TrafficObstacle[]): boolean {
    const { personal } = this.cfg.avoid;
    return obstacles.some(({ x, z, radius, shape }) => {
      if (!shape) return Math.hypot(p.x - x, p.z - z) < Math.max(personal, radius);
      const [dx, dz] = [p.x - shape.x, p.z - shape.z];
      const margin = personal / 2;
      return Math.abs(dx * shape.dirX + dz * shape.dirZ) < shape.halfLength + margin && Math.abs(dz * shape.dirX - dx * shape.dirZ) < shape.halfWidth + margin;
    });
  }

  /** Un cuadro de una persona: camina, dobla, espera, cruza, se detiene o conversa. */
  private step(p: Person, dt: number, traffic: PedestrianTraffic | null, obstacles: readonly TrafficObstacle[]): void {
    const cfg = this.cfg;
    const w = cfg.walking;
    let target = p.speed;
    let face = p.heading;
    this.dt = dt;
    if (p.covered) {
      if (this.under(p, obstacles)) obstacles = NOTHING;
      else p.covered = false;
    }
    p.x -= p.awayX;
    p.z -= p.awayZ;

    if (p.mode === CHAT) {
      p.timer -= dt;
      if (p.partner) face = Math.atan2(-(p.partner.z - p.z), p.partner.x - p.x);
      if (p.timer <= 0 || this.cornered(p, dt)) this.leaveChat(p);
      else if (p.partner && p.clip.name === 'talk' && Math.random() < dt / this.cfg.chat.turn) {
        // Ahora habla la otra persona.
        this.setClip(p.partner, this.crowd.clip(p.partner.character, 'talk'));
        this.setClip(p, this.crowd.clip(p.character, 'listen'));
      }
      target = 0;
    } else if (p.mode === STAND) {
      p.timer -= dt;
      target = 0;
      face = p.face;
      if (p.timer <= 0 || this.cornered(p, dt)) {
        p.mode = WALK;
        p.prop = p.carry;
        this.setClip(p, p.walk);
      }
    } else if (p.mode === PAUSE) {
      p.timer -= dt;
      target = 0;
      if (p.timer <= 0) this.startHop(p);
    } else if (p.mode === WAIT) {
      p.timer += dt;
      target = 0;
      const h = p.hop;
      face = Math.atan2(-(h.z1 - h.z0), h.x1 - h.x0);
      const c = cfg.crossing;
      if (p.timer > c.patience || !traffic || traffic.clearOf(h.x0, h.z0, h.x1, h.z1, c.clear, c.near, c.moving)) {
        p.mode = HOP;
        this.setClip(p, p.walk);
      }
    }

    // Caminando esquiva (ver avoid); cruzando la calle, solo se detiene ante el jugador o su carro.
    if (p.mode === WALK) target = this.avoid(p, target, obstacles);
    else if (p.mode === HOP) {
      const dirX = Math.cos(p.heading);
      const dirZ = -Math.sin(p.heading);
      for (const o of obstacles) {
        const rx = o.x - p.x;
        const rz = o.z - p.z;
        const along = rx * dirX + rz * dirZ;
        const across = Math.abs(rx * dirZ - rz * dirX);
        if (along > 0 && along < cfg.avoid.lookAhead + o.radius && across < cfg.avoid.space + o.radius) target = 0;
      }
    }

    // Velocidad (arranca y frena en un par de pasos) y animación: caminar o parada.
    p.v += THREE.MathUtils.clamp(target - p.v, -w.accel * dt, w.accel * dt);
    if (p.mode === WALK || p.mode === HOP) {
      this.setClip(p, p.v < w.idleBelow && target === 0 ? p.idle : p.walk);
    }

    if (p.mode === WALK) {
      const [, s1] = this.range(p.edge, p.back, p.side);
      p.s = Math.min(p.s + p.v * dt, s1);
      p.lateral += THREE.MathUtils.clamp(p.offset - p.lateral, -w.lateralSpeed * dt, w.lateralSpeed * dt);
      // place deja en _edge el punto del eje: de ahí sale hacia dónde mira.
      this.place(p);
      const sign = p.back ? -1 : 1;
      face = Math.atan2(-_edge.dz * sign, _edge.dx * sign);
      if (p.s >= s1 || p.ended) {
        p.ended = false;
        // Al final del tramo: elige por dónde sigue y a veces se detiene un rato antes.
        this.choose(p);
        if (Math.random() < w.pause.chance) {
          p.mode = PAUSE;
          p.timer = THREE.MathUtils.randFloat(w.pause.seconds[0], w.pause.seconds[1]);
          this.setClip(p, p.idle);
        } else this.startHop(p);
      }
    } else if (p.mode === HOP) {
      const h = p.hop;
      h.s += p.v * dt;
      if (h.length > 1e-3) face = Math.atan2(-(h.z1 - h.z0), h.x1 - h.x0);
      if (h.s >= h.length) {
        p.edge = p.nextEdge;
        p.back = p.nextBack;
        p.side = p.nextSide;
        p.offset = p.lane;
        p.lateral = p.offset;
        p.looked = -1;
        p.s = p.nextS;
        p.mode = WALK;
        p.crossing = false;
        this.place(p);
      } else {
        const t = h.length > 0 ? h.s / h.length : 1;
        p.x = h.x0 + (h.x1 - h.x0) * t;
        p.z = h.z0 + (h.z1 - h.z0) * t;
        if (p.crossing) {
          const o = this.crossers[this.crossing] ?? { x: 0, z: 0, radius: 0 };
          this.crossers[this.crossing++] = o;
          o.x = p.x;
          o.z = p.z;
          o.radius = cfg.crossing.obstacle;
        }
      }
    }

    if (p.mode !== HOP && p.mode !== WAIT) this.giveWay(p, obstacles);
    this.dodge(p, obstacles, dt);
    p.x += p.awayX;
    p.z += p.awayZ;
    if (p.haste > 1) face = Math.atan2(-p.awayZ, p.awayX);

    // Gira de a poco hacia donde va; sube o baja de a un escalón (rampas, puentes).
    let turn = face - p.heading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    p.heading += THREE.MathUtils.clamp(turn, -w.turnRate * dt, w.turnRate * dt);
    if (Math.abs(p.x - p.floorX) + Math.abs(p.z - p.floorZ) > cfg.clearance.every) {
      p.floorX = p.x;
      p.floorZ = p.z;
      p.floor = this.ground.floorAt(p.x, p.z, p.y + w.stepHeight);
    }
    p.y = Math.max(this.surface(p.x, p.z, p.y - p.lift + w.stepHeight), p.floor) + p.lift;

    p.shown = Math.min(1, p.shown + dt / people.draw.appearSeconds);

    // Animación: la de caminar al ritmo de sus pasos (sin patinar), las demás a ritmo normal.
    const c = p.clip;
    const rate = c.stride > 0 ? Math.max(p.v, p.haste) / (c.stride * p.scale) : 1;
    p.phase = (p.phase + (dt * rate) / c.duration) % 1;
    if (p.prev) {
      p.prevPhase = (p.prevPhase + dt / p.prev.duration) % 1;
      p.fade -= dt;
      if (p.fade <= 0) p.prev = null;
    }
  }

  /**
   * Los sitios fijos (puestos, paraderos, bancas): cada tanto llena los que tocan a esta hora y vacía los
   * que ya no. Nadie aparece ni se va a la vista, salvo recién llegado, cuando la calle se está armando.
   */
  private post(dt: number, focusX: number, focusZ: number, camera: THREE.Camera): void {
    const cfg = this.cfg.places;
    this.placesIn -= dt;
    if (this.placesIn > 0 || !this.candidates.length) return;
    this.placesIn = cfg.every;
    const taken = new Set<string>();
    for (const place of this.ground.places()) {
      const { share, hours, clips } = cfg[place.kind];
      if (this.hours < hours[0] || this.hours > hours[1] || Math.hypot(place.x - focusX, place.z - focusZ) > this.cfg.radius) continue;
      // El mismo sitio, a la misma hora, siempre igual.
      const luck = Math.abs(Math.sin(place.x * 12.9898 + place.z * 78.233 + Math.floor(this.hours) * 3.7) * 43758.5453) % 1;
      if (luck >= share) continue;
      const key = `${place.x.toFixed(1)},${place.z.toFixed(1)}`;
      taken.add(key);
      if (this.posted.has(key) || this.people.length >= this.cfg.maxPeople) continue;
      // Un puesto que asoma a la calzada se queda sin nadie: su lugar cae entre los carros.
      if (this.ground.roadway(place.x, place.z)) continue;
      const p = this.create(this.candidates[0], 0, 0, 0, true, place);
      p.x = place.x;
      p.z = place.z;
      p.y = this.surface(p.x, p.z, this.ground.heightmap.ground(p.x, p.z) + this.cfg.walking.stepHeight);
      if (this.arrived > cfg.settle && this.visible(p, camera)) {
        this.pool.push(p);
        continue;
      }
      p.place = key;
      // No está en ningún tramo: nadie lo cuenta al caminar por el suyo (ver freeLane).
      p.edge = -1;
      p.mode = STAND;
      p.timer = Infinity;
      p.face = p.heading = -place.face + THREE.MathUtils.randFloatSpread(place.kind === 'wait' ? 0.7 : 0.1);
      p.lift = place.seat === undefined ? 0 : place.seat - people.sit.height * p.scale;
      const clip = this.pickClip(p, clips);
      p.prop = PROPS[clip.name as keyof typeof PROPS] ?? (place.kind === 'wait' ? p.carry : PROPS.none);
      this.setClip(p, clip, true);
      this.posted.set(key, p);
      this.people.push(p);
    }
    for (const [key, p] of this.posted) {
      if (!taken.has(key) && !this.visible(p, camera)) this.remove(this.people.indexOf(p));
    }
  }

  /** Con el jugador encima (llegó de un salto o le camina contra), se hace a un lado: nadie atraviesa a nadie. */
  private giveWay(p: Person, obstacles: readonly TrafficObstacle[]): void {
    const { personal } = this.cfg.avoid;
    if (p.lift) return;
    for (const o of obstacles) {
      // Con un carro no: ya se detienen ante él.
      if (o.radius > personal) continue;
      const [rx, rz] = [p.x - o.x, p.z - o.z];
      const d = Math.hypot(rx, rz);
      if (d >= personal) continue;
      const angle = d > 0.02 ? Math.atan2(rz, rx) : p.phase * Math.PI * 2;
      for (const turn of [0, 1, -1, 2, -2, 3]) {
        const [x, z] = [o.x + Math.cos(angle + turn) * personal, o.z + Math.sin(angle + turn) * personal];
        if (this.ground.solid(x, z, p.y + this.cfg.clearance.height) || (p.side && this.ground.roadway(x, z))) continue;
        if (p.edge >= 0) {
          const L = this.net.length[p.edge];
          this.centerAt(p.edge, p.back ? L - p.s : p.s, _edge);
          const along = (x - _edge.x) * _edge.dx + (z - _edge.z) * _edge.dz;
          p.s = THREE.MathUtils.clamp(p.s + (p.back ? -along : along), 0, L);
          p.lateral = (x - _edge.x) * _edge.nx + (z - _edge.z) * _edge.nz;
          if (p.mode !== WALK) p.offset = p.lane = p.lateral;
        }
        p.x = x;
        p.z = z;
        return;
      }
    }
  }

  /**
   * Viene el carro del jugador: se hace a un lado con tiempo y, si hace falta, de un salto. Nunca se
   * atropella a nadie. Cuando ya pasó, vuelve a su lugar.
   */
  private dodge(p: Person, obstacles: readonly TrafficObstacle[], dt: number): void {
    const { look, margin, hurry, back, reach } = this.cfg.dodge;
    p.haste = 0;
    if (p.lift) return;
    for (const { shape } of obstacles) {
      if (!shape || Math.abs(shape.low - p.y) > 2) continue;
      const speed = shape.vx * shape.dirX + shape.vz * shape.dirZ;
      const [x, z] = [p.x + p.awayX, p.z + p.awayZ];
      const [dx, dz] = [x - shape.x, z - shape.z];
      if (Math.abs(dx) + Math.abs(dz) > shape.halfLength * 2 + Math.abs(speed) * look + 3) continue;
      const u = dx * shape.dirX + dz * shape.dirZ;
      const w = dz * shape.dirX - dx * shape.dirZ;
      const ahead = shape.halfLength + margin / 2;
      if (u > ahead + Math.max(0, speed) * look || u < -ahead + Math.min(0, speed) * look) continue;
      const lane = shape.halfWidth + margin;
      if (Math.abs(w) >= lane) {
        // Ya está a un lado: ahí espera a que pase.
        if (Math.abs(w) < lane + 0.5 && (p.awayX || p.awayZ)) return;
        continue;
      }
      // El lado más cercano, salvo que ahí haya una pared.
      let side = w < 0 ? -1 : 1;
      const spot = (s: number): [number, number] => [x - shape.dirZ * (s * lane - w), z + shape.dirX * (s * lane - w)];
      const height = p.y + this.cfg.clearance.height;
      if (this.ground.solid(...spot(side), height) && !this.ground.solid(...spot(-side), height)) side = -side;
      const need = side * lane - w;
      // Encima ya del carro no hay tiempo de correr.
      const inside = Math.abs(u) < shape.halfLength + 0.2 && Math.abs(w) < shape.halfWidth + 0.2;
      const step = inside ? need - side * (margin - 0.25) : Math.sign(need) * Math.min(Math.abs(need), hurry * dt);
      const move = Math.abs(step) < hurry * dt ? Math.sign(need) * Math.min(Math.abs(need), hurry * dt) : step;
      const [ax, az] = [p.awayX - shape.dirZ * move, p.awayZ + shape.dirX * move];
      if (Math.hypot(ax, az) > reach) continue;
      p.awayX = ax;
      p.awayZ = az;
      p.haste = hurry;
      return;
    }
    const far = Math.hypot(p.awayX, p.awayZ);
    if (!far) return;
    const keep = Math.max(0, 1 - (back * dt) / far);
    p.awayX *= keep;
    p.awayZ *= keep;
  }

  /** ¿Le apareció encima un árbol, un poste o un carro a quien está de pie? (llegan después que la gente; se mira cada tanto) */
  private cornered(p: Person, dt: number): boolean {
    return !p.place && Math.random() < dt && this.ground.solid(p.x, p.z, p.y + this.cfg.clearance.height);
  }

  /** Sale hacia el tramo siguiente: si hay que cruzar la calle, primero espera en el borde. */
  private startHop(p: Person): void {
    p.mode = p.crossing ? WAIT : HOP;
    p.timer = 0;
    this.setClip(p, p.crossing ? p.idle : p.walk);
  }

  /** Se da la vuelta en su vereda (algo le bloquea el paso). */
  private turnAround(p: Person): void {
    const L = this.net.length[p.edge];
    p.back = 1 - p.back;
    p.s = L - p.s;
    p.offset = p.lane;
    p.looked = -1;
    p.blocked = 0;
  }

  /** Termina la conversación: se van cada uno por su lado o juntos. */
  private leaveChat(p: Person): void {
    const q = p.partner;
    p.mode = WALK;
    p.partner = null;
    this.setClip(p, p.walk);
    if (!q) return;
    q.partner = null;
    q.mode = WALK;
    this.setClip(q, q.walk);
    // Uno de los dos se da la vuelta: se van por lados opuestos o, a veces, juntos.
    if (Math.random() < this.cfg.chat.leaveTogether) {
      q.speed = p.speed;
      this.turnAround(q);
    } else this.turnAround(p);
    q.timer = 0;
  }

  /** Entrega a quienes se ven a People, cada uno en su cuadro de animación. */
  private draw(camera: THREE.PerspectiveCamera): void {
    const { crowd } = this;
    crowd.begin();
    for (const p of this.people) {
      const tall = crowd.characters[p.character].data.height * p.scale;
      _sphere.center.set(p.x, p.y + tall / 2, p.z);
      _sphere.radius = tall / 2 + SPHERE_MARGIN;
      p.seen = this.frustum.intersectsSphere(_sphere);
      if (!p.seen) continue;
      const distance = _sphere.center.distanceTo(camera.position);
      const at = p.phase * p.clip.frames;
      const frame = Math.min(Math.floor(at), p.clip.frames - 1);
      p.frame = p.clip.start + frame;
      if (p.prev) {
        p.other = p.prev.start + Math.min(Math.floor(p.prevPhase * p.prev.frames), p.prev.frames - 1);
        p.blend = Math.max(p.fade, 0) / this.cfg.blend;
      } else if (distance < people.draw.smoothTo) {
        p.other = p.clip.start + ((frame + 1) % p.clip.frames);
        p.blend = at - frame;
      } else p.blend = 0;
      crowd.add(p, distance);
    }
    crowd.commit();
  }
}

const SIDES = [-1, 1] as const;
/** Tope de listas por tramo guardadas (se rehacen si se pasa: tramos que ya no se usan). */
const MAX_EDGE_LISTS = 4096;
const NOBODY: readonly Person[] = [];
const NOTHING: readonly TrafficObstacle[] = [];
const _bounds: [number, number] = [0, 0];

/** Margen (m) de la esfera con que se descarta a quien no se ve (brazos, pelo). */
const SPHERE_MARGIN = 0.5;
const _edge: EdgePoint = { x: 0, z: 0, dx: 1, dz: 0, nx: 0, nz: 1 };
const _edge2: EdgePoint = { x: 0, z: 0, dx: 1, dz: 0, nx: 0, nz: 1 };
/** Los puntos del eje donde se mira si hay paso. */
const _looks: EdgePoint[] = Array.from({ length: 3 }, () => ({ x: 0, z: 0, dx: 0, dz: 0, nx: 0, nz: 0 }));
const _span: [number, number] = [0, 0];
const _point = { x: 0, z: 0, lane: 0, s: 0 };
const _color = new THREE.Color();
const _v = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
