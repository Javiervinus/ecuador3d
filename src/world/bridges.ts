import * as THREE from 'three/webgpu';
import { download } from '../core/retry';
import type { GameConfig, WorldManifest } from '../core/types';
import { measure } from '../render/bounds';
import { halfFloats } from '../render/halfFloats';
import { InstancedMesh } from '../render/instancing';
import { roadSurfaceUniforms } from '../render/materials';
import { deckLampLight, deckLamps, deckSurface, edgePaint, edgeStain, railCover, underside } from '../render/shading/deck';
import { film, lampSheen, soak } from '../render/shading/rain';
import { tideMark } from '../render/shading/waterLine';
import { shareObserver } from '../render/observer';
import { type Surface, SurfaceMaterial } from '../render/surfaceMaterial';
import { tsl } from '../render/tsl';
import type { Pass } from '../vehicles/passage';
import { type RailModel, type RailPoint, buildRail, painted, postGeometry, railHeight, railOn } from './bridgeRails';
import { type CanopyModel, type Rib, buildCanopy, ribGeometry } from './canopies';
import type { Grounds } from './grounds/grounds';
import type { Heightmap } from './heightmap';
import { insideRing } from './rings';
import { POLE } from './lampPoles';
import type { LampData } from './streetLamps';

type BridgeConfig = GameConfig['bridges'];
type LightsConfig = GameConfig['render']['lighting']['streetLights'];
/**
 * Bordes que sabe dibujar: barrera de concreto (vehiculares), bordillo con baranda metálica, o
 * nada (el lado de tierra de un muelle: el tablero sigue a ras del paseo).
 */
const STYLES = ['barrier', 'railing', 'none'] as const;
type Style = (typeof STYLES)[number];

/** Parte de cada punto del eje (contrato con pipeline/build_world.py → step_bridges). */
const PART = { span: 0, ramp: 1, stairs: 2 } as const;
/**
 * Banderas de `open`, por tramo (contrato con pipeline/overpasses.py): lado sin borde, porque ahí
 * entra otra calzada, tramo que otro tablero cubre entero (ni se dibuja ni se pisa) y entrada a pie a la vereda de al lado.
 */
const OPEN = { left: 1, right: 2, covered: 4, gate: 8 } as const;

/** Un puente de public/world/bridges.json. */
interface BridgeRecord {
  /** Tipo (config/region.json → bridges.kinds): define barandas, pilas y pendientes. */
  kind: string;
  name: string;
  /** Ancho de la calzada o del paso (m), sin los bordes. */
  width: number;
  /** Borde a cada lado (vereda o bordillo, m). */
  margin: number;
  /** Espesor del tablero (m). */
  deck: number;
  lanes: number;
  oneway: boolean;
  /** Material de la calzada (config/game.json → roads.materials). */
  surface: string;
  covered: boolean;
  /** Colgado de otro tablero (ciclovía o vereda de un puente): sin pilas propias. */
  attached: boolean;
  /** Eje: x, z, y (superficie del tablero) por punto. */
  pts: number[];
  /** Parte de cada punto (PART). */
  part: number[];
  /**
   * Borde de cada lado, [izquierda, derecha] según el sentido del eje (STYLES); sin él, el del
   * tipo en los dos. Los muelles llevan baranda solo del lado del agua.
   */
  edges?: string[];
  /** Banderas OPEN del tramo que empieza en cada punto; sin él, todo el borde va cerrado. */
  open?: number[];
  /** Calzadas que pasan por debajo (medio ancho, x0, z0, x1, z1): ahí no va ninguna pila. */
  under?: number[][];
  /**
   * Lo puso el paso `overpasses` (está prendido en `bridges.overpass.switch` de config/region.json). Un puente
   * apagado no lo lleva, y se dibuja y se choca igual que antes de ese paso.
   */
  fitted?: number;
}

interface BridgesFile {
  bridges: BridgeRecord[];
  /** Postes sobre los tableros: x, z, y (tablero), alto de la luz, brazo (rad), banderas (las de lamps.bin). */
  lamps: number[][];
  /** Palmeras de los muelles: x, z, y (tablero), alto y semilla (ver world/palms.ts). */
  palms?: number[][];
}

/** Postes sobre los tableros, para el alumbrado (ver world/streetLamps.ts). */
export interface DeckLamps {
  count: number;
  x: Float32Array;
  z: Float32Array;
  y: Float32Array;
  h: Float32Array;
  arm: Float32Array;
  flags: Uint8Array;
  /** 1 = tablero a ras del suelo (muelle): el poste alumbra también el suelo, como uno de la calle. */
  ground: Uint8Array;
  /** Qué poste se dibuja (lampPoles.ts → `POLE`); ninguno si lo dibuja un lugar (config/sites → posts): aquí va solo su luz. */
  pole: Uint8Array;
}

/** Lo que `deckAt` deja además de la altura: el material de la calzada (agarre del carro). */
export interface DeckHit {
  y: number;
  surface: string;
}

/** Eje remuestreado de un puente: posición, dirección y pendiente por fila. */
interface Rows {
  n: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  s: Float64Array;
  /** Dirección horizontal (unitaria). */
  tx: Float64Array;
  tz: Float64Array;
  /** Factor de inglete: en las curvas el ancho se mantiene. */
  miter: Float64Array;
  slope: Float64Array;
  /** Parte del tramo que empieza en cada fila. */
  part: Uint8Array;
  /** Banderas OPEN del tramo que empieza en cada fila. */
  open: Uint8Array;
}

/** Atributo `aDeck` de lo que no es calzada (concreto, pilas…): canal -1 = color por vértice. */
const NOT_DECK: readonly number[] = [0, 0, -1, 0];
/** Canal -2: concreto con la punta pintada a franjas (`edgePaint`); su `aSurfaceUv` va en metros desde la punta y sobre la calzada. */
const PAINTED: readonly number[] = [0, 0, -2, 0];
/** Canal -3: el concreto de un borde, sin pintar; su `aSurfaceUv` va en metros a lo largo del puente y sobre la calzada. */
const EDGE: readonly number[] = [0, 0, -3, 0];
/** Canal -5: el costado de un vano de calzada, donde el shader mete la losa que vuela y la primera viga (`underside`); su `aSurfaceUv`, como la del canal -3, y primero de qué lado va. Canal -6 (en `build`): la panza, con sus vigas. */
const FASCIA = { left: [-1, 0, -5, 0], right: [1, 0, -5, 0] } as const;
/** El concreto de una pila: como el de un borde, sin juntas; su `aSurfaceUv` va en metros alrededor y, hacia abajo, desde el tope del muro. */
const PILLAR: readonly number[] = [0, 0, -3.25, 0];
const _post = new THREE.Matrix4();
/** Color por vértice de la calzada: la pinta el shader (ver BridgeMaterial). */
const WHITE = new THREE.Color(1, 1, 1);

/** Lista de números que crece, en 32 bits: los puentes suman medio millón de vértices y en un arreglo común ocupan el doble. */
class Column<T extends Float32Array | Uint32Array> {
  length = 0;

  constructor(public data: T) {}

  push(...values: number[]): void {
    if (this.length + values.length > this.data.length) {
      const next = new (this.data.constructor as new (n: number) => T)(Math.max(this.data.length * 2, this.length + values.length));
      next.set(this.data);
      this.data = next;
    }
    for (const v of values) this.data[this.length++] = v;
  }

  done(): T {
    return this.data.slice(0, this.length) as T;
  }
}
const floats = (): Column<Float32Array> => new Column(new Float32Array(256));

/** De -1 a 1 en 8 bits, y de 0 a 1 en 8 bits: los puentes están siempre en la memoria de la tarjeta. */
/** `from` × `scale` redondeado en `to`: con un lazo, que `TypedArray.from` con función es unas veinte veces más lento. */
const pack = <T extends Int8Array | Uint8Array>(from: Float32Array, to: T, scale: number): T => {
  for (let i = 0; i < from.length; i++) to[i] = Math.round(from[i] * scale);
  return to;
};
const signedBytes = (from: Float32Array): Int8Array => pack(from, new Int8Array(from.length), 127);
const bytes = (from: Float32Array): Uint8Array => pack(from, new Uint8Array(from.length), 255);

/** Vértices e índices de una malla en construcción (normales y color por vértice). */
class MeshData {
  readonly pos = floats();
  readonly nor = floats();
  readonly col = floats();
  readonly idx = new Column(new Uint32Array(256));
  /** Tablero: coordenadas en metros (a lo ancho desde el eje, a lo largo). Barandas: a lo largo y altura. */
  readonly uv = floats();
  /** Tablero: medio ancho de calzada, código de carriles, canal del material y si tiene veredas. */
  readonly deck = floats();

  get count(): number {
    return this.pos.length / 3;
  }

  vertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    c: THREE.Color,
    u = 0,
    v = 0,
    deck: readonly number[] = NOT_DECK,
  ): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c.r, c.g, c.b);
    this.uv.push(u, v);
    this.deck.push(deck[0], deck[1], deck[2], deck[3]);
    return this.count - 1;
  }

  /** Cuadrilátero a-b-c-d, con la cara hacia donde apuntan las normales de sus vértices; con `back`, hacia el otro lado (el revés de una lámina que deja pasar la luz). */
  quad(a: number, b: number, c: number, d: number, back = false): void {
    const p = this.pos.data;
    const n = this.nor.data;
    const ux = p[b * 3] - p[a * 3];
    const uy = p[b * 3 + 1] - p[a * 3 + 1];
    const uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3];
    const vy = p[c * 3 + 1] - p[a * 3 + 1];
    const vz = p[c * 3 + 2] - p[a * 3 + 2];
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    let dot = 0;
    for (const k of [a, b, c, d]) dot += fx * n[k * 3] + fy * n[k * 3 + 1] + fz * n[k * 3 + 2];
    if (dot >= 0 !== back) this.idx.push(a, b, c, a, c, d);
    else this.idx.push(a, c, b, a, d, c);
  }

  /** Une dos filas de vértices (misma cantidad) con cuadriláteros. */
  strip(prev: number[], row: number[]): void {
    for (let k = 0; k + 1 < row.length; k++) this.quad(prev[k], prev[k + 1], row[k + 1], row[k]);
  }

  geometry(kind: 'solid' | 'rail'): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.done(), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(signedBytes(this.nor.done()), 3, true));
    g.setAttribute('aSurfaceUv', new THREE.BufferAttribute(this.uv.done(), 2));
    if (kind === 'solid') {
      g.setAttribute('color', new THREE.BufferAttribute(bytes(this.col.done()), 3, true));
      g.setAttribute('aDeck', new THREE.BufferAttribute(halfFloats(this.deck.done()), 4));
    }
    // Luz de los postes sobre el tablero (ver `bakeNight`); en cero hasta que cargan los postes.
    g.setAttribute('aLamp', new THREE.BufferAttribute(halfFloats(this.count * 4), 4));
    const index = this.idx.done();
    g.setIndex(new THREE.BufferAttribute(this.count > 65535 ? index : Uint16Array.from(index), 1));
    measure(g);
    return g;
  }
}

/** Mallas de una zona: todo el concreto y la calzada en una, las barandas (con transparencia) en otra, y dónde van las piezas repetidas: los postes de cada baranda con forma propia y los marcos de cada techo. */
interface Group {
  solid: MeshData;
  rail: MeshData;
  posts: Map<RailModel | Rib, number[]>;
}

/** Tramo del índice de física: eje de a a b con su altura, medio ancho, puente y parte. */
interface Segment {
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  half: number;
  bridge: number;
  part: number;
  open: number;
  fitted: boolean;
  /** Lo que la rampa puede estar más alta que quien la toca sin ser muro: el carro que sube por ella la tiene delante, más alta. */
  rise: number;
}

/** Columna de una pila: centro, radio, alto (fondo del tablero), pie y dirección del puente. */
interface Pier {
  x: number;
  z: number;
  r: number;
  top: number;
  base: number;
  dx: number;
  dz: number;
}

/**
 * Concreto (color por vértice) y, en el tablero, la misma calzada que las calles del terreno
 * (color, grano y patrón de cada material, veredas con bordillo y las marcas de carril:
 * amarilla al centro en doble vía, blancas entre carriles y en los bordes), en coordenadas
 * del tablero. Un solo material para las dos cosas: una llamada de dibujo por zona.
 */
class BridgeMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'BridgeMaterial';
  }

  private readonly road: ReturnType<typeof roadSurfaceUniforms>;
  private readonly paint: BridgeConfig['paint'];
  private readonly stain: BridgeConfig['stain'];
  private readonly girders: BridgeConfig['girders'];
  private readonly top: number;

  constructor(roads: GameConfig['roads'], cfg: BridgeConfig) {
    super({ vertexColors: true, roughness: cfg.roughness });
    this.road = roadSurfaceUniforms(roads);
    this.paint = cfg.paint;
    this.stain = cfg.stain;
    this.girders = cfg.girders;
    this.top = cfg.barrier.height;
  }

  protected surface(): Surface {
    const paint = edgePaint(this.road, this.paint).toVar();
    const under = underside(this.girders, this.top);
    const color = tsl.mix(tsl.diffuseColor.rgb.mul(deckSurface(this.road)).mul(edgeStain(this.road, this.stain, under)), paint.rgb, paint.a);
    const shore = tideMark(color, tsl.materialRoughness, tsl.float(1), 'wall');
    return {
      ...shore,
      ...soak(shore.color, shore.roughness, film.on.asphalt),
      emissive: deckLampLight.add(lampSheen(deckLamps, film.on.asphalt)),
      normal: under.normal,
      sunlit: under.sunlit,
      ambient: ({ indirectDiffuse, indirectSpecular }) => {
        indirectDiffuse.mulAssign(under.open);
        indirectSpecular.mulAssign(under.open);
      },
    };
  }
}

/**
 * Baranda metálica de los pasos peatonales: una cinta con barrotes, pasamanos y postes
 * dibujados en el shader. La cobertura de cada píxel es el filtro de caja exacto del patrón
 * (alpha-to-coverage con el MSAA): de lejos los barrotes se funden en una trama, sin moiré.
 */
function createRailMaterial(cfg: BridgeConfig): THREE.MeshStandardNodeMaterial {
  const r = cfg.railing;
  const material = new THREE.MeshStandardNodeMaterial({
    color: cfg.colors.railing,
    roughness: r.roughness,
    metalness: r.metalness,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  });
  material.name = 'bridge-rail';
  material.opacityNode = railCover(r);
  material.emissiveNode = deckLampLight;
  shareObserver(material);
  return material;
}

const segPart = (a: number, b: number): number =>
  a === b ? a : a === PART.stairs || b === PART.stairs ? PART.stairs : PART.ramp;

/** Eje remuestreado cada `step` m como máximo (la luz de los postes se guarda por vértice). */
function resample(b: BridgeRecord, step: number): Rows {
  const p = b.pts;
  const n0 = p.length / 3;
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const parts: number[] = [];
  const open: number[] = [];
  for (let i = 0; i + 1 < n0; i++) {
    const [x0, z0, y0, x1, z1, y1] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2], p[i * 3 + 3], p[i * 3 + 4], p[i * 3 + 5]];
    const m = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step));
    const part = segPart(b.part[i], b.part[i + 1]);
    for (let j = 0; j < m; j++) {
      const t = j / m;
      xs.push(x0 + (x1 - x0) * t);
      zs.push(z0 + (z1 - z0) * t);
      ys.push(y0 + (y1 - y0) * t);
      parts.push(part);
      open.push(b.open?.[i] ?? 0);
    }
  }
  xs.push(p[(n0 - 1) * 3]);
  zs.push(p[(n0 - 1) * 3 + 1]);
  ys.push(p[(n0 - 1) * 3 + 2]);
  parts.push(parts[parts.length - 1] ?? b.part[n0 - 1]);
  open.push(0);
  const n = xs.length;
  const rows: Rows = {
    n,
    x: Float64Array.from(xs),
    y: Float64Array.from(ys),
    z: Float64Array.from(zs),
    s: new Float64Array(n),
    tx: new Float64Array(n),
    tz: new Float64Array(n),
    miter: new Float64Array(n),
    slope: new Float64Array(n),
    part: Uint8Array.from(parts),
    open: Uint8Array.from(open),
  };
  for (let i = 1; i < n; i++) rows.s[i] = rows.s[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  for (let i = 0; i < n; i++) {
    const a = Math.max(i - 1, 0);
    const c = Math.min(i + 1, n - 1);
    let dx = xs[c] - xs[a];
    let dz = zs[c] - zs[a];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    rows.tx[i] = dx;
    rows.tz[i] = dz;
    const ds = rows.s[c] - rows.s[a];
    rows.slope[i] = ds > 1e-6 ? (ys[c] - ys[a]) / ds : 0;
    // Inglete: el tramo de llegada contra la dirección promedio (en una esquina de 90°, √2).
    const sx = xs[i] - xs[a] || xs[c] - xs[i];
    const sz = zs[i] - zs[a] || zs[c] - zs[i];
    const sl = Math.hypot(sx, sz) || 1;
    rows.miter[i] = 1 / Math.max((sx * dx + sz * dz) / sl, 0.6);
  }
  return rows;
}

/** Quita el borde de cada tramo que cae dentro de uno de los contornos. */
function openEdges(b: BridgeRecord, rings: readonly (readonly (readonly [number, number])[])[]): void {
  const reach = b.width / 2 + b.margin;
  const flat = rings.map((ring) => ring.flat());
  for (let k = 0; k + 5 < b.pts.length; k += 3) {
    const [dx, dz] = [b.pts[k + 3] - b.pts[k], b.pts[k + 4] - b.pts[k + 1]];
    const [x, z, l] = [b.pts[k] + dx / 2, b.pts[k + 1] + dz / 2, Math.hypot(dx, dz) || 1];
    for (const [side, bit] of [[-1, OPEN.left], [1, OPEN.right]]) {
      if (!flat.some((ring) => insideRing(ring, x - (dz / l) * reach * side, z + (dx / l) * reach * side))) continue;
      b.open ??= Array.from({ length: b.pts.length / 3 }, () => 0);
      b.open[k / 3] |= bit;
    }
  }
}

/** ¿Pasa el eje de un puente (x, z, y por punto) a menos de 2 m de (x, z)? */
function passes(pts: readonly number[], x: number, z: number, reach = 2): boolean {
  for (let k = 0; k + 5 < pts.length; k += 3) {
    const [ax, az, dx, dz] = [pts[k], pts[k + 1], pts[k + 3] - pts[k], pts[k + 4] - pts[k + 1]];
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ax - dx * t, z - az - dz * t) < reach) return true;
  }
  return false;
}

/**
 * Puentes 3D (pipeline → paso `bridges`): tablero con la misma calzada y marcas que las calles,
 * barreras de concreto o barandas, pilas, rampas macizas, escaleras y techos de los pasos
 * cubiertos, agrupados por zonas (pocas llamadas de dibujo). También responde a la física:
 * altura del tablero bajo un punto y los muros (barandas, pilas, costados de las rampas).
 */
export class Bridges {
  readonly group = new THREE.Group();
  readonly lamps: DeckLamps;
  private readonly records: BridgeRecord[];
  /** Los que llevan una baranda con forma propia (bridges.railings), en vez de la de todos. */
  private readonly rails = new Map<BridgeRecord, RailModel>();
  private readonly posts: THREE.InstancedMesh[] = [];
  private readonly postShapes = new Map<RailModel | Rib, THREE.BufferGeometry>();
  /** Los pasos peatonales con techo, marcos o panel como en su foto (bridges.canopies). */
  private readonly canopies = new Map<BridgeRecord, { model: CanopyModel; ramps: boolean }>();
  private readonly ribs = new Map<string, Rib>();
  /** Palmeras de los muelles: x, z, y (tablero), alto y semilla. */
  readonly palms: number[][];
  private readonly segments: Segment[] = [];
  private readonly piers: Pier[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly pierCells = new Map<number, number[]>();
  private readonly cellCols: number;
  private readonly x0: number;
  private readonly z0: number;
  private readonly meshes: THREE.Mesh[] = [];
  /** El color de los muros de rampa que en la foto van pintados. */
  private readonly walls = new Map<BridgeRecord, string>();
  /**
   * Resultado de `onSegment` (sin crear objetos en cada consulta de la física): altura del
   * tablero, distancia al eje, de qué lado cae (+1 derecha, -1 izquierda) y si cae dentro del
   * largo del tramo (y no en su holgura).
   */
  private readonly probe = { y: 0, lateral: 0, side: 1, within: true };
  /** Otros pisos y barandas que responden junto con los puentes (world/grounds/structures/). */
  others: Pick<Bridges, 'deckAt' | 'wallTop'> | null = null;

  private constructor(
    data: BridgesFile,
    manifest: WorldManifest,
    private readonly cfg: BridgeConfig,
    roads: GameConfig['roads'],
    private readonly heightmap: Heightmap,
    posts: readonly (readonly number[])[],
  ) {
    this.group.name = 'bridges';
    this.records = data.bridges;
    this.palms = data.palms ?? [];
    // Una baranda por modelo y color: sus postes se dibujan juntos.
    const kinds = new Map<string, RailModel>();
    for (const { model, at, edges, shut, wall, metal } of cfg.railings.own) {
      const plain = cfg.railings.models[model as keyof typeof cfg.railings.models];
      const rail = metal ? (kinds.get(model + metal) ?? painted(plain, metal)) : plain;
      kinds.set(model + metal, rail);
      for (const b of this.records) {
        if (!at.some(([x, z]) => passes(b.pts, x, z))) continue;
        this.rails.set(b, rail);
        if (edges) b.edges = edges;
        if (wall) this.walls.set(b, wall);
        // De punta a punta, también donde las dos calzadas se tocan; la entrada a pie se queda.
        if (shut) b.open = b.open?.map((v) => (v & OPEN.gate ? v : v & ~(OPEN.left | OPEN.right)));
      }
    }
    for (const { model, at, ramps } of cfg.canopies.own) {
      for (const b of this.records) if (at.some(([x, z]) => passes(b.pts, x, z))) this.canopies.set(b, { model: cfg.canopies.models[model as keyof typeof cfg.canopies.models], ramps: ramps === true });
    }
    const { size, nx, xmin, zmin } = manifest.chunks;
    this.x0 = xmin;
    this.z0 = zmin;
    this.cellCols = Math.ceil((nx * size) / cfg.index.cell);

    const led = manifest.lamps?.flags.led ?? 0;
    const groundFlag = manifest.bridges?.groundFlag ?? 0;
    const masts = this.masts(led);
    const street = data.lamps.length;
    const hung = street + masts.length;
    const l = [...data.lamps, ...masts, ...this.reflectors(led | groundFlag)];
    const bent = this.records.filter((b) => cfg.bentLamps.some(([x, z]) => passes(b.pts, x, z)));
    const own = l.map((r) => posts.find((p) => Math.hypot(r[0] - p[0], r[1] - p[1]) < 1));
    this.lamps = {
      count: l.length,
      x: Float32Array.from(l, (r, k) => own[k]?.[2] ?? r[0]),
      z: Float32Array.from(l, (r, k) => own[k]?.[3] ?? r[1]),
      y: Float32Array.from(l, (r) => r[2]),
      h: Float32Array.from(l, (r) => r[3]),
      arm: Float32Array.from(l, (r) => r[4]),
      flags: Uint8Array.from(l, (r) => r[5]),
      ground: Uint8Array.from(l, (r) => (r[5] & groundFlag ? 1 : 0)),
      pole: Uint8Array.from(l, (r, k) => (own[k] ? POLE.none : k >= hung ? POLE.hung : k >= street ? POLE.mast : bent.some((b) => passes(b.pts, r[0], r[1], b.width / 2 + b.margin + 1)) ? POLE.bent : r[5] & groundFlag ? POLE.concrete : POLE.steel)),
    };

    const channels = roads.drawOrder;
    const groups = new Map<number, Group>();
    const groupCols = Math.ceil((nx * size) / cfg.groupSize);
    this.records.forEach((b, id) => {
      const rows = resample(b, cfg.sampleStep);
      const mid = Math.floor(rows.n / 2);
      const key =
        Math.floor((rows.z[mid] - zmin) / cfg.groupSize) * groupCols + Math.floor((rows.x[mid] - xmin) / cfg.groupSize);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { solid: new MeshData(), rail: new MeshData(), posts: new Map() }));
      const channel = channels.indexOf(b.surface);
      this.build(b, rows, g, Math.max(channel, 0));
      this.index(b, id);
    });

    const solidMaterial = new BridgeMaterial(roads, cfg);
    const railMaterial = createRailMaterial(cfg);
    for (const [key, g] of groups) {
      groups.delete(key);
      const parts: [MeshData, THREE.Material, 'solid' | 'rail', boolean][] = [
        [g.solid, solidMaterial, 'solid', true],
        [g.rail, railMaterial, 'rail', false],
      ];
      for (const [data, material, kind, casts] of parts) {
        if (data.count === 0) continue;
        const mesh = new THREE.Mesh(data.geometry(kind), material);
        mesh.castShadow = casts;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        this.meshes.push(mesh);
      }
      for (const [model, at] of g.posts) if (at.length) this.addPosts(model, at, solidMaterial);
    }
  }

  /** Los postes o los marcos de una zona (x, y, z y hacia dónde es afuera): una sola pieza repetida. */
  private addPosts(model: RailModel | Rib, at: readonly number[], material: THREE.Material): void {
    let shape = this.postShapes.get(model);
    if (!shape) this.postShapes.set(model, (shape = 'half' in model ? ribGeometry(model) : postGeometry(model)));
    const mesh = new InstancedMesh(shape, material, at.length / 5);
    for (let k = 0; k < mesh.count; k++) {
      const [x, y, z, ox, oz] = at.slice(k * 5, k * 5 + 5);
      mesh.setMatrixAt(k, _post.set(ox, 0, -oz, x, 0, 1, 0, y, oz, 0, ox, z, 0, 0, 0, 1));
    }
    mesh.geometry.setAttribute('aLamp', new THREE.InstancedBufferAttribute(halfFloats(mesh.count * 4), 4));
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    this.posts.push(mesh);
  }

  static async load(
    baseUrl: string,
    manifest: WorldManifest,
    cfg: BridgeConfig,
    roads: GameConfig['roads'],
    heightmap: Heightmap,
    /** Un punto (x, z) del eje de cada pasarela que dibuja otro (world/footbridge.ts). */
    modeled: readonly (readonly [number, number])[] = [],
    /** El pie (x, z) de cada poste de luz que dibuja otro, y si lo pone en otro lado, dónde. */
    posts: readonly (readonly number[])[] = [],
    /** Contornos donde los puentes peatonales, y los de `place`, no llevan su borde: ahí sigue el piso de un lugar, que pone el suyo. */
    opens: readonly (readonly (readonly [number, number])[])[] = [],
  ): Promise<Bridges | null> {
    const info = manifest.bridges;
    if (!info) return null;
    try {
      const res = await download(new URL(info.url, baseUrl));
      const file = withoutGrounds((await res.json()) as BridgesFile, heightmap.grounds);
      file.bridges = file.bridges.filter((b) => b.kind !== 'foot' || !modeled.some(([x, z]) => passes(b.pts, x, z)));
      const beside = cfg.railings.own.filter((o) => o.place).flatMap((o) => o.at);
      for (const b of file.bridges) if (b.kind === 'foot' || beside.some(([x, z]) => passes(b.pts, x, z))) openEdges(b, opens);
      return new Bridges(file, manifest, cfg, roads, heightmap, posts);
    } catch (err) {
      console.warn('[bridges] sin puentes:', err);
      return null;
    }
  }

  /**
   * El costado de tablero (de calzada o de paso peatonal) más cercano a (x, z) que ve de frente quien va hacia `heading` (grados desde el norte):
   * un punto a `gap` m por fuera del borde, el alto del tablero ahí y hacia dónde mira quien lo lee de frente.
   * Null si no hay ninguno a `reach` m.
   */
  sideAt(x: number, z: number, heading: number, gap: number, reach: number): { x: number; z: number; y: number; heading: number } | null {
    const turn = THREE.MathUtils.degToRad(heading);
    const [fx, fz] = [Math.sin(turn), -Math.cos(turn)];
    let best = reach;
    let found: { x: number; z: number; y: number; heading: number } | null = null;
    for (const b of this.records) {
      if (b.kind !== 'road' && b.kind !== 'foot') continue;
      const out = b.width / 2 + b.margin + gap;
      for (let k = 0; k + 5 < b.pts.length; k += 3) {
        const [ax, az, ay, bx, bz, by] = b.pts.slice(k, k + 6);
        const [dx, dz] = [bx - ax, bz - az];
        const long = Math.hypot(dx, dz) || 1;
        // Hacia afuera, del lado de quien viene. Un tablero que va con él no le muestra ningún costado.
        const facing = (dz * fx - dx * fz) / long;
        if (Math.abs(facing) < 0.4) continue;
        const side = facing > 0 ? -1 : 1;
        const [nx, nz] = [(side * dz) / long, (-side * dx) / long];
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (long * long)));
        const [px, pz] = [ax + dx * t + nx * out, az + dz * t + nz * out];
        const far = Math.hypot(px - x, pz - z);
        if (far < best) {
          best = far;
          found = { x: px, z: pz, y: ay + (by - ay) * t, heading: THREE.MathUtils.radToDeg(Math.atan2(-nx, nz)) };
        }
      }
    }
    return found;
  }

  /** Dónde están las pilas y su radio. */
  get columns(): readonly { x: number; z: number; r: number }[] {
    return this.piers;
  }

  /** Tramos casi a ras del suelo (x0, z0, x1, z1, medio ancho): ahí la vereda de la calle no sube, que los taparía. */
  footings(limit: number): number[][] {
    const out: number[][] = [];
    for (const { pts, width, margin } of this.records) {
      for (let k = 0; k + 5 < pts.length; k += 3) {
        const [x0, z0, y0, x1, z1, y1] = pts.slice(k, k + 6);
        if (Math.min(y0 - this.heightmap.sample(x0, z0), y1 - this.heightmap.sample(x1, z1)) < limit) out.push([x0, z0, x1, z1, width / 2 + margin]);
      }
    }
    return out;
  }

  /** Estilo de borde de un tipo de puente (barrera de concreto o baranda). */
  private styleOf(kind: string): Style {
    const style = (this.cfg.style as Record<string, string | undefined>)[kind];
    const known = STYLES.find((s) => s === style);
    if (!known) throw new Error(`bridges.style.${kind} en config/game.json debe ser ${STYLES.join(', ')}`);
    return known;
  }

  /**
   * Borde del lado `side` (-1 izquierda, +1 derecha) de un tramo con las banderas `open`: el del
   * puente o el de su tipo, y nada donde entra otra calzada. Lo usan el dibujo y el choque.
   */
  private edgeOf(b: BridgeRecord, side: number, open: number): Style {
    if (open & (side < 0 ? OPEN.left : OPEN.right)) return 'none';
    if (!b.edges) return this.styleOf(b.kind);
    const style = b.edges[side < 0 ? 0 : 1];
    const known = STYLES.find((s) => s === style);
    if (!known) throw new Error(`Borde desconocido en bridges.json (${b.name || b.kind}): ${style}`);
    return known;
  }

  /** La baranda con forma propia de este puente, si va en un borde de tipo `style` y de ese lado. */
  private railOf(b: BridgeRecord, style: Style, side: number): RailModel | undefined {
    const rail = this.rails.get(b);
    return rail && railOn(rail, style, side) ? rail : undefined;
  }

  private wallOf(b: BridgeRecord): THREE.Color {
    return new THREE.Color(this.walls.get(b) ?? this.cfg.colors.rampWall);
  }

  private perKind(values: Record<string, number>, kind: string, what: string): number {
    const v = values[kind];
    if (v === undefined) throw new Error(`Falta bridges.${what}.${kind} en config/game.json`);
    return v;
  }

  /** Arma la geometría de un puente en las mallas de su zona. */
  private build(b: BridgeRecord, rows: Rows, g: Group, channel: number): void {
    const cfg = this.cfg;
    const colors = cfg.colors;
    const concrete = new THREE.Color(colors.concrete);
    const under = concrete.clone().multiplyScalar(cfg.underShade);
    const wallColor = this.wallOf(b);
    const W = b.width / 2 + b.margin;
    const laneCode = b.lanes * (b.oneway ? -1 : 1);
    // Franja entre la calzada y el borde, solo en los puentes con carriles; en los peatonales todo el ancho es paso.
    const halfC = b.lanes > 0 ? b.width / 2 : W;
    const walk = b.lanes > 0 && this.rails.get(b)?.verge !== false ? 1 : 0;

    // Tramos seguidos de la misma parte.
    const runs: [number, number, number][] = [];
    let start = 0;
    for (let i = 1; i < rows.n; i++) {
      if (i === rows.n - 1 || rows.part[i] !== rows.part[start]) {
        runs.push([start, i, rows.part[start]]);
        start = i;
      }
    }

    for (const [a, z, part] of runs) {
      if (part === PART.stairs) {
        this.buildStairs(rows, a, z, W, g);
        continue;
      }
      // Tablero: filas de vértices a lo ancho. El cuarto de más avisa que va en el aire: lleva juntas de dilatación.
      const deckCode = [halfC, laneCode, channel, walk + (part === PART.span ? 0.25 : 0)];
      const cells = Math.max(1, Math.ceil((2 * W) / cfg.topCellWidth));
      let prevTop: number[] | null = null;
      for (let i = a; i <= z; i++) {
        const { x, y, zz, sx, sz, m } = this.frame(rows, i);
        const s = rows.slope[i];
        const nl = Math.hypot(rows.tx[i] * s, 1, rows.tz[i] * s);
        const row: number[] = [];
        for (let k = 0; k <= cells; k++) {
          const o = -W + (2 * W * k) / cells;
          const n = [(-rows.tx[i] * s) / nl, 1 / nl, (-rows.tz[i] * s) / nl];
          row.push(g.solid.vertex(x + sx * o * m, y, zz + sz * o * m, n[0], n[1], n[2], WHITE, o, rows.s[i], deckCode));
        }
        if (prevTop && !(rows.open[i - 1] & OPEN.covered)) g.solid.strip(prevTop, row);
        prevTop = row;
      }

      // Bordes: barrera o bordillo con baranda (o nada), y la cara exterior hasta abajo del
      // tablero (tramos en el aire) o hasta el suelo (rampas macizas, muelles).
      for (const side of [-1, 1]) {
        for (let from = a; from < z; ) {
          // Tramos seguidos con el mismo borde.
          let to = from + 1;
          const covered = (rows.open[from] & OPEN.covered) > 0;
          const style = this.edgeOf(b, side, rows.open[from]);
          while (to < z && this.edgeOf(b, side, rows.open[to]) === style && (rows.open[to] & OPEN.covered) > 0 === covered) to++;
          if (!covered) this.buildEdge(b, rows, from, to, side, style, part, W, g);
          from = to;
        }
      }

      if (part === PART.span) {
        // Panza del tablero (más oscura: la luz del cielo casi no llega).
        let prev: number[] | null = null;
        for (let i = a; i <= z; i++) {
          const { x, y, zz, sx, sz, m } = this.frame(rows, i);
          const yb = y - b.deck;
          const belly = b.kind === 'road' ? [sx, sz, -6, W] : NOT_DECK;
          const row = [
            g.solid.vertex(x - sx * W * m, yb, zz - sz * W * m, 0, -1, 0, under, rows.s[i], -W, belly),
            g.solid.vertex(x + sx * W * m, yb, zz + sz * W * m, 0, -1, 0, under, rows.s[i], W, belly),
          ];
          if (prev && !(rows.open[i - 1] & OPEN.covered)) g.solid.quad(prev[0], prev[1], row[1], row[0]);
          prev = row;
        }
        this.buildPiers(b, rows, a, z, W, g);
      }

      // Cierres: el tablero en los extremos del puente (o donde sigue una escalera) y, donde una
      // rampa maciza llega a un vano, la cara del estribo que mira al vano, hasta el suelo.
      const ends: [number, number, number][] = [
        [a, -1, a > 0 ? rows.part[a - 1] : -1],
        [z, 1, z < rows.n - 1 ? rows.part[z] : -1],
      ];
      for (const [i, dir, neighbor] of ends) {
        if (rows.open[dir < 0 ? i : i - 1] & OPEN.covered) continue;
        const { x, y, zz, sx, sz, m } = this.frame(rows, i);
        let bottom: number;
        if (part === PART.span && (neighbor === -1 || neighbor === PART.stairs)) bottom = y - b.deck;
        else if (part === PART.ramp && neighbor === PART.span) {
          bottom = Math.min(this.heightmap.sample(x, zz), y - b.deck) - cfg.rampWall.footing;
        } else continue;
        const nx = rows.tx[i] * dir;
        const nz = rows.tz[i] * dir;
        const c = part === PART.ramp ? wallColor : concrete;
        const v = [
          g.solid.vertex(x - sx * W * m, y, zz - sz * W * m, nx, 0, nz, c),
          g.solid.vertex(x + sx * W * m, y, zz + sz * W * m, nx, 0, nz, c),
          g.solid.vertex(x + sx * W * m, bottom, zz + sz * W * m, nx, 0, nz, c),
          g.solid.vertex(x - sx * W * m, bottom, zz - sz * W * m, nx, 0, nz, c),
        ];
        g.solid.quad(v[0], v[1], v[2], v[3]);
      }

      const canopy = this.canopies.get(b);
      if (canopy) this.buildTop(canopy.model, rows, this.levelSpans(rows, a, z, canopy.ramps), W, g);
      else if (b.covered) this.buildRoof(rows, a, z, W, g);
    }
  }

  /**
   * Borde del lado `side` entre las filas a..z: la cara exterior y, si lo lleva, la barrera o el
   * bordillo con baranda. Donde se corta (entra otra calzada) la punta va tapada.
   */
  private buildEdge(b: BridgeRecord, rows: Rows, a: number, z: number, side: number, style: Style, part: number, W: number, g: Group): void {
    const cfg = this.cfg;
    const concrete = new THREE.Color(cfg.colors.concrete);
    const own = this.railOf(b, style, side);
    const barrierColor = new THREE.Color(own?.base.color ?? cfg.colors.barrier);
    const faceColor = part === PART.ramp ? this.wallOf(b) : style === 'barrier' ? barrierColor : concrete.clone();
    // Junto a otro tablero, a los pocos centímetros de cara que asoman por debajo no les llega más luz que a la panza: claros, eran una raya.
    if (part === PART.span && rows.open[a] & (side < 0 ? OPEN.left : OPEN.right)) faceColor.multiplyScalar(cfg.underShade);
    const base = own?.base ?? (style === 'barrier' ? { height: cfg.barrier.height, width: cfg.barrier.top } : cfg.curb);
    const edge = style === 'none' ? 0 : base.height;
    // Ancho del borde arriba y al pie.
    const inTop = base.width;
    const inBase = style === 'barrier' ? cfg.barrier.base : base.width;
    const line: RailPoint[] = [];
    const tips = style === 'barrier' && edge >= cfg.barrier.height ? this.paintedTips(rows, a, z) : [];
    const deck = tips.length ? PAINTED : EDGE;
    // La cara de un vano lleva sus vigas; la de un muro, y la punta que se pinta, no.
    const span = part === PART.span && b.kind === 'road' ? FASCIA[side < 0 ? 'left' : 'right'] : deck;
    const toTip = (i: number): number => Math.min(...tips.map((s) => Math.abs(rows.s[i] - s)));
    const faceOf = (i: number): readonly number[] => (Math.min(toTip(i - 1), toTip(i)) < cfg.paint.length ? deck : span);
    const cut = (open: number): boolean => (open & OPEN.covered) > 0 || this.edgeOf(b, side, open) !== style;
    const outer = (i: number, of: readonly number[]): [number, number] => {
      const { x, y, zz, sx, sz, m } = this.frame(rows, i);
      const [ox, oz] = [x + sx * W * side * m, zz + sz * W * side * m];
      const bottom = part === PART.ramp ? this.heightmap.sample(ox, oz) - cfg.rampWall.footing : y - b.deck;
      const s = tips.length && of === deck ? toTip(i) : rows.s[i];
      return [
        g.solid.vertex(ox, y + edge, oz, sx * side, 0, sz * side, faceColor, s, edge, of),
        g.solid.vertex(ox, bottom, oz, sx * side, 0, sz * side, faceColor, s, bottom - y, of),
      ];
    };
    let prev: number[] | null = null;
    let face: { ids: [number, number]; of: readonly number[] } | null = null;
    let prevRail: number[] | null = null;
    for (let i = a; i <= z; i++) {
      const { x, y, zz, sx, sz, m } = this.frame(rows, i);
      const at = (o: number): [number, number] => [x + sx * o * side * m, zz + sz * o * side * m];
      const nx = sx * side;
      const nz = sz * side;
      const row: number[] = [];
      const [ox, oz] = at(W);
      const far = tips.length ? toTip(i) : rows.s[i];
      // Cara exterior (de arriba hacia abajo).
      if (i > a) {
        const of = faceOf(i);
        const from = face?.of === of ? face.ids : outer(i - 1, of);
        face = { ids: outer(i, of), of };
        g.solid.quad(from[0], from[1], face.ids[1], face.ids[0]);
      }
      if (style !== 'none') {
        // Cara superior e interior del borde.
        const [tx1, tz1] = at(W - inTop);
        const [bx1, bz1] = at(W - inBase);
        row.push(g.solid.vertex(ox, y + edge, oz, 0, 1, 0, barrierColor, far, edge, deck));
        row.push(g.solid.vertex(tx1, y + edge, tz1, 0, 1, 0, barrierColor, far, edge, deck));
        // Normal de la cara interior: hacia la calzada y algo hacia arriba si está inclinada.
        const dh = inBase - inTop;
        const nl = Math.hypot(edge, dh);
        const inx = (-nx * edge) / nl;
        const inz = (-nz * edge) / nl;
        const iny = dh / nl;
        row.push(g.solid.vertex(tx1, y + edge, tz1, inx, iny, inz, barrierColor, far, edge, deck));
        row.push(g.solid.vertex(bx1, y, bz1, inx, iny, inz, barrierColor, far, 0, deck));
        // Punta: donde el borde se corta a mitad del tablero, y donde la rampa llega a la calle.
        const dir = i === a ? -1 : 1;
        const beyond = dir < 0 ? a - 1 : z;
        const last = beyond < 0 || beyond >= rows.n - 1;
        if ((i === a || i === z) && (last ? tips.length > 0 : cut(rows.open[beyond]))) {
          const tip = [
            [ox, y + edge, oz, 0],
            [tx1, y + edge, tz1, inTop],
            [bx1, y, bz1, inBase],
            [ox, y, oz, 0],
          ].map(([vx, vy, vz, u]) => g.solid.vertex(vx, vy, vz, rows.tx[i] * dir, 0, rows.tz[i] * dir, barrierColor, far + u, vy - y, deck));
          g.solid.quad(tip[0], tip[1], tip[2], tip[3]);
        }
      }
      if (prev && style !== 'none') {
        g.solid.quad(prev[0], prev[1], row[1], row[0]);
        g.solid.quad(prev[2], prev[3], row[3], row[2]);
      }
      prev = row;

      if (own) {
        const [rx, rz] = at(W - own.base.width / 2);
        line.push({ x: rx, y: y + edge, z: rz, s: rows.s[i], nx, nz });
      } else if (style === 'railing') {
        const [rx, rz] = at(W - cfg.curb.width / 2);
        const r0 = g.rail.vertex(rx, y + edge, rz, -nx, 0, -nz, concrete, rows.s[i], 0);
        const r1 = g.rail.vertex(rx, y + edge + cfg.railing.height, rz, -nx, 0, -nz, concrete, rows.s[i], cfg.railing.height);
        if (prevRail) g.rail.quad(prevRail[0], prevRail[1], r1, r0);
        prevRail = [r0, r1];
      }
    }
    if (!own) return;
    let posts = g.posts.get(own);
    if (!posts) g.posts.set(own, (posts = []));
    buildRail(g.solid, posts, line, own);
  }

  /** Las puntas del muro entre las filas a..z que se pintan a franjas (m por su eje): las que llegan a la calle, si desde ahí el puente sube de verdad. */
  private paintedTips(rows: Rows, a: number, z: number): number[] {
    const { low, rise } = this.cfg.paint;
    const top = rows.y.slice(a, z + 1).reduce((u, v) => Math.max(u, v));
    return [a, z].filter((i) => top - rows.y[i] > rise && rows.y[i] - this.heightmap.sample(rows.x[i], rows.z[i]) < low).map((i) => rows.s[i]);
  }

  /** Posición, lado (unitario, horizontal) e inglete de la fila i. */
  private frame(rows: Rows, i: number): { x: number; y: number; zz: number; sx: number; sz: number; m: number } {
    return { x: rows.x[i], y: rows.y[i], zz: rows.z[i], sx: -rows.tz[i], sz: rows.tx[i], m: rows.miter[i] };
  }

  /** Fila interpolada a la distancia `at` del eje (dentro del tramo a..z). */
  private rowAt(rows: Rows, a: number, z: number, at: number): { x: number; y: number; zz: number; sx: number; sz: number; tx: number; tz: number } {
    let i = a;
    while (i < z - 1 && rows.s[i + 1] < at) i++;
    const span = rows.s[i + 1] - rows.s[i];
    const t = span > 1e-9 ? THREE.MathUtils.clamp((at - rows.s[i]) / span, 0, 1) : 0;
    const x = rows.x[i] + (rows.x[i + 1] - rows.x[i]) * t;
    const y = rows.y[i] + (rows.y[i + 1] - rows.y[i]) * t;
    const zz = rows.z[i] + (rows.z[i + 1] - rows.z[i]) * t;
    const tx = rows.x[i + 1] - rows.x[i];
    const tz = rows.z[i + 1] - rows.z[i];
    const len = Math.hypot(tx, tz) || 1;
    return { x, y, zz, sx: -tz / len, sz: tx / len, tx: tx / len, tz: tz / len };
  }

  /**
   * Pilas bajo un vano: columnas con viga cabezal (vehiculares) o un poste (peatonales), más
   * gruesas cuanto más alto el tablero. Frente a las pilas de un puente paralelo ya armado (la
   * otra calzada) van a la misma altura del cauce, como en un puente real; en el resto, a
   * `spacing` m. Los pasos colgados de otro tablero (ciclovías, veredas) no llevan. Ninguna
   * columna cae en una calzada de abajo (`pierSpots`).
   */
  private buildPiers(b: BridgeRecord, rows: Rows, a: number, z: number, W: number, g: Group): void {
    if (b.attached) return;
    const p = this.cfg.piers;
    const own = p.own.find(({ at }) => passes(b.pts, at[0], at[1]));
    const spacing = own?.spacing ?? this.perKind(p.spacing, b.kind, 'piers.spacing');
    const column = own?.column ?? this.perKind(p.column, b.kind, 'piers.column');
    const sides = this.perKind(p.sides, b.kind, 'piers.sides');
    const perMeter = this.perKind(p.perMeter, b.kind, 'piers.perMeter');
    const s0 = rows.s[a];
    const s1 = rows.s[z];
    // Estaciones de las pilas vecinas de puentes paralelos, proyectadas sobre este eje.
    const reach = W + p.align.reach;
    const cosMax = Math.cos(THREE.MathUtils.degToRad(p.align.maxAngleDeg));
    const found: number[] = [];
    for (const id of this.piersNear(rows, a, z, reach)) {
      const q = this.piers[id];
      let best = -1;
      let bestD = Infinity;
      for (let i = a; i <= z; i++) {
        const d = Math.hypot(q.x - rows.x[i], q.z - rows.z[i]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const tx = rows.tx[best];
      const tz = rows.tz[best];
      if (Math.abs(q.dx * tx + q.dz * tz) < cosMax) continue;
      const along = (q.x - rows.x[best]) * tx + (q.z - rows.z[best]) * tz;
      const lateral = Math.abs((q.x - rows.x[best]) * tz - (q.z - rows.z[best]) * tx);
      const at = rows.s[best] + along;
      if (lateral <= reach && at > s0 + spacing * p.align.endGap && at < s1 - spacing * p.align.endGap) found.push(at);
    }
    found.sort((u, v) => u - v);
    const stations: number[] = [];
    for (const at of found) if (!stations.length || at - stations[stations.length - 1] > spacing * p.align.merge) stations.push(at);
    // Los tramos sin vecinas se reparten parejos entre los apoyos (estribos y pilas alineadas).
    const anchors = [s0, ...stations, s1];
    const all = [...stations];
    for (let k = 0; k + 1 < anchors.length; k++) {
      const gap = anchors[k + 1] - anchors[k];
      const n = Math.round(gap / spacing) - 1;
      for (let j = 1; j <= n; j++) all.push(anchors[k] + (gap * j) / (n + 1));
    }
    if (!all.length) return;
    const color = new THREE.Color(own?.color ?? this.cfg.colors.pier);
    const withCap = this.styleOf(b.kind) === 'barrier';
    const columns = withCap ? Math.max(1, Math.round((2 * W) / p.columnSpacing)) : 1;
    // Las columnas de una pila, a lo ancho desde el eje.
    const even = own?.offsets ?? Array.from({ length: columns }, (_, c) => (columns === 1 ? 0 : -W + (2 * W * (c + 0.5)) / columns));
    for (const wanted of all) {
      const thick = (r: { x: number; y: number; zz: number }): number => Math.max(column, (r.y - b.deck - this.heightmap.sample(r.x, r.zz)) * perMeter) / 2;
      const { at, offsets } = this.pierSpots(b, rows, a, z, W, wanted, even, thick(this.rowAt(rows, a, z, wanted)), spacing);
      const r = this.rowAt(rows, a, z, at);
      const bottom = r.y - b.deck;
      // Sobre el agua la pila baja hasta el fondo (el relieve bajo el río).
      const ground = this.heightmap.sample(r.x, r.zz);
      if (bottom - ground < p.minHeight) continue;
      if (p.hung.some((arch) => Math.hypot(r.x - arch.at[0], r.zz - arch.at[1]) < arch.reach)) continue;
      // El vano pasa entero sobre la rampa de un túnel: ahí no hay pila.
      if (this.heightmap.grounds?.sunken(r.x, r.zz)) continue;
      const radius = thick(r);
      const base = ground - p.buried;
      const capBottom = withCap ? bottom - p.cap.height : bottom;
      for (const o of offsets) {
        const cx = r.x + r.sx * o;
        const cz = r.zz + r.sz * o;
        // La columna de un paso peatonal junto a los carros va pintada a franjas hasta donde la golpearían.
        const feet = b.kind === 'foot' && this.laneGap(b, cx, cz) < p.feet.reach ? ground + p.feet.height : base;
        const stand = (y0: number, y1: number, level: number, painted: boolean): void =>
          sides === 4
            ? this.box(g.solid, cx, cz, r.tx, r.tz, radius, radius, y0, y1, color, level, painted)
            : this.prism(g.solid, cx, cz, radius, y0, y1, sides, color, level, painted ? PAINTED : PILLAR);
        stand(feet, capBottom, bottom - this.cfg.barrier.height, false);
        if (feet > base) stand(base, feet, feet - this.cfg.paint.length, true);
        this.addPier({ x: cx, z: cz, r: radius, top: bottom, base, dx: r.tx, dz: r.tz });
      }
      if (withCap && offsets.length) {
        // La viga llega hasta la columna que quedó afuera del tablero.
        const inner = Math.max(W - p.cap.overhang, radius);
        const from = own?.cap[0] ?? Math.min(-inner, ...offsets.map((o) => o - radius));
        const to = own?.cap[1] ?? Math.max(inner, ...offsets.map((o) => o + radius));
        const mid = (from + to) / 2;
        const halfAlong = radius + p.cap.overhang;
        this.box(g.solid, r.x + r.sx * mid, r.zz + r.sz * mid, r.tx, r.tz, halfAlong, (to - from) / 2, capBottom, bottom, color, bottom - this.cfg.barrier.height);
      }
    }
  }

  /** A cuántos metros queda un punto del borde de la calzada más cercana que pasa por debajo (negativo: adentro). */
  private laneGap(b: BridgeRecord, x: number, z: number): number {
    let gap = Infinity;
    for (const [half, x0, z0, x1, z1] of b.under ?? []) {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const t = Math.min(Math.max(((x - x0) * dx + (z - z0) * dz) / Math.max(dx * dx + dz * dz, 1e-6), 0), 1);
      gap = Math.min(gap, Math.hypot(x - x0 - dx * t, z - z0 - dz * t) - half);
    }
    return gap;
  }

  /**
   * Dónde van las columnas de una pila para que ninguna quede en una calzada de abajo: la pila se
   * corre a lo largo del tablero hasta el sitio libre más cercano; si no hay, las columnas se corren a
   * lo ancho (hasta afuera del tablero, como un pórtico) y la que no cabe en ningún lado no se pone.
   */
  private pierSpots(
    b: BridgeRecord,
    rows: Rows,
    a: number,
    z: number,
    W: number,
    wanted: number,
    even: readonly number[],
    radius: number,
    spacing: number,
  ): { at: number; offsets: readonly number[] } {
    const { gap, step, along, outside } = this.cfg.piers.clear;
    const under = b.under;
    if (!under?.length) return { at: wanted, offsets: even };
    const taken = (at: number, o: number): boolean => {
      const r = this.rowAt(rows, a, z, at);
      return this.laneGap(b, r.x + r.sx * o, r.zz + r.sz * o) < radius + gap;
    };
    const reach = spacing * along;
    let best: { at: number; offsets: readonly number[] } = { at: wanted, offsets: [] };
    for (let d = 0; d <= reach; d += step) {
      for (const at of d ? [wanted - d, wanted + d] : [wanted]) {
        if (at < rows.s[a] || at > rows.s[z]) continue;
        const offsets = even.filter((o) => !taken(at, o));
        if (offsets.length === even.length) return { at, offsets };
        if (offsets.length > best.offsets.length) best = { at, offsets };
      }
    }
    if (this.styleOf(b.kind) !== 'barrier') return best;
    // Pórtico: cada columna, en el sitio libre más cercano a lo ancho.
    const offsets: number[] = [];
    for (const o of even) {
      for (let d = 0; d <= W + outside; d += step / 2) {
        const at = [o - d, o + d].find(
          (v) => Math.abs(v) <= W + outside && !offsets.some((u) => Math.abs(u - v) < radius * 4) && !taken(wanted, v),
        );
        if (at === undefined) continue;
        offsets.push(at);
        break;
      }
    }
    return offsets.length > best.offsets.length ? { at: wanted, offsets } : best;
  }

  /** Pilas ya armadas cerca de las filas a..z (a menos de `reach` m de su recuadro). */
  private piersNear(rows: Rows, a: number, z: number, reach: number): Set<number> {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = a; i <= z; i++) {
      x0 = Math.min(x0, rows.x[i]);
      x1 = Math.max(x1, rows.x[i]);
      z0 = Math.min(z0, rows.z[i]);
      z1 = Math.max(z1, rows.z[i]);
    }
    const c = this.cfg.index.cell;
    const out = new Set<number>();
    const i0 = Math.floor((x0 - reach - this.x0) / c);
    const i1 = Math.floor((x1 + reach - this.x0) / c);
    const j0 = Math.floor((z0 - reach - this.z0) / c);
    const j1 = Math.floor((z1 + reach - this.z0) / c);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const list = this.pierCells.get(j * this.cellCols + i);
        if (list) for (const id of list) out.add(id);
      }
    }
    return out;
  }

  /** Columna de `sides` caras, de y0 a y1 (los extremos quedan bajo tierra y bajo el tablero). `level`: la altura que cuenta como calzada para sus chorreados. */
  private prism(m: MeshData, x: number, z: number, r: number, y0: number, y1: number, sides: number, c: THREE.Color, level: number, deck: readonly number[] = PILLAR): void {
    // Cada columna con sus propias manchas.
    const seed = (Math.abs(x) * 7 + Math.abs(z) * 3) % 97;
    let prev: number[] | null = null;
    for (let k = 0; k <= sides; k++) {
      const a = ((k % sides) / sides) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const round = (k / sides) * Math.PI * 2 * r + seed;
      // En lo pintado (`PAINTED`) las franjas corren por la primera coordenada: ahí va el alto.
      const row = [y1, y0].map((y) => m.vertex(x + nx * r, y, z + nz * r, nx, 0, nz, c, ...(deck === PILLAR ? ([round, y - level] as const) : ([y - level, round] as const)), deck));
      if (prev) m.quad(prev[0], prev[1], row[1], row[0]);
      prev = row;
    }
  }

  /** Caja orientada con el eje (medio largo a lo largo, medio ancho a lo ancho), de y0 a y1. Con `level`, sus costados llevan los chorreados de una pila, o las franjas (`painted`). */
  private box(
    m: MeshData,
    x: number,
    z: number,
    tx: number,
    tz: number,
    halfAlong: number,
    halfAcross: number,
    y0: number,
    y1: number,
    c: THREE.Color,
    level?: number,
    painted = false,
  ): void {
    const deck = level === undefined ? NOT_DECK : painted ? PAINTED : PILLAR;
    const seed = (Math.abs(x) * 7 + Math.abs(z) * 3) % 97;
    const sx = -tz;
    const sz = tx;
    const corner = (u: number, v: number): [number, number] => [x + tx * u * halfAlong + sx * v * halfAcross, z + tz * u * halfAlong + sz * v * halfAcross];
    const faces: [number, number, number, [number, number][]][] = [
      [tx, 0, tz, [[1, -1], [1, 1]]],
      [-tx, 0, -tz, [[-1, 1], [-1, -1]]],
      [sx, 0, sz, [[1, 1], [-1, 1]]],
      [-sx, 0, -sz, [[-1, -1], [1, -1]]],
    ];
    for (const [nx, ny, nz, [[u0, v0], [u1, v1]]] of faces) {
      const [ax, az] = corner(u0, v0);
      const [bx, bz] = corner(u1, v1);
      const far = seed + Math.hypot(bx - ax, bz - az);
      const put = (px: number, y: number, pz: number, along: number): number => m.vertex(px, y, pz, nx, ny, nz, c, painted ? y - (level ?? y1) : along, painted ? along : y - (level ?? y1), deck);
      m.quad(put(ax, y1, az, seed), put(bx, y1, bz, far), put(bx, y0, bz, far), put(ax, y0, az, seed));
    }
    for (const [ny, y] of [
      [1, y1],
      [-1, y0],
    ] as const) {
      const v = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)].map(([px, pz]) => m.vertex(px, y, pz, 0, ny, 0, c));
      m.quad(v[0], v[1], v[2], v[3]);
    }
  }

  /** Escalera: peldaños, zancas, losa inclinada abajo y barandas, del tramo a..z. */
  private buildStairs(rows: Rows, a: number, z: number, W: number, g: Group): void {
    const cfg = this.cfg;
    const color = new THREE.Color(cfg.colors.concrete);
    const under = color.clone().multiplyScalar(cfg.underShade);
    const s0 = rows.s[a];
    const s1 = rows.s[z];
    const run = s1 - s0;
    if (run < 1e-3) return;
    const y0 = rows.y[a];
    const y1 = rows.y[z];
    const steps = Math.max(1, Math.round(Math.abs(y1 - y0) / cfg.stairs.rise));
    const rise = (y1 - y0) / steps;
    // Peldaños: huella a su altura y contrahuella al subir (en el sentido del eje o al revés).
    for (let k = 0; k < steps; k++) {
      const sa = s0 + (run * k) / steps;
      const sb = s0 + (run * (k + 1)) / steps;
      const ra = this.rowAt(rows, a, z, sa);
      const rb = this.rowAt(rows, a, z, sb);
      // Sube en el sentido del eje: la huella k está a y0 + rise·(k+1), su contrahuella en sa.
      const up = rise > 0;
      const tread = up ? y0 + rise * (k + 1) : y0 + rise * k;
      const t = [
        g.solid.vertex(ra.x - ra.sx * W, tread, ra.zz - ra.sz * W, 0, 1, 0, color),
        g.solid.vertex(ra.x + ra.sx * W, tread, ra.zz + ra.sz * W, 0, 1, 0, color),
        g.solid.vertex(rb.x + rb.sx * W, tread, rb.zz + rb.sz * W, 0, 1, 0, color),
        g.solid.vertex(rb.x - rb.sx * W, tread, rb.zz - rb.sz * W, 0, 1, 0, color),
      ];
      g.solid.quad(t[0], t[1], t[2], t[3]);
      const at = up ? ra : rb;
      const lo = up ? tread - rise : tread + rise;
      const nx = up ? -at.tx : at.tx;
      const nz = up ? -at.tz : at.tz;
      const r = [
        g.solid.vertex(at.x - at.sx * W, tread, at.zz - at.sz * W, nx, 0, nz, color),
        g.solid.vertex(at.x + at.sx * W, tread, at.zz + at.sz * W, nx, 0, nz, color),
        g.solid.vertex(at.x + at.sx * W, lo, at.zz + at.sz * W, nx, 0, nz, color),
        g.solid.vertex(at.x - at.sx * W, lo, at.zz - at.sz * W, nx, 0, nz, color),
      ];
      g.solid.quad(r[0], r[1], r[2], r[3]);
    }
    // Zancas a los costados (tapan el serrucho) y losa inclinada por debajo.
    const line = (i: number): number => y0 + ((rows.s[i] - s0) / run) * (y1 - y0);
    const top = Math.abs(rise);
    for (const side of [-1, 1]) {
      let prev: number[] | null = null;
      let prevRail: number[] | null = null;
      for (let i = a; i <= z; i++) {
        const { x, zz, sx, sz } = this.frame(rows, i);
        const px = x + sx * W * side;
        const pz = zz + sz * W * side;
        const yl = line(i);
        const row = [
          g.solid.vertex(px, yl + top, pz, sx * side, 0, sz * side, color),
          g.solid.vertex(px, yl - cfg.stairs.slab, pz, sx * side, 0, sz * side, color),
        ];
        if (prev) g.solid.quad(prev[0], prev[1], row[1], row[0]);
        prev = row;
        const rx = x + sx * (W - cfg.curb.width / 2) * side;
        const rz = zz + sz * (W - cfg.curb.width / 2) * side;
        const r0 = g.rail.vertex(rx, yl + top, rz, -sx * side, 0, -sz * side, color, rows.s[i], 0);
        const r1 = g.rail.vertex(rx, yl + top + cfg.railing.height, rz, -sx * side, 0, -sz * side, color, rows.s[i], cfg.railing.height);
        if (prevRail) g.rail.quad(prevRail[0], prevRail[1], r1, r0);
        prevRail = [r0, r1];
      }
    }
    let prev: number[] | null = null;
    for (let i = a; i <= z; i++) {
      const { x, zz, sx, sz } = this.frame(rows, i);
      const yl = line(i) - cfg.stairs.slab;
      const row = [
        g.solid.vertex(x - sx * W, yl, zz - sz * W, 0, -1, 0, under),
        g.solid.vertex(x + sx * W, yl, zz + sz * W, 0, -1, 0, under),
      ];
      if (prev) g.solid.quad(prev[0], prev[1], row[1], row[0]);
      prev = row;
    }
  }

  /** Los tramos a nivel y ya en lo alto entre las filas a..z: el cruce de un paso peatonal; con `ramps`, también lo que sube y baja. */
  private levelSpans(rows: Rows, a: number, z: number, ramps = false): [number, number][] {
    const { level, from, gap, shortest } = this.cfg.canopies;
    const spans: [number, number][] = [];
    for (let i = a; i < z; i++) {
      const up = Math.abs(rows.y[i + 1] - rows.y[i]);
      if (rows.part[i] !== PART.span || (!ramps && up > level * (rows.s[i + 1] - rows.s[i])) || rows.y[i] - this.heightmap.sample(rows.x[i], rows.z[i]) < from) continue;
      const last = spans[spans.length - 1];
      if (last && rows.s[i] - rows.s[last[1]] < gap) last[1] = i + 1;
      else spans.push([i, i + 1]);
    }
    return spans.filter(([i, j]) => rows.s[j] - rows.s[i] >= shortest);
  }

  /** Los mástiles de luz de los pasos peatonales que en la foto los llevan: x, z, y, alto, hacia dónde da la luz (rad) y banderas. */
  private masts(led: number): number[][] {
    const out: number[][] = [];
    for (const [b, { model: { lamps, rib } }] of this.canopies) {
      if (!lamps) continue;
      const rows = resample(b, this.cfg.sampleStep);
      const edge = b.width / 2 + b.margin + rib.out;
      for (const [i, j] of this.levelSpans(rows, 0, rows.n - 1)) {
        const count = Math.max(1, Math.round((rows.s[j] - rows.s[i]) / lamps.every));
        for (let k = 0; k < count; k++) {
          const r = this.rowAt(rows, i, j, rows.s[i] + ((rows.s[j] - rows.s[i]) * (k + 0.5)) / count);
          out.push([r.x + r.sx * edge, r.zz + r.sz * edge, r.y, lamps.height, Math.atan2(-r.sz, -r.sx), led]);
        }
      }
    }
    return out;
  }

  /** Los reflectores colgados bajo los pasos a desnivel, sobre las calles que cruzan: x, z, y del suelo, alto, hacia dónde miran (rad) y banderas. */
  private reflectors(flags: number): number[][] {
    const cfg = this.cfg.reflectors;
    const out: number[][] = [];
    /** Dónde ya hay: un puente al lado de otro se alumbra con los del primero. */
    const taken: [number, number][] = [];
    for (const b of this.records) {
      if (b.kind !== 'road' || b.attached || !b.under?.length) continue;
      const rows = resample(b, this.cfg.sampleStep);
      const lit = Array.from(rows.part, (part, i) => {
        if (part !== PART.span) return false;
        const free = rows.y[i] - b.deck - this.heightmap.sample(rows.x[i], rows.z[i]);
        return free >= cfg.clear[0] && free <= cfg.clear[1] && this.laneGap(b, rows.x[i], rows.z[i]) <= cfg.gap;
      });
      const across = b.width >= cfg.pair ? [-1, 1] : [1];
      for (let i = 0; i < rows.n - 1; i++) {
        if (!lit[i]) continue;
        const from = i;
        while (i < rows.n - 2 && lit[i + 1]) i++;
        const length = rows.s[i + 1] - rows.s[from];
        const count = Math.max(1, Math.round(length / cfg.every));
        for (let k = 0; k < count; k++) {
          const r = this.rowAt(rows, from, i + 1, rows.s[from] + (length * (k + 0.5)) / count);
          if (taken.some(([x, z]) => Math.hypot(x - r.x, z - r.zz) < cfg.apart)) continue;
          taken.push([r.x, r.zz]);
          for (const side of across) {
            const edge = side * (b.width / 2) * cfg.out;
            const [x, z] = [r.x + r.sx * edge, r.zz + r.sz * edge];
            const ground = this.heightmap.sample(x, z);
            // Miran hacia el eje.
            out.push([x, z, ground, r.y - b.deck - ground, Math.atan2(-r.sz * side, -r.sx * side), flags]);
          }
        }
      }
    }
    return out;
  }

  /** Lo que lleva encima un paso peatonal como en su foto, en los tramos `spans` (de fila a fila). */
  private buildTop(model: CanopyModel, rows: Rows, spans: readonly (readonly [number, number])[], W: number, g: Group): void {
    const half = W + model.rib.out;
    const key = `${JSON.stringify(model.rib)} ${half.toFixed(2)}`;
    const rib = this.ribs.get(key) ?? { model, half };
    this.ribs.set(key, rib);
    const ribs = g.posts.get(rib) ?? [];
    g.posts.set(rib, ribs);
    for (const [i, j] of spans) {
      const line = Array.from({ length: j - i + 1 }, (_, k): RailPoint => {
        const { x, y, zz, sx, sz, m } = this.frame(rows, i + k);
        return { x, y, z: zz, s: rows.s[i + k], nx: sx * m, nz: sz * m };
      });
      buildCanopy(g.solid, ribs, line, { model, half });
    }
  }

  /** Techo de un paso peatonal cubierto: losa delgada sobre postes a los costados. */
  private buildRoof(rows: Rows, a: number, z: number, W: number, g: Group): void {
    const r = this.cfg.roof;
    const color = new THREE.Color(this.cfg.colors.roof);
    const half = W + r.overhang;
    let prev: number[] | null = null;
    for (let i = a; i <= z; i++) {
      const { x, y, zz, sx, sz, m } = this.frame(rows, i);
      const y0 = y + r.height;
      const y1 = y0 + r.thickness;
      const row = [
        g.solid.vertex(x - sx * half * m, y1, zz - sz * half * m, 0, 1, 0, color),
        g.solid.vertex(x + sx * half * m, y1, zz + sz * half * m, 0, 1, 0, color),
        g.solid.vertex(x + sx * half * m, y0, zz + sz * half * m, 0, -1, 0, color),
        g.solid.vertex(x - sx * half * m, y0, zz - sz * half * m, 0, -1, 0, color),
      ];
      if (prev) {
        g.solid.quad(prev[0], prev[1], row[1], row[0]);
        g.solid.quad(prev[3], prev[2], row[2], row[3]);
      }
      prev = row;
    }
    const length = rows.s[z] - rows.s[a];
    const count = Math.max(1, Math.round(length / r.postSpacing));
    for (let k = 0; k <= count; k++) {
      const p = this.rowAt(rows, a, z, rows.s[a] + (length * k) / count);
      for (const side of [-1, 1]) {
        const o = (W - r.post) * side;
        this.box(g.solid, p.x + p.sx * o, p.zz + p.sz * o, p.tx, p.tz, r.post / 2, r.post / 2, p.y, p.y + r.height, color);
      }
    }
  }

  private cellKey(x: number, z: number): number {
    const c = this.cfg.index.cell;
    return Math.floor((z - this.z0) / c) * this.cellCols + Math.floor((x - this.x0) / c);
  }

  /** Registra los tramos del eje de un puente en las celdas que tocan (para la física). */
  private index(b: BridgeRecord, bridge: number): void {
    const p = b.pts;
    const n = p.length / 3;
    const half = b.width / 2 + b.margin;
    const c = this.cfg.index.cell;
    const steep = (i: number): number => {
      if (i < 0 || i + 1 >= n) return 0;
      const run = Math.hypot(p[i * 3 + 3] - p[i * 3], p[i * 3 + 4] - p[i * 3 + 1]);
      return run > 0.1 ? Math.abs(p[i * 3 + 5] - p[i * 3 + 2]) / run : 0;
    };
    for (let i = 0; i + 1 < n; i++) {
      const seg: Segment = {
        ax: p[i * 3],
        az: p[i * 3 + 1],
        ay: p[i * 3 + 2],
        bx: p[i * 3 + 3],
        bz: p[i * 3 + 4],
        by: p[i * 3 + 5],
        half,
        bridge,
        part: segPart(b.part[i], b.part[i + 1]),
        open: b.open?.[i] ?? 0,
        fitted: b.fitted === 1,
        rise: 0,
      };
      if (seg.fitted) seg.rise = Math.max(this.cfg.walls.rampStep, Math.max(steep(i - 1), steep(i), steep(i + 1)) * this.cfg.walls.nose);
      if (seg.open & OPEN.covered) continue;
      const id = this.segments.push(seg) - 1;
      const pad = half + this.cfg.index.slack;
      const i0 = Math.floor((Math.min(seg.ax, seg.bx) - pad - this.x0) / c);
      const i1 = Math.floor((Math.max(seg.ax, seg.bx) + pad - this.x0) / c);
      const j0 = Math.floor((Math.min(seg.az, seg.bz) - pad - this.z0) / c);
      const j1 = Math.floor((Math.max(seg.az, seg.bz) + pad - this.z0) / c);
      for (let j = j0; j <= j1; j++) {
        for (let k = i0; k <= i1; k++) {
          const key = j * this.cellCols + k;
          let list = this.cells.get(key);
          if (!list) this.cells.set(key, (list = []));
          list.push(id);
        }
      }
    }
  }

  /** Un poste ajeno a los tableros (la pata de un pórtico): que nadie lo atraviese. */
  addPost(x: number, z: number, r: number, top: number): void {
    this.addPier({ x, z, r, top, base: this.heightmap.sample(x, z), dx: 0, dz: 0 });
  }

  private addPier(pier: Pier): void {
    const id = this.piers.push(pier) - 1;
    const key = this.cellKey(pier.x, pier.z);
    let list = this.pierCells.get(key);
    if (!list) this.pierCells.set(key, (list = []));
    list.push(id);
  }

  /**
   * ¿Cae (x, z) a lo largo del tramo s? Deja en `probe` la altura del tablero ahí y la
   * distancia al eje (el ancho lo revisa quien llama).
   */
  private onSegment(s: Segment, x: number, z: number): boolean {
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-9) return false;
    const len = Math.sqrt(len2);
    const t = ((x - s.ax) * dx + (z - s.az) * dz) / len2;
    const slack = this.cfg.index.slack / len;
    if (t < -slack || t > 1 + slack) return false;
    // Hacia la derecha del eje: (-dz, dx), como el lado +1 de la geometría.
    const signed = ((z - s.az) * dx - (x - s.ax) * dz) / len;
    const tc = Math.min(Math.max(t, 0), 1);
    this.probe.y = s.ay + (s.by - s.ay) * tc;
    this.probe.lateral = Math.abs(signed);
    this.probe.side = signed < 0 ? -1 : 1;
    this.probe.within = t === tc;
    return true;
  }

  /**
   * Superficie de tablero más alta bajo (x, z) que no pase de `maxY` (-Infinity si no hay).
   * Con `hit`, deja también el material de la calzada.
   */
  deckAt(x: number, z: number, maxY: number, hit?: DeckHit): number {
    let best = this.others?.deckAt(x, z, maxY, hit) ?? -Infinity;
    const list = this.cells.get(this.cellKey(x, z));
    if (!list) return best;
    let bridge = -1;
    // Los tramos de un puente van seguidos en la lista. La holgura de un tramo solo llena el hueco de una
    // curva: donde ya hay otro tramo del mismo puente haría un escalón, y un carro salta con 3 cm.
    let group = -1;
    let onAxis = false;
    let before = best;
    let beforeBridge = bridge;
    for (const id of list) {
      const s = this.segments[id];
      if (!this.onSegment(s, x, z) || this.probe.lateral > s.half) continue;
      const { y, within } = this.probe;
      if (y > maxY) continue;
      if (s.fitted && s.bridge !== group) {
        group = s.bridge;
        onAxis = false;
        before = best;
        beforeBridge = bridge;
      }
      if (s.fitted && onAxis && !within) continue;
      if (s.fitted && within && !onAxis) {
        onAxis = true;
        best = before;
        bridge = beforeBridge;
      }
      if (y > best) {
        best = y;
        bridge = s.bridge;
      }
    }
    if (hit && bridge >= 0) {
      hit.y = best;
      hit.surface = this.records[bridge].surface;
    }
    return best;
  }

  /** ¿Atraviesa un tablero algo de `tall` m plantado en (x, z)? Un poste o una palma de la calle de abajo, con el pie en `y` o en el suelo. */
  pierced(x: number, z: number, tall: number, y?: number): boolean {
    if (!this.others && !this.cells.has(this.cellKey(x, z))) return false;
    const foot = y ?? this.heightmap.sample(x, z);
    return this.deckAt(x, z, foot + tall) > foot + 0.2;
  }

  /**
   * Tope del obstáculo de puente en (x, z) para alguien a la altura y (-Infinity si no hay):
   * las barandas del tablero donde está parado, los costados de una rampa maciza (desde abajo)
   * y las pilas. Es muro si el tope queda más alto que lo que se puede subir de un paso.
   */
  wallTop(x: number, z: number, y: number, pass: Pass | null = null): number {
    let top = this.others?.wallTop(x, z, y, pass) ?? -Infinity;
    const cfg = this.cfg;
    const list = this.cells.get(this.cellKey(x, z));
    if (list) {
      // En una esquina de un paso peatonal, o donde le llega su escalera, la baranda de un tramo empieza dentro del
      // otro: ahí no hay nada que estorbe.
      let rail = -Infinity;
      let inside = false;
      for (const id of list) {
        const s = this.segments[id];
        if (!this.onSegment(s, x, z)) continue;
        const deck = this.probe.y;
        const lateral = this.probe.lateral;
        if (lateral > s.half + cfg.index.slack) continue;
        const record = this.records[s.bridge];
        const style = this.edgeOf(record, this.probe.side, s.open);
        const own = this.railOf(record, style, this.probe.side);
        const edge = own ? railHeight(own) : style === 'barrier' ? cfg.barrier.height : cfg.curb.height + cfg.railing.height;
        // Baranda: en la franja del borde, para quien está sobre ese tablero (del lado que la lleva).
        if (y >= deck - cfg.walls.stand && y < deck + edge) {
          const foot = record.kind !== 'road';
          if (lateral < s.half - cfg.walls.band) inside ||= foot && this.probe.within;
          else if (style !== 'none' && foot) rail = Math.max(rail, deck + edge);
          else if (style !== 'none') top = Math.max(top, deck + edge);
        }
        // Rampa maciza: desde abajo es un muro. No la de al lado o la de adelante, apenas más altas para
        // quien va subiendo por ella.
        // Donde el borde está abierto a otra calzada, su franja de margen no estorba al carril de al lado.
        const solid = s.fitted && style === 'none' && y > deck - cfg.walls.openStep ? s.half - this.records[s.bridge].margin : s.half;
        if (s.part === PART.ramp && lateral <= solid && y < deck - s.rise) top = Math.max(top, deck);
      }
      if (!inside) top = Math.max(top, rail);
    }
    const piers = this.pierCells.get(this.cellKey(x, z));
    if (piers) {
      for (const id of piers) {
        const p = this.piers[id];
        if (y < p.top && Math.hypot(x - p.x, z - p.z) <= p.r) top = Math.max(top, p.top);
      }
    }
    return top;
  }

  /**
   * Luz de los postes sobre los tableros, por vértice (sus mapas de luz son los del suelo:
   * ahí no se dibujan). Misma distribución que los charcos del suelo (world/lampWorker.ts):
   * E = I·cos^k(θ)·(n·l) / r², estirada a lo largo de la calle, con I = luz bajo el poste · h².
   */
  bakeNight(lamps: LampData, light: LightsConfig): void {
    // Qué postes alcanzan cada cuadro de pocos metros, con sus cuentas hechas una vez.
    const grid = new Map<number, DeckLight[]>();
    const cellOf = (v: number): number => Math.floor(v / LAMP_CELL);
    const keyOf = (i: number, j: number): number => i * 65536 + j;
    for (let k = 0; k < lamps.count; k++) {
      if (!lamps.elevated[k]) continue;
      const h = lamps.h[k];
      const [cos, sin] = [Math.cos(lamps.arm[k]), Math.sin(lamps.arm[k])];
      const [x, z] = [lamps.x[k] + cos * lamps.reach[k], lamps.z[k] + sin * lamps.reach[k]];
      const [r, g, b] = lamps.tint.subarray(k * 3, k * 3 + 3);
      const across = h * light.reach;
      const along = across * light.stretch;
      const lamp: DeckLight = { x, z, cos, sin, top: lamps.y[k] + h, low: lamps.y[k] - this.cfg.lampShadowDepth, limit2: across * across, power: light.underLamp * h * h, r, g, b };
      const [rx, rz] = [Math.hypot(across * cos, along * sin), Math.hypot(across * sin, along * cos)];
      for (let i = cellOf(x - rx); i <= cellOf(x + rx); i++) {
        for (let j = cellOf(z - rz); j <= cellOf(z + rz); j++) {
          const key = keyOf(i, j);
          const list = grid.get(key);
          if (list) list.push(lamp);
          else grid.set(key, [lamp]);
        }
      }
    }
    if (grid.size === 0) return;
    /** Los del cuadro de ahora. Los vértices seguidos caen casi siempre en el mismo. */
    let near: DeckLight[] = [];
    let last = NaN;
    const inv = 1 / (light.stretch * light.stretch);
    /** Anota en `out`, desde `at`, lo que recibe un punto con su normal, y dice si recibe algo. */
    const lightAt = (out: Float32Array, at: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number): boolean => {
      const key = keyOf(cellOf(px), cellOf(pz));
      if (key !== last) {
        last = key;
        near = grid.get(key) ?? [];
      }
      // Lo que mira derecho hacia abajo no ve ningún poste.
      if (ny < 0 && nx === 0 && nz === 0) return false;
      let r = 0;
      let g = 0;
      let b = 0;
      for (const lamp of near) {
        const dx = px - lamp.x;
        const dz = pz - lamp.z;
        const across = dx * lamp.cos + dz * lamp.sin;
        const along = dz * lamp.cos - dx * lamp.sin;
        const d2 = across * across + along * along * inv;
        if (d2 > lamp.limit2) continue;
        const above = lamp.top - py;
        // Lo que queda bajo el tablero (su canto, la panza, las pilas) no ve el poste.
        if (above < light.minHeight || py < lamp.low) continue;
        // Coseno con la normal hacia la luz (con las distancias estiradas, como en el suelo).
        const toward = -dx * nx + above * ny - dz * nz;
        if (toward <= 0) continue;
        const q = d2 + above * above;
        const rq = Math.sqrt(q);
        const e = (lamp.power * Math.pow(above / rq, light.falloff) * (toward / rq)) / q;
        r += lamp.r * e;
        g += lamp.g * e;
        b += lamp.b * e;
      }
      if (r + g + b === 0) return false;
      out[at] = r;
      out[at + 1] = g;
      out[at + 2] = b;
      return true;
    };
    for (const mesh of this.meshes) {
      const [pos, nor, out] = ['position', 'normal', 'aLamp'].map((name) => mesh.geometry.getAttribute(name) as THREE.BufferAttribute);
      const [p, n, lit] = [pos.array, nor.array, out.array as Float32Array];
      let any = false;
      // Las normales van en 8 bits (ver `geometry`).
      for (let v = 0, k = 0; v < pos.count; v++, k += 3) {
        any = lightAt(lit, v * 4, p[k], p[k + 1], p[k + 2], Math.max(n[k] / 127, -1), Math.max(n[k + 1] / 127, -1), Math.max(n[k + 2] / 127, -1)) || any;
      }
      if (any) out.needsUpdate = true;
    }
    // Un poste de baranda, entero: lo que recibe en su pie, de cara al cielo.
    for (const mesh of this.posts) {
      const m = mesh.instanceMatrix.array;
      const out = mesh.geometry.getAttribute('aLamp') as THREE.BufferAttribute;
      let any = false;
      for (let k = 0; k < mesh.count; k++) any = lightAt(out.array as Float32Array, k * 4, m[k * 16 + 12], m[k * 16 + 13], m[k * 16 + 14], 0, 1, 0) || any;
      if (any) out.needsUpdate = true;
    }
  }
}

/** Cuadro en que se buscan los postes que alcanzan un punto del tablero (m). */
const LAMP_CELL = 8;

/** Un poste que alumbra su tablero: dónde está su luz, hacia dónde mira, entre qué alturas y hasta dónde (al cuadrado) llega, y su color. */
interface DeckLight {
  x: number;
  z: number;
  cos: number;
  sin: number;
  top: number;
  low: number;
  limit2: number;
  power: number;
  r: number;
  g: number;
  b: number;
}

/** Alto libre que tiene que dejar un puente sobre la rampa de un túnel (m). */
const CLEARANCE = 3;

/** Lo que estorba un suelo propio (world/grounds/) y sus alrededores: muelles, pasarelas, postes y palmeras de los datos. */
function withoutGrounds(data: BridgesFile, grounds: Grounds | null): BridgesFile {
  if (!grounds?.zones.length) return data;
  const reach = 10;
  /** El paseo da al río por el este: un muelle de los datos que le queda delante, aunque no lo toque, también sobra. */
  const front = 60;
  const own = (x: number, z: number): boolean => grounds.fronts(x, z);
  const free = (x: number, z: number): boolean => {
    if ([[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]].some(([u, v]) => own(x + u, z + v))) return false;
    for (let d = reach; d <= front; d += 5) if (own(x - d, z)) return false;
    return true;
  };
  /** ¿Cruza la rampa de un túnel tan bajo que no deja pasar? En los datos ahí no había nada abajo. */
  const blocks = ({ pts, part, width, deck }: BridgeRecord): boolean =>
    part.some((_, k) => {
      const [x, z, y] = pts.slice(k * 3, k * 3 + 3);
      return [-1, 0, 1].some((u) => [-1, 0, 1].some((v) => {
        const [px, pz] = [x + (u * width) / 2, z + (v * width) / 2];
        return grounds.sunken(px, pz) && y - deck < grounds.heightAt(px, pz) + CLEARANCE;
      }));
    });
  const bridges = data.bridges.flatMap((b): BridgeRecord[] => {
    if (blocks(b)) return [];
    if (b.kind !== 'quay' && b.kind !== 'foot') return [b];
    const { pts, part } = b;
    const open = part.map((_, k) => free(pts[k * 3], pts[k * 3 + 1]));
    if (open.every(Boolean)) return [b];
    if (b.kind === 'foot') return [];
    // Un muelle sigue donde el suelo propio no llega.
    const out: BridgeRecord[] = [];
    for (let k = 0; k < open.length; k++) {
      if (!open[k]) continue;
      let end = k;
      while (open[end + 1]) end++;
      if (end - k >= 2) out.push({ ...b, pts: pts.slice(k * 3, (end + 1) * 3), part: part.slice(k, end + 1), open: b.open?.slice(k, end + 1) });
      k = end;
    }
    return out;
  });
  return { bridges, lamps: data.lamps.filter(([x, z, y]) => free(x, z) && !(grounds.sunken(x, z) && y < grounds.heightAt(x, z) + CLEARANCE)), palms: data.palms?.filter(([x, z]) => free(x, z)) };
}
