import * as THREE from 'three/webgpu';
import twins from '../../config/avenues/twin-lamps.json';
import { lostLamp } from '../../config/streets-fit.json';
import { footprint, materialLayer, sampleMaterial } from '../render/materialArray';
import { halfFloats } from '../render/halfFloats';
import { InstancedMesh } from '../render/three/instancing';
import { atOnce } from '../core/pace';
import { contentOf } from '../core/packed';
import { download } from '../core/retry';
import { type Parcel, SteadyWorker } from '../core/steadyWorker';
import type { GameConfig, WorldManifest } from '../core/types';
import { Halos } from '../render/halos';
import { nightLight } from '../render/nightLight';
import { sendTextureOnce } from '../render/three/sendOnce';
import { tsl } from '../render/tsl';
import { reportMissing } from '../core/failures';
import type { DeckLamps } from './bridges';
import type { DeckJob, DeckLit } from './deckLight';
import type { Solids } from '../vehicles/solids';
import type { Heightmap } from './heightmap';
import { POLE, type PoleShape, bentGeometry, hungGeometry, mastGeometry, poleGeometry, steelGeometry, twinGeometry } from './lampPoles';
import { nudge, type StreetFit } from './streets/fit';
import { WallLanterns } from './wallLanterns';
import type { DeckResult, GroundGrid, LampMessage, LampResult } from './lampWorker';
import lampWorker from './lampWorker?worker&url';

type LightsConfig = GameConfig['render']['lighting']['streetLights'];
type LampsInfo = NonNullable<WorldManifest['lamps']>;

/**
 * Formato de lamps.bin (pipeline/world/lamps.py → LAMP_DTYPE): por poste, x y z (int16, en
 * `unit` m), altura de la luz (uint8, en `heightUnit` m), banderas, brazo (uint8, vuelta
 * completa) y semilla. Posición de cada campo en bytes.
 */
const FIELD = { x: 0, z: 2, h: 4, flags: 5, arm: 6 } as const;
const ARM_STEPS = 256;

const luminance = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Postes en el marco local del mundo. */
export interface LampData {
  count: number;
  x: Float32Array;
  z: Float32Array;
  /** Suelo al pie del poste. */
  y: Float32Array;
  /** Altura de la luz sobre el suelo. */
  h: Float32Array;
  /** Desde qué altura reparte su luz: la suya, o una mayor si su óptica abre más el charco que la de un poste. */
  spread: Float32Array;
  /** Dirección del brazo hacia la calle (rad, desde +x hacia +z). */
  arm: Float32Array;
  /** Color de la luminaria con luminancia 1 (sodio o LED); 0 = apagada. */
  tint: Float32Array;
  /**
   * 1 = sobre el tablero de un puente (world/bridges.ts): su luz no va a los mapas del suelo
   * (el tablero la tapa); el puente la guarda en sus vértices.
   */
  elevated: Uint8Array;
  /** El poste que se dibuja (lampPoles.ts → `POLE`): ninguno si el farol lo dibuja otro (una calle modelada). */
  pole: Uint8Array;
  /** Del pie del poste a su luminaria, en planta (m). */
  reach: Float32Array;
  /** 0 = sin su punto brillante: la luz que un reflector tira lejos de su torre. */
  halo: Uint8Array;
}

/**
 * Luces de faroles que dibuja otro (las linternas de una calle modelada, world/street.ts): dónde
 * está cada luz, el suelo bajo ella, su alto sobre él, hacia dónde se estira (rad, desde +x hacia
 * +z), su potencia (1 = la de un poste) y si es LED (si no, sodio).
 */
export interface LanternLights {
  count: number;
  x: Float32Array;
  z: Float32Array;
  y: Float32Array;
  h: Float32Array;
  arm: Float32Array;
  power: Float32Array;
  /** Desde qué altura reparte su luz, si no es la suya (0 = la suya). */
  spread?: Float32Array;
  /** 0 = sodio, 1 = LED; 2 = LED y 3 = sodio, sin punto brillante. */
  led: Uint8Array;
}

/** Lo que las calles modeladas cambian del alumbrado: sus linternas, y dónde ya no va un poste de los datos de ese alto. */
export interface ModeledLamps {
  lanterns: LanternLights;
  cleared(x: number, z: number, height: number): boolean;
}

/** Un poste de los datos por su lugar en ellos (x, z enteros). */
const spotKey = (x: number, z: number): number => x * 65536 + z;

/**
 * Los postes de los datos que en su avenida son de dos brazos (config/avenues/twin-lamps.json): cuánto se corre cada uno hacia
 * su brazo y a lo largo (m) para quedar en el medio del parterre; null si sobra, porque al lado ya hay uno.
 */
function twinPosts(): Map<number, readonly [number, number] | null> {
  const out = new Map<number, readonly [number, number] | null>();
  for (const { posts, gone } of twins.avenues) {
    let [x, z] = [0, 0];
    for (let k = 0; k < posts.length; k += 4) {
      x += posts[k];
      z += posts[k + 1];
      out.set(spotKey(x, z), [posts[k + 2] / 10, posts[k + 3]]);
    }
    for (let k = 0; k < gone.length; k += 2) out.set(spotKey(gone[k], gone[k + 1]), null);
  }
  return out;
}

function decode(
  buffer: ArrayBuffer,
  info: LampsInfo,
  heightmap: Heightmap,
  cfg: LightsConfig,
  deck: DeckLamps | null,
  modeled: ModeledLamps | null,
  fit: StreetFit | null,
): LampData {
  if (buffer.byteLength !== info.count * info.stride) {
    throw new Error(`lamps.bin inválido: ${buffer.byteLength} bytes, se esperaban ${info.count * info.stride}`);
  }
  const view = new DataView(buffer);
  const foot = { x: 0, z: 0 };
  const armOf = (k: number): number => (view.getUint8(k * info.stride + FIELD.arm) / ARM_STEPS) * Math.PI * 2;
  const middle = twinPosts();
  const twinOf = (k: number): readonly [number, number] | null | undefined =>
    middle.get(spotKey(view.getInt16(k * info.stride + FIELD.x, true), view.getInt16(k * info.stride + FIELD.z, true)));
  /** El pie de un poste, ya en su vereda (streets/fit.ts → `spot`) o en el medio de su parterre; falso si ahí no cabe. */
  const place = (k: number): boolean => {
    foot.x = view.getInt16(k * info.stride + FIELD.x, true) * info.unit;
    foot.z = view.getInt16(k * info.stride + FIELD.z, true) * info.unit;
    const twin = twinOf(k);
    if (twin === null) return false;
    if (!twin) return !fit || nudge(fit.columns.lamps, k, foot, lostLamp.nudge);
    const [c, s] = [Math.cos(armOf(k)), Math.sin(armOf(k))];
    foot.x += c * twin[0] - s * twin[1];
    foot.z += s * twin[0] + c * twin[1];
    return true;
  };
  const tall = (k: number): number => view.getUint8(k * info.stride + FIELD.h) * info.heightUnit;
  // Los postes de los datos, menos los que caen donde una calle modelada pone sus faroles o bajo un puente que atravesarían.
  const kept: number[] = [];
  for (let k = 0; k < info.count; k++) if (place(k) && !modeled?.cleared(foot.x, foot.z, tall(k))) kept.push(k);
  const street = kept.length;
  // Los de dos brazos: el otro va como una luz más en el mismo pie, después de todos.
  const pairs = kept.flatMap((k, at) => (twinOf(k) ? [at] : []));
  const ground = street + pairs.length;
  // En una vía sin alumbrado, tampoco hay reflectores bajo su puente.
  const block = cfg.poles.hung.near;
  const blockOf = (i: number, j: number): number => i * 65536 + j;
  const lit = new Set<number>();
  for (const k of deck?.pole.includes(POLE.hung) ? kept : []) {
    place(k);
    lit.add(blockOf(Math.floor(foot.x / block), Math.floor(foot.z / block)));
  }
  const around = (x: number, z: number): boolean => {
    const [i, j] = [Math.floor(x / block), Math.floor(z / block)];
    for (let k = 0; k < 9; k++) if (lit.has(blockOf(i + (k % 3) - 1, j + Math.floor(k / 3) - 1))) return true;
    return false;
  };
  const onDeck: number[] = [];
  for (let d = 0; deck && d < deck.count; d++) if (deck.pole[d] !== POLE.hung || around(deck.x[d], deck.z[d])) onDeck.push(d);
  const decks = onDeck.length;
  const lanterns = modeled?.lanterns;
  const count = ground + decks + (lanterns?.count ?? 0);
  const sodium = new THREE.Color(cfg.sodium);
  sodium.multiplyScalar(1 / luminance(sodium));
  const led = new THREE.Color(cfg.led);
  led.multiplyScalar(1 / luminance(led));
  const data: LampData = {
    count,
    x: new Float32Array(count),
    z: new Float32Array(count),
    y: new Float32Array(count),
    h: new Float32Array(count),
    spread: new Float32Array(count),
    arm: new Float32Array(count),
    tint: new Float32Array(count * 3),
    elevated: new Uint8Array(count),
    pole: new Uint8Array(count).fill(POLE.concrete),
    reach: new Float32Array(count),
    halo: new Uint8Array(count).fill(1),
  };
  const paint = (k: number, flags: number, power = 1): void => {
    if (flags & info.flags.dead) return;
    const c = flags & info.flags.led ? led : sodium;
    data.tint[k * 3] = c.r * power;
    data.tint[k * 3 + 1] = c.g * power;
    data.tint[k * 3 + 2] = c.b * power;
  };
  for (let k = 0; k < street; k++) {
    const o = kept[k] * info.stride;
    place(kept[k]);
    const { x, z } = foot;
    data.x[k] = x;
    data.z[k] = z;
    data.y[k] = heightmap.sample(x, z);
    data.h[k] = tall(kept[k]);
    data.arm[k] = armOf(kept[k]);
    paint(k, view.getUint8(o + FIELD.flags));
  }
  pairs.forEach((k, j) => {
    const other = street + j;
    for (const column of [data.x, data.z, data.y, data.h]) column[other] = column[k];
    data.arm[other] = data.arm[k] + Math.PI;
    for (let c = 0; c < 3; c++) data.tint[other * 3 + c] = data.tint[k * 3 + c];
    data.pole[k] = POLE.twin;
    data.pole[other] = POLE.none;
  });
  // Postes sobre los tableros de los puentes: su pie es el tablero, no el suelo. Los de los
  // muelles (a ras del suelo) alumbran el suelo como los de la calle.
  for (let at = 0; deck && at < decks; at++) {
    const [k, d] = [ground + at, onDeck[at]];
    data.x[k] = deck.x[d];
    data.z[k] = deck.z[d];
    data.y[k] = deck.y[d];
    data.h[k] = deck.h[d];
    data.arm[k] = deck.arm[d];
    data.elevated[k] = deck.ground[d] ? 0 : 1;
    data.pole[k] = deck.pole[d];
    paint(k, deck.flags[d], deck.pole[d] === POLE.hung ? cfg.poles.hung.power : 1);
  }
  // Linternas: el poste (que no se dibuja) queda donde su luz cae justo en la linterna.
  for (let j = 0; lanterns && j < lanterns.count; j++) {
    const k = ground + decks + j;
    const reach = cfg.armShare * lanterns.h[j];
    data.x[k] = lanterns.x[j] - Math.cos(lanterns.arm[j]) * reach;
    data.z[k] = lanterns.z[j] - Math.sin(lanterns.arm[j]) * reach;
    data.y[k] = lanterns.y[j];
    data.h[k] = lanterns.h[j];
    data.arm[k] = lanterns.arm[j];
    data.pole[k] = POLE.none;
    if (lanterns.led[j] > 1) data.halo[k] = 0;
    paint(k, lanterns.led[j] % 3 ? info.flags.led : 0, lanterns.power[j]);
  }
  data.spread.set(data.h);
  const reach: Record<number, number> = { [POLE.bent]: cfg.poles.bent.tip[0], [POLE.mast]: cfg.poles.mast.reach, [POLE.hung]: 0 };
  for (let k = 0; k < count; k++) data.reach[k] = data.h[k] * (reach[data.pole[k]] ?? cfg.armShare);
  lanterns?.spread?.forEach((h, j) => h && (data.spread[ground + decks + j] = h));
  return data;
}

/** Concreto a la vista en el fuste, sucio y rozado al pie; el brazo y la luminaria quedan lisos. */
export function concretePole(p: LightsConfig['poles']): THREE.MeshStandardNodeMaterial {
  const { positionGeometry: at, attribute, atan, float, mix, smoothstep, vec2, vec3, length } = tsl;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: p.roughness });
  const around = atan(at.z, at.x).mul(p.shaft.baseRadius);
  const metres = vec2(around, at.y).toVar();
  // La costura del ángulo da un salto: el cambio por pixel se toma de la altura y de la planta.
  const smooth = vec2(at.x.add(at.z), at.y);
  const rough = sampleMaterial(materialLayer('concrete'), metres, footprint(smooth), false);
  const shaft = float(1).sub(smoothstep(0.2, 0.3, length(at.xz)));
  const foot = float(1).sub(smoothstep(0, p.stain.height, at.y.add(rough.height.mul(0.5))));
  const worn = rough.tint.mul(mix(vec3(1), vec3(p.stain.shade), foot));
  material.colorNode = attribute('color', 'vec3').mul(mix(vec3(1), worn, shaft));
  return material;
}

/** Los postes de un tipo: su cuerpo, su luminaria y el color de cada una. */
interface PoleSet {
  kind: number;
  body: THREE.InstancedMesh;
  lens: THREE.InstancedMesh;
  tint: THREE.InstancedBufferAttribute;
  max: number;
}

/**
 * Alumbrado público: los postes que el pipeline puso a lo largo de las calles reales (sodio
 * naranja y LED blanco en las avenidas nuevas), con
 * - la luz que dejan en el suelo, los muros, los árboles y el personaje: un worker la pinta en
 *   un mapa fino alrededor del jugador y otro grueso de toda la ciudad (render/nightLight.ts);
 * - los postes en 3D cerca del jugador (de día también), con la luminaria encendida de noche;
 * - un halo por lámpara, que de lejos es el punto de luz de la ciudad vista desde el aire.
 */
export class StreetLamps {
  readonly group = new THREE.Group();
  private readonly worker: SteadyWorker;
  private readonly nearTexture: THREE.DataTexture;
  private readonly regionTexture: THREE.DataTexture;
  /** La luz sobre los puentes, cuando el worker la termina, mientras haga falta. */
  private decks: DeckLit | null = null;
  private wantsDecks = false;
  private nextId = 1;
  private regionId = 0;
  private readonly regionSize = new THREE.Vector2();
  /** Pedido del mapa fino en curso (0 = ninguno) y su cuadrado. */
  private nearPending = 0;
  private readonly nearAsked = new THREE.Vector2(Infinity, Infinity);
  private readonly nearRect = new THREE.Vector4();
  private readonly cells = new Map<number, number[]>();
  private readonly cellCols: number;
  private readonly poleCenter = new THREE.Vector2(Infinity, Infinity);
  private readonly poles: readonly PoleSet[];
  private readonly halos: Halos;
  private readonly lanterns: WallLanterns;

  private constructor(
    private readonly lamps: LampData,
    private readonly heightmap: Heightmap,
    private readonly chunks: WorldManifest['chunks'],
    private readonly cfg: LightsConfig,
    fog: GameConfig['render']['fog'],
  ) {
    this.group.name = 'street-lamps';
    const n = lamps.count;

    this.worker = new SteadyWorker(lampWorker, reportMissing);
    this.worker.onmessage = (event: MessageEvent<LampResult | DeckResult>) => this.receive(event.data);
    this.worker.onerror = (event) => console.error('[lamps] worker', event.message);
    this.worker.post(() => this.setup());

    // Las texturas nacen con su tamaño final: three.js reserva la memoria una sola vez y después
    // solo reemplaza el contenido.
    this.nearTexture = this.dataTexture(cfg.near.texels, cfg.near.texels);
    this.regionSize.set(
      Math.round((chunks.nx * chunks.size) / cfg.regionTexel),
      Math.round((chunks.nz * chunks.size) / cfg.regionTexel),
    );
    this.regionTexture = this.dataTexture(this.regionSize.x, this.regionSize.y);
    nightLight.uNightNear.value = this.nearTexture;
    nightLight.uNightRegion.value = this.regionTexture;
    nightLight.uNightDecode.value = 0;
    const s = cfg.surface;
    nightLight.uNightSurface.value.x = s.wallOffset;
    nightLight.uNightSurface.value.y = s.wallFactor;
    nightLight.uNightFade.value.set(s.roofFade[0], s.roofFade[1], s.wallFade[0], s.wallFade[1]);
    // De día no se ve: se pide ya jugando (prepareNight).
    if (nightLight.uLightsOn.value > 0) this.requestRegion();

    // Índice de postes por celda (para los postes en 3D cercanos).
    const cell = cfg.poles.radius;
    this.cellCols = Math.ceil((chunks.nx * chunks.size) / cell);
    for (let k = 0; k < n; k++) {
      const key = this.cellOf(lamps.x[k], lamps.z[k]);
      let list = this.cells.get(key);
      if (!list) this.cells.set(key, (list = []));
      list.push(k);
    }

    const p = cfg.poles;
    const concrete = concretePole(p);
    const steel = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: p.steel.roughness, metalness: p.steel.metalness });
    const lensMaterial = new THREE.MeshStandardNodeMaterial({ color: p.lens.color, roughness: p.roughness });
    lensMaterial.emissiveNode = tsl.attribute('aLampTint', 'vec3').mul(nightLight.uLightsOn).mul(p.lens.glow);
    const set = (kind: number, shape: PoleShape, material: THREE.Material, max: number, name: string): PoleSet => {
      const body = new InstancedMesh(shape.body, material, max);
      body.count = 0;
      body.castShadow = true;
      body.receiveShadow = true;
      body.frustumCulled = false;
      body.name = `${name}-poles`;
      const tint = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
      shape.lens.setAttribute('aLampTint', tint);
      const lens = new InstancedMesh(shape.lens, lensMaterial, max);
      lens.instanceMatrix = body.instanceMatrix;
      lens.count = 0;
      lens.frustumCulled = false;
      lens.name = `${name}-lenses`;
      return { kind, body, lens, tint, max };
    };
    this.poles = [
      set(POLE.concrete, poleGeometry(cfg), concrete, p.maxInstances, 'lamp'),
      set(POLE.steel, steelGeometry(cfg), steel, p.steel.maxInstances, 'deck-lamp'),
      set(POLE.bent, bentGeometry(cfg), steel, p.steel.maxInstances, 'bent-lamp'),
      set(POLE.mast, mastGeometry(cfg), steel, p.mast.maxInstances, 'mast-lamp'),
      set(POLE.hung, hungGeometry(cfg), steel, p.hung.maxInstances, 'hung-lamp'),
      set(POLE.twin, twinGeometry(cfg), concrete, p.twin.maxInstances, 'twin-lamp'),
    ];

    // Halos: todas las lámparas en un solo dibujo.
    const positions = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const reach = lamps.reach[k];
      positions[k * 3] = lamps.x[k] + Math.cos(lamps.arm[k]) * reach;
      const drop = lamps.pole[k] === POLE.hung ? p.hung.bracket + p.hung.size[1] : cfg.halo.drop;
      positions[k * 3 + 1] = lamps.halo[k] ? lamps.y[k] + lamps.h[k] - drop : -1000;
      positions[k * 3 + 2] = lamps.z[k] + Math.sin(lamps.arm[k]) * reach;
    }
    const center = new THREE.InstancedBufferAttribute(positions, 3);
    this.halos = new Halos({ center, tint: new THREE.InstancedBufferAttribute(lamps.tint, 3) }, cfg.halo, fog);
    this.halos.visible = false;
    this.halos.name = 'lamp-halos';

    this.lanterns = new WallLanterns(cfg, fog);
    this.group.add(...this.poles.flatMap(({ body, lens }) => [body, lens]), this.halos, this.lanterns.group);
  }

  /** Los postes (posición, altura, brazo y color). */
  get data(): LampData {
    return this.lamps;
  }

  static async load(
    baseUrl: string,
    manifest: WorldManifest,
    heightmap: Heightmap,
    cfg: LightsConfig,
    fog: GameConfig['render']['fog'],
    deck: DeckLamps | null,
    modeled: ModeledLamps | null,
    fit: StreetFit | null,
  ): Promise<StreetLamps | null> {
    const info = manifest.lamps;
    if (!info) return null;
    const res = await download(new URL(info.url, baseUrl));
    const lamps = decode(await contentOf(res, info.packed), info, heightmap, cfg, deck, modeled, fit);
    return new StreetLamps(lamps, heightmap, manifest.chunks, cfg, fog);
  }

  private dataTexture(width: number, height: number): THREE.DataTexture {
    const t = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    sendTextureOnce(t);
    return t;
  }

  private cellOf(x: number, z: number): number {
    const cell = this.cfg.poles.radius;
    const i = Math.floor((x - this.chunks.xmin) / cell);
    const j = Math.floor((z - this.chunks.zmin) / cell);
    return j * this.cellCols + i;
  }

  /** Luz de cada poste para el worker: I = luz bajo la lámpara · h² (E = I / h² justo debajo). */
  private setup(): Parcel {
    const { lamps, cfg } = this;
    const n = lamps.count;
    const color = new Float32Array(n * 3);
    const [footX, footZ] = [lamps.x.slice(), lamps.z.slice()];
    for (let k = 0; k < n; k++) {
      // Los de los puentes no alumbran el suelo (el tablero los tapa): quedan en negro.
      const intensity = lamps.elevated[k] ? 0 : cfg.underLamp * lamps.spread[k] * lamps.spread[k];
      // El brazo se mide en alturas: con otra, el pie se corre para que la luz caiga en el mismo lugar.
      const shift = cfg.armShare * (lamps.h[k] - lamps.spread[k]);
      footX[k] += Math.cos(lamps.arm[k]) * shift;
      footZ[k] += Math.sin(lamps.arm[k]) * shift;
      for (let c = 0; c < 3; c++) color[k * 3 + c] = lamps.tint[k * 3 + c] * intensity;
    }
    const setup: LampMessage = {
      type: 'setup',
      x: footX,
      z: footZ,
      y: lamps.y.slice(),
      h: lamps.spread.slice(),
      arm: lamps.arm.slice(),
      color,
      armShare: cfg.armShare,
      stretch: cfg.stretch,
      reach: cfg.reach,
      falloff: cfg.falloff,
      minHeight: cfg.minHeight,
      maxIrradiance: cfg.maxIrradiance,
    };
    return [setup, [setup.x.buffer, setup.z.buffer, setup.y.buffer, setup.h.buffer, setup.arm.buffer, color.buffer]];
  }

  /** Mapa grueso de toda la ciudad (una sola vez): suelo en el centro de cada texel. */
  private requestRegion(ready?: Float32Array<ArrayBuffer>): void {
    const { size, nx, nz, xmin, zmin } = this.chunks;
    const width = nx * size;
    const depth = nz * size;
    const texelsX = this.regionSize.x;
    const texelsZ = this.regionSize.y;
    const id = (this.regionId = this.nextId++);
    this.worker.post(() => {
      const ground = ready ?? atOnce(this.regionGround());
      // Se va con el mensaje: si hay que repetirlo, se arma otra vez.
      ready = undefined;
      return [{ type: 'region', id, x0: xmin, z0: zmin, width, depth, texelsX, texelsZ, ground } satisfies LampMessage, [ground.buffer]];
    });
    nightLight.uNightRegionRect.value.set(xmin, zmin, width, depth);
  }

  private *regionGround(): Generator<void, Float32Array<ArrayBuffer>> {
    const { size, nx, nz, xmin, zmin } = this.chunks;
    const { x: texelsX, y: texelsZ } = this.regionSize;
    const ground = new Float32Array(texelsX * texelsZ);
    for (let j = 0; j < texelsZ; j++) {
      const z = zmin + ((j + 0.5) * nz * size) / texelsZ;
      for (let i = 0; i < texelsX; i++) ground[j * texelsX + i] = this.heightmap.sample(xmin + ((i + 0.5) * nx * size) / texelsX, z);
      yield;
    }
    return ground;
  }

  /** El mapa grueso, si todavía no se pidió: el suelo se mide de a pedazos. */
  *prepareNight(): Generator<void, void> {
    if (this.regionId) return;
    const ground = yield* this.regionGround();
    // Anocheció mientras tanto.
    if (!this.regionId) this.requestRegion(ground);
  }

  /** Suelo de un cuadrado (con un margen) en los puntos de la grilla del mapa de alturas; en las zonas con suelo propio, el suyo. */
  private groundPatch(x0: number, z0: number, size: number): GroundGrid {
    const hm = this.heightmap;
    const c0 = Math.floor((x0 - hm.xmin) / hm.spacing) - 1;
    const r0 = Math.floor((z0 - hm.zmin) / hm.spacing) - 1;
    const cols = Math.ceil(size / hm.spacing) + 3;
    const data = new Float32Array(cols * cols);
    for (let r = 0; r < cols; r++) for (let c = 0; c < cols; c++) data[r * cols + c] = hm.sample(hm.xmin + (c0 + c) * hm.spacing, hm.zmin + (r0 + r) * hm.spacing);
    return { data, cols, rows: cols, x0: hm.xmin + c0 * hm.spacing, z0: hm.zmin + r0 * hm.spacing, spacing: hm.spacing };
  }

  private requestNear(x: number, z: number): void {
    const { size, texels } = this.cfg.near;
    // Alineado a la grilla de texels: el charco de cada poste no "baila" al recentrar.
    const step = size / texels;
    const x0 = Math.round((x - size / 2) / step) * step;
    const z0 = Math.round((z - size / 2) / step) * step;
    const id = (this.nearPending = this.nextId++);
    this.nearAsked.set(x, z);
    this.nearRect.set(x0, z0, size, this.cfg.near.edge);
    this.worker.post(() => {
      const ground = this.groundPatch(x0, z0, size);
      return [{ type: 'near', id, x0, z0, size, texels, ground } satisfies LampMessage, [ground.data.buffer]];
    });
  }

  /** Pide la luz de los postes sobre los puentes (world/deckLight.ts); la entrega `takeDecks`. */
  askDecks(job: DeckJob): void {
    this.wantsDecks = true;
    // Se toma ahora: cuando el worker arranque, los tableros ya se juntaron en otras mallas.
    this.worker.post(() => [{ type: 'decks', ...job } satisfies LampMessage]);
  }

  /** La luz sobre los puentes si ya está, una sola vez: la que llegue después no se guarda. */
  takeDecks(): DeckLit | null {
    const { decks } = this;
    this.decks = null;
    this.wantsDecks = false;
    return decks;
  }

  private receive(result: LampResult | DeckResult): void {
    if ('decks' in result) {
      if (this.wantsDecks) this.decks = result.decks.map((lit) => lit && halfFloats(lit));
      return;
    }
    if (result.id === this.regionId) {
      this.regionTexture.image = { data: result.data, width: this.regionSize.x, height: this.regionSize.y };
      this.regionTexture.needsUpdate = true;
      nightLight.uNightRegionGround.value.set(result.groundBase, result.groundRange);
      nightLight.uNightDecode.value = this.cfg.maxIrradiance;
      return;
    }
    if (result.id !== this.nearPending) return;
    this.nearPending = 0;
    const n = this.cfg.near.texels;
    this.nearTexture.image = { data: result.data, width: n, height: n };
    this.nearTexture.needsUpdate = true;
    nightLight.uNightNearRect.value.copy(this.nearRect);
    nightLight.uNightNearGround.value.set(result.groundBase, result.groundRange);
  }

  /** Los postes cercanos, para chocar con ellos (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    const l = this.lamps;
    const { radius, referenceHeight, shaft } = this.cfg.poles;
    const at = (v: number, min: number): number => Math.floor((v - min) / radius);
    for (let j = at(z - reach, this.chunks.zmin); j <= at(z + reach, this.chunks.zmin); j++) {
      for (let i = at(x - reach, this.chunks.xmin); i <= at(x + reach, this.chunks.xmin); i++) {
        const list = this.cells.get(j * this.cellCols + i);
        if (!list) continue;
        for (const k of list) {
          if (!l.pole[k] || l.pole[k] === POLE.hung || Math.abs(l.x[k] - x) > reach || Math.abs(l.z[k] - z) > reach) continue;
          out.round(l.x[k], l.z[k], (shaft.baseRadius * l.h[k]) / referenceHeight, l.y[k], l.y[k] + l.h[k]);
        }
      }
    }
  }

  /** Los postes a menos de `reach` m, por su número en `data`. */
  around(x: number, z: number, reach: number): number[] {
    const { radius } = this.cfg.poles;
    const { xmin, zmin } = this.chunks;
    const out: number[] = [];
    for (let j = Math.floor((z - reach - zmin) / radius); j <= Math.floor((z + reach - zmin) / radius); j++) {
      for (let i = Math.floor((x - reach - xmin) / radius); i <= Math.floor((x + reach - xmin) / radius); i++) {
        for (const k of this.cells.get(j * this.cellCols + i) ?? []) if (Math.hypot(this.lamps.x[k] - x, this.lamps.z[k] - z) < reach) out.push(k);
      }
    }
    return out;
  }

  /** Postes en 3D a menos de `radius` del foco. */
  private placePoles(x: number, z: number): void {
    const p = this.cfg.poles;
    const l = this.lamps;
    const r2 = p.radius * p.radius;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const [ci, cj] = [Math.floor((x - this.chunks.xmin) / p.radius), Math.floor((z - this.chunks.zmin) / p.radius)];
    const counts = this.poles.map(() => 0);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const list = this.cells.get((cj + dj) * this.cellCols + ci + di);
        if (!list) continue;
        for (const k of list) {
          const at = this.poles.findIndex(({ kind }) => kind === l.pole[k]);
          if (at < 0 || counts[at] >= this.poles[at].max) continue;
          const dx = l.x[k] - x;
          const dz = l.z[k] - z;
          if (dx * dx + dz * dz > r2) continue;
          // El brazo de la geometría apunta a +x: girar -arm alrededor de y lo lleva a (cos, sin).
          q.setFromAxisAngle(up, -l.arm[k]);
          // El reflector va a su tamaño y cuelga de su luz; los postes crecen con su alto.
          const hung = l.pole[k] === POLE.hung;
          const s = hung ? 1 : l.h[k] / p.referenceHeight;
          m.compose(pos.set(l.x[k], l.y[k] + (hung ? l.h[k] : 0), l.z[k]), q, scale.set(s, s, s));
          const { body, tint } = this.poles[at];
          body.setMatrixAt(counts[at], m);
          tint.setXYZ(counts[at], l.tint[k * 3], l.tint[k * 3 + 1], l.tint[k * 3 + 2]);
          counts[at]++;
        }
      }
    }
    this.poles.forEach(({ body, lens, tint }, at) => {
      body.count = lens.count = counts[at];
      body.instanceMatrix.needsUpdate = true;
      tint.needsUpdate = true;
    });
    this.poleCenter.set(x, z);
  }

  /** Los faroles de las fachadas de un tramo (vacío: el tramo se fue): su luz entra al mapa fino. */
  setLanterns(chunk: number, list: readonly number[]): void {
    if (!this.lanterns.set(chunk, list)) return;
    const points = this.lanterns.points();
    this.worker.post(() => [{ type: 'lanterns', ...points } satisfies LampMessage]);
    // El mapa se vuelve a pintar en el próximo cuadro de noche.
    this.nearAsked.set(Infinity, Infinity);
  }

  /** Cada frame: mapa fino y postes alrededor del foco, halos según la hora. */
  update(focusX: number, focusZ: number): void {
    const on = nightLight.uLightsOn.value > 0;
    const near = this.cfg.near;
    if (on && !this.regionId) this.requestRegion();
    if (on && this.nearPending === 0 && Math.hypot(focusX - this.nearAsked.x, focusZ - this.nearAsked.y) > near.recenter) {
      this.requestNear(focusX, focusZ);
    }
    if (Math.hypot(focusX - this.poleCenter.x, focusZ - this.poleCenter.y) > this.cfg.poles.recenter) {
      this.placePoles(focusX, focusZ);
    }
    this.halos.visible = on;
    this.lanterns.show(on);
  }

  dispose(): void {
    this.worker.terminate();
    this.nearTexture.dispose();
    this.regionTexture.dispose();
    for (const { body, lens } of this.poles) for (const mesh of [body, lens]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.halos.geometry.dispose();
    this.halos.material.dispose();
    this.lanterns.dispose();
  }
}
