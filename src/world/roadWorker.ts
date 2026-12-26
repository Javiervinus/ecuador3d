import { HEXED, PITCH_CODE_STRIDE } from '../formats/ground';
import { CLUTTER, type ClutterConfig, type ClutterRoad, clutterSpots } from './clutterSpots';
import { buildCurbs, type CurbRequest, type FlatAreas, type RaiseConfig, type RaiseField } from './curb';
import { halves, hypot, Scratch } from './quick';
import { districtFinder } from './relief/districts';
import { cornerRadius, Corners } from './streets/corners';
import { edgeAt, lastSide, TILE_ROW, type TileFit, tilePiece, tileSection, widest } from './streets/fit';
import { GROUND, groundOf, NARROW, PARK_LAWN, pieceValue, TILED } from '../formats/pieces';
import { busBlocks, busEdge, busFits, type BusLane, busLanes, type BusRoad, withBuses } from './streets/busLane';
import { crossGrids, markGrids } from './streets/grids';
import { betweenHalves, halfAvenues, type MedianConfig, narrowMedians, shiftAt } from './streets/strips';
import { straightZebras } from './streets/zebras';
import { courtLines, hardCourt } from './streets/courtLines';
import { type Court, joinCourts, markCourtSeams, paveBetween } from './streets/courtSeams';
import { seams } from './streets/seams';
import { paintVerge, type VergeConfig } from './streets/verge';
import { type Arm, cutBy, goesOn, NO_COVER, paintCorners, StreetWear, type WearSetup, WEAR_REACH } from './streetWear';

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<RoadRequest | WorkerSetup | CurbRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/**
 * Worker: convierte las calles, parques y canchas de un chunk (datos del pipeline) en cinco
 * texturas RGBA de medio float, 1 texel = `texel` m, con un texel de borde extra por lado
 * para que el filtrado no deje costuras entre chunks:
 *
 *   T0  distancia con signo al borde de cada material (negativa = sobre la calzada),
 *       en el orden de dibujo (canal 0 = el que se pinta encima)
 *   T1  ancho de vereda de la calle "dueña" del texel (del lado en que cae), distancia con signo a su eje,
 *       y sen/cos de la posición a lo largo del eje (fase de período `period`;
 *       el vector queda en cero donde ninguna calle es dueña)
 *   T2  carriles codificados ±(carriles·stride + ancho de carril; negativo = un sentido),
 *       distancia a lo largo del eje a la caja de intersección más cercana (negativa
 *       adentro), distancia a lo largo del eje al cruce peatonal más cercano, y tono
 *   T3  distancia con signo al borde de parques y de canchas, y código de la cancha
 *       (deporte · PITCH_CODE_STRIDE + superficie, y COURT_SEAM entre dos canchas pegadas; ver formats/ground.ts), y qué tan gastada está la calle (0 a 1).
 *       Lejos de las canchas, ese código en negativo es el borde pintado de un parterre (streets/verge.ts)
 *   T4  marco de la cancha: posición a lo largo y a lo ancho desde su centro, medio largo y medio ancho.
 *       Lejos de las canchas (T3 y ≥ `influence`), de qué es la pieza de suelo (formats/pieces.ts),
 *       qué remiendo toca el texel, en un número (streets/patches.ts), y vector desde la tapa más cercana (ver streetWear.ts)
 *
 * La calle "dueña" de un texel es la de mayor prioridad que lo cubre; fuera de las
 * calzadas, la más cercana. Así las marcas y patrones siguen a la vía principal en los cruces.
 */

export interface RoadRaster {
  texel: number;
  influence: number;
  period: number;
  laneCodeStride: number;
  eventFar: number;
}

export interface RoadRequest {
  id: number;
  /** El archivo del tramo, como llegó. Se copia en vez de entregarse: si hay que repetir el mensaje tiene que seguir allá. */
  file: ArrayBuffer;
  x0: number;
  z0: number;
  size: number;
  raster: RoadRaster;
  /** Canal de T0 de cada material del pipeline (índice = material del manifest). */
  channelOf: number[];
  /** Canal de las calles de piedra (Las Peñas). */
  stoneChannel: number;
  /** El de las losas de hormigón. */
  slabChannel: number;
  /** Largo de un paso cebra (m). */
  crossing: number;
  /** Dónde termina de verdad la calzada de cada fila (ver streets/fit.ts); null: la de los datos. */
  fit: TileFit | null;
  /** Arreglos de tramos que ya se subieron, para escribir los de éste. */
  spare: ArrayBuffer[];
}

/** Lo que se pregunta del suelo ya dibujado, por texel (distancias en medio float): las texturas no se guardan. */
export interface FloorField {
  /** Qué se pisa: el lugar en `drawOrder` o, después, vereda, cancha, parque y fuera de calle. */
  kind: Uint8Array;
  /** Al borde de la calzada (negativa adentro), ancho de la vereda, y al centro del paso cebra y a la esquina. */
  edge: Uint16Array;
  walk: Uint16Array;
  crossing: Uint16Array;
  junction: Uint16Array;
}

export interface RoadResult {
  id: number;
  ok: true;
  /** Lado de las texturas en texels (con el borde). */
  side: number;
  /** La última es la marca de las canchas y el desgaste de los demás suelos: toda en cero no va. */
  data: Uint16Array<ArrayBuffer>[];
  floor: FloorField;
  raise: RaiseField;
  /** Lo que va en las veredas (ver clutterSpots.ts). */
  spots: Float32Array;
}

export interface RoadError {
  id: number;
  ok: false;
  error: string;
}

/**
 * prioridad, medio ancho de circulación, vereda izquierda, vereda derecha (según el sentido de la
 * vía), material, carriles, un sentido, tono, [x,z…], [s…], [s, caja…], [s…], estacionamiento
 * izquierdo y derecho (por fuera de la circulación; datos viejos no lo traen)
 */
type RawRoad = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number[],
  number[],
  number[],
  number[],
  number?,
  number?,
];
/** material, anillo exterior [x,z…], huecos… */
type RawArea = [number, ...number[][]];
/** deporte, superficie, centro x, z, eje largo x, z, medio largo, medio ancho, anillo exterior, huecos… */
type RawPitch = [number, number, number, number, number, number, number, number, ...number[][]];

interface ChunkData {
  r: RawRoad[];
  a: RawArea[];
  /** Parques: anillo exterior y huecos. */
  p?: number[][][];
  f?: RawPitch[];
  /** Pasto de un parque (`floors.lawn` en pipeline/plans/planting/<parque>.json): anillo exterior y huecos. */
  g?: number[][][];
  /** Esquinas con semáforo, y las que se corrieron a su sitio: ver `paintCorners`. */
  c?: number[];
  m?: number[];
}

interface Grid {
  x0: number;
  z0: number;
  t: number;
  side: number;
}

/** Rango de texels (inclusive) cuyos centros caen en [lo, hi]; centro del texel k = origen + (k − ½)·t. */
function span(lo: number, hi: number, origin: number, g: Grid): [number, number] {
  return [Math.max(0, Math.ceil((lo - origin) / g.t + 0.5)), Math.min(g.side - 1, Math.floor((hi - origin) / g.t + 0.5))];
}

/**
 * Las intersecciones (`stride` 2: centro y medio largo) o los pasos cebra (1) de una calle que pueden ser lo más
 * cercano a algún punto entre `from` y `to`: los demás quedan más lejos que el peor caso de otro.
 */
function eventsNear(events: readonly number[], stride: 1 | 2, from: number, to: number): Float64Array {
  let worst = Infinity;
  for (let e = 0; e < events.length; e += stride) worst = Math.min(worst, Math.max(events[e] - from, to - events[e]) - (stride === 2 ? events[e + 1] : 0));
  const kept: number[] = [];
  for (let e = 0; e < events.length; e += stride) {
    if (Math.max(from - events[e], events[e] - to, 0) - (stride === 2 ? events[e + 1] : 0) > worst + 1e-6) continue;
    for (let k = 0; k < stride; k++) kept.push(events[e + k]);
  }
  return Float64Array.from(kept);
}

/** Barrios, desgaste y dónde sube la vereda: llegan una vez, antes que el primer pedido. */
export interface WorkerSetup extends WearSetup {
  raise: RaiseConfig;
  flat: FlatAreas;
  clutter: ClutterConfig;
  /** Bordillos pintados y franjas de grava de los parterres. */
  verge: VergeConfig;
}

const _section = new Float32Array(6);
const scratch = new Scratch(3000);
/** Lo que se suma al largo del vector de la posición a lo largo (1): se llega a un cruce del que se puede seguir derecho, y es media avenida (de una mano y sin vereda a su izquierda: va el parterre). */
const ONWARD = 1;
const DIVIDED = 2;
/** Hasta dónde (m) después de un paso cebra puede estar el cruce que lo tiene. */
const CROSSING_REACH = 30;
/** A qué distancia (m) del centro de un cruce se mide cuánto miden sus calles. */
const GRID_LOOK = 9;
/** Con cuánto (m) gana la avenida al carril del bus que va con ella el suelo que les sigue a los dos. */
const LENT_TIE = 0.05;
/** Donde al bus no le queda su ancho no van sus bloques ni su raya: lo que hay ahí mide como si estuviera a esto (m) del borde de la avenida, por dentro, y el shader no ve calzada más allá. */
const UNPARTED = 0.2;
/** Hasta dónde llega el marco de una cancha fuera de ella (texeles). */
const PITCH_REACH = 2.5;

let wearSetup: (WorkerSetup & { find: ReturnType<typeof districtFinder> }) | null = null;

function rasterize({ r: roads, a: areas, p: parks = [], f: pitches = [], g: lawns = [], c: lit, m: moved }: ChunkData, req: RoadRequest): { data: Uint16Array<ArrayBuffer>[]; floor: FloorField; raise: RaiseField; spots: Float32Array } {
  const { texel, influence, period, laneCodeStride, eventFar } = req.raster;
  const cells = Math.round(req.size / texel);
  const g: Grid = { x0: req.x0, z0: req.z0, t: req.size / cells, side: cells + 2 };
  const count = g.side * g.side;
  scratch.start();
  const surface = scratch.take(Float32Array, count * 4, influence);
  const ownKey = scratch.take(Float32Array, count, Infinity);
  const sidewalk = scratch.take(Float32Array, count);
  const across = scratch.take(Float32Array, count);
  const along = scratch.take(Float32Array, count);
  /** 0 = de ninguna calle; si no, 1 más ONWARD y DIVIDED. */
  const owned = scratch.take(Uint8Array, count);
  const lanes = scratch.take(Float32Array, count);
  /** De qué calle es cada texel (su fila) y hacia dónde va ahí. */
  const owner = scratch.take(Float32Array, count, -1);
  const bearing = scratch.take(Float32Array, count);
  const junction = scratch.take(Float32Array, count, eventFar);
  const crossing = scratch.take(Float32Array, count, eventFar);
  const tone = scratch.take(Float32Array, count, 1);
  const wear = scratch.take(Float32Array, count);
  // Lo mismo, solo con las calles de carros: de ahí sale la vereda levantada.
  const curb = scratch.take(Float32Array, count, influence);
  const curbWalk = scratch.take(Float32Array, count);
  // Ancho de la vereda que cubre el texel, sea o no de la calle más cercana (el parterre entre dos calzadas).
  const strip = scratch.take(Float32Array, count);
  const curbStrip = scratch.take(Float32Array, count);
  const curbCrossing = scratch.take(Float32Array, count, eventFar);
  const corners = new Corners(count, scratch);
  /** Donde la calle más cercana es una recién hecha. */
  const curbFresh = scratch.take(Uint8Array, count);
  /** Donde el adoquín de la calle más cercana es el hexagonal de su estacionamiento. */
  const hexed = scratch.take(Uint8Array, count);
  // En una avenida recién hecha, la distancia a sus calzadas y a sus retornos por separado: de ahí sale la nariz del parterre.
  let nose: { r: number; main: Float32Array; turn: Float32Array } | null = null;
  const state = scratch.take(Float32Array, count * 4);
  for (let o = 0; o < count * 4; o += 4) {
    state[o] = pieceValue(0);
    state[o + 1] = WEAR_REACH;
    state[o + 2] = state[o + 3] = NO_COVER;
  }
  /** Código de la pieza de suelo que ve la calle dueña al borde de cada vereda (−1 = nadie lo dice). */
  const seen = scratch.take(Int8Array, count, -1);

  const raise = wearSetup?.raise;
  // La prioridad pesa más que cualquier profundidad dentro de la calzada.
  let deepest = 0;
  for (const road of roads) deepest = Math.max(deepest, road[1] + Math.max(road[12] ?? 0, road[13] ?? 0));
  const priorityWeight = 2 * (deepest + influence);

  const looks = roads.map((road) => wearSetup && new StreetWear(wearSetup.config, wearSetup.find, road.slice(0, 8) as number[], road[1], road[8], road[9]));
  const arms = roads.map(
    (road, k): Arm => ({
      priority: road[0],
      half: road[1] + Math.max(road[12] ?? 0, road[13] ?? 0),
      xz: road[8],
      s: road[9],
      boxes: [...road[10]],
      crossings: [...road[11]],
      zebra: looks[k]?.zebra ?? 0,
      grid: looks[k]?.grid ?? 0,
      oneway: !!road[6],
    }),
  );
  if (wearSetup) paintCorners(arms, wearSetup.config.zebra, req.crossing, lit, moved);
  const ends = goesOn(arms, wearSetup?.config.zebra.minPriority ?? 0);
  if (wearSetup) cutBy(arms).forEach((cuts, k) => looks[k]?.clear(cuts));

  /** Cuánto se aparta un sendero en un texel que ya es de una calle: calzada o vereda (negativo = no lo es). Si va a lo largo de ella, cuenta también lo que se le sale por detrás. */
  const onStreet = (p: number, dx: number, dz: number, half: number): number => {
    const d = curb[p];
    if (d <= 0) return -d;
    const walk = Math.max(curbWalk[p], curbStrip[p]);
    if (walk <= 0) return -1;
    const [gx, gz] = [curb[p + 1] - curb[p - 1], curb[p + g.side] - curb[p - g.side]];
    const beside = Math.abs(gx * dx + gz * dz) < 0.5 * hypot(gx, gz);
    return Math.min(d, walk + (beside ? 2 * half : 0) - d);
  };
  // El carril de la Metrovía se mide desde su avenida: así llevan entre los dos su raya, sus pasos cebra y sus bloques.
  const busRoads = roads.map(
    ([priority, half, left, right, , lanes, oneway, , xz, s, , , parkLeft = 0], n): BusRoad => ({
      priority, half, lanes, oneway: !!oneway, walks: [left, right], xz, s,
      left: (at) => (req.fit && tileSection(req.fit, n, at, _section) ? _section[0] + _section[2] : half + parkLeft),
    }),
  );
  const buses: (BusLane | null)[] = wearSetup ? busLanes(busRoads, wearSetup.config.busLane) : [];
  const past = wearSetup?.config.busLane.past ?? 0;
  const busRoom = wearSetup?.clutter.spots.block.room ?? 0;
  // Los senderos van al final: los que van por una vereda o cruzan una calzada no se pintan encima.
  const minPriority = raise?.minPriority ?? 0;
  const order = [...roads.keys()].sort((a, b) => Number(roads[a][0] < minPriority) - Number(roads[b][0] < minPriority));
  for (const n of order) {
    const road = roads[n];
    const { boxes, crossings } = arms[n];
    const look = looks[n];
    const [prio, hw, swLeft, swRight, mat, laneCount, oneway, roadTone, xz, s, , , parkLeft = 0, parkRight = 0] = road;
    let reach = hw + Math.max(parkLeft, parkRight) + Math.max(swLeft, swRight) + influence;
    const fitted = req.fit && req.fit.rows[n * TILE_ROW] >= 0 ? req.fit : null;
    const m = _section;
    for (let at = s[0]; fitted && at <= s[s.length - 1] + fitted.step; at += fitted.step) {
      tileSection(fitted, n, at, m);
      reach = Math.max(reach, m[0] + m[2] + m[4] + influence, m[1] + m[3] + m[5] + influence);
    }
    const fresh = look?.fresh;
    if (fresh) nose ??= { r: fresh.corner, main: scratch.take(Float32Array, count, influence), turn: scratch.take(Float32Array, count, influence) };
    const edge = fresh && nose ? (prio >= fresh.mainPriority ? nose.main : nose.turn) : null;
    const channel = (look?.stone && prio > 1) || look?.paved ? req.stoneChannel : look?.slabs ? req.slabChannel : req.channelOf[mat];
    // Con adoquín a los lados, la calzada va primero (se dibuja encima) y él llena hasta el bordillo.
    const pavers = look?.pavers && channel < req.stoneChannel ? look.pavers : null;
    const inner = pavers?.asphalt ? 0 : channel;
    const round = raise && prio >= raise.minPriority ? cornerRadius(raise.corner, prio) : 0;
    // Las líneas van en la calzada de circulación (sin el estacionamiento).
    // De su lado de adentro la avenida manda un poco más allá de su calzada: sus líneas no se cortan donde empieza un retorno, que no lleva marcas.
    const bus = buses[n];
    const nosed = fresh && edge === nose?.main ? fresh.hold : 0;
    const hold = Math.max(nosed, bus?.most ?? 0);
    const code = laneCount > 0 && !pavers?.plain && (!edge || edge === nose?.main) ? (oneway ? -1 : 1) * (laneCount * laneCodeStride + (2 * hw) / laneCount) : 0;
    const drives = !!raise && prio >= raise.minPriority;
    const known = 1 + (oneway && (swLeft <= 0 || bus) ? DIVIDED : 0);
    const [first, last] = [s[0], s[s.length - 1]];
    const nearly = reach * reach * (1 - 1e-9);
    for (let k = 0; k + 1 < s.length; k++) {
      const ax = xz[k * 2];
      const az = xz[k * 2 + 1];
      const ex = xz[k * 2 + 2] - ax;
      const ez = xz[k * 2 + 3] - az;
      const len2 = ex * ex + ez * ez;
      if (len2 <= 0) continue;
      const len = Math.sqrt(len2);
      const axis = hypot(ex, ez) || 1;
      const heading = Math.atan2(ez, ex);
      // Lo más que llegan aquí la calzada desde su eje y su vereda: con eso se salta lo que esta calle ya no cambia.
      if (fitted) widest(fitted, n, s[k], s[k + 1], m);
      const far = fitted ? Math.max(m[0], m[1]) : hw + Math.max(parkLeft, parkRight);
      const most = fitted ? m[2] : Math.max(swLeft, swRight);
      const stripTo = fresh ? Math.max(most, g.t * 1.5) : most;
      const least = Math.max(hold, round, 0);
      const [near, far1] = [Math.min(s[k], s[k + 1]), Math.max(s[k], s[k + 1])];
      const boxesHere = eventsNear(boxes, 2, near, far1);
      const crossingsHere = eventsNear(crossings, 1, near, far1);
      look?.focus(near, far1);
      const [i0, i1] = span(Math.min(ax, ax + ex) - reach, Math.max(ax, ax + ex) + reach, g.x0, g);
      const [j0, j1] = span(Math.min(az, az + ez) - reach, Math.max(az, az + ez) + reach, g.z0, g);
      for (let j = j0; j <= j1; j++) {
        const rz = g.z0 + (j - 0.5) * g.t - az;
        const along0 = rz * ez;
        // De la fila, solo lo que queda a menos de `reach` del eje (con un texel de sobra).
        const mid = ((ex * rz) / ez + ax - g.x0) / g.t + 0.5;
        const half = (reach * len) / Math.abs(ez) / g.t + 1;
        const from = mid - half > i0 ? Math.ceil(mid - half) : i0;
        const to = mid + half < i1 ? Math.floor(mid + half) : i1;
        for (let i = from; i <= to; i++) {
          const rx = g.x0 + (i - 0.5) * g.t - ax;
          const dot = rx * ex + along0;
          const u = Math.min(1, Math.max(0, dot / len2));
          const [qx, qz] = [rx - u * ex, rz - u * ez];
          const dist2 = qx * qx + qz * qz;
          if (dist2 > nearly && hypot(qx, qz) > reach) continue;
          const p = j * g.side + i;
          // Al borde no puede haber menos que esto. Si ya nadie gana nada con esta calle, ni se mide (la mayoría de las veces).
          const low = Math.sqrt(dist2) - far - 1e-5;
          if (
            low >= ownKey[p] && low >= least && low >= surface[p * 4 + (pavers ? req.stoneChannel : channel)] && (!pavers || low >= surface[p * 4 + inner]) && (!drives || low >= curb[p]) && (!edge || low >= edge[p]) &&
            (low > stripTo || (strip[p] >= most && (!drives || curbStrip[p] >= (fresh ? 1 : most))))
          ) continue;
          // x = este, z = sur: con la vía hacia el este, la izquierda (norte) da distancia negativa.
          const cross = ex * rz - ez * rx;
          let side = cross / len;
          const at = s[k] + u * (s[k + 1] - s[k]);
          let own: number;
          let sd: number;
          if (fitted) {
            tileSection(fitted, n, at, m);
            sd = edgeAt(cross, dot, axis, u, m[0] + m[2], m[1] + m[3]);
            own = m[4 + lastSide];
            // Las líneas van desde el medio de la calzada que quedó.
            side -= (m[1] - m[0]) / 2;
          } else {
            sd = edgeAt(cross, dot, axis, u, hw + parkLeft, hw + parkRight);
            own = lastSide ? swRight : swLeft;
          }
          if (!drives && !look?.paved && sd < influence) {
            const free = onStreet(p, ex / len, ez / len, hw);
            if (free >= 0) {
              surface[p * 4 + channel] = Math.min(surface[p * 4 + channel], Math.max(sd, free));
              continue;
            }
          }
          // El adoquín solo llega hasta donde hay estacionamiento de ese lado.
          const beside = pavers ? (fitted ? m[2 + lastSide] : lastSide ? parkRight : parkLeft) : 0;
          if (sd + beside < surface[p * 4 + inner]) surface[p * 4 + inner] = sd + beside;
          if (beside > 0) {
            if (sd < surface[p * 4 + req.stoneChannel]) surface[p * 4 + req.stoneChannel] = sd;
            hexed[p] = 1;
          }
          if (edge && sd < edge[p]) edge[p] = sd;
          // Una franja más angosta que el texel no se leería: la recién hecha se anota también al otro lado.
          if (own > 0 && sd > -g.t * 1.5 && sd <= (fresh ? Math.max(own, g.t * 1.5) : own)) {
            strip[p] = Math.max(strip[p], own);
            if (drives) curbStrip[p] = Math.max(curbStrip[p], fresh ? 1 : own);
          }
          if (sd < round) corners.add(p, sd, ex, ez, rx, rz, u, (fitted ? m[1] + m[3] - m[0] - m[2] : parkRight - parkLeft) / 2, round);
          if (sd < curb[p] && drives) {
            curb[p] = sd;
            curbWalk[p] = fresh && own > 0 ? 1 : own;
            curbFresh[p] = fresh ? 1 : 0;
            let cd = eventFar;
            for (let c = 0; c < crossingsHere.length; c++) cd = Math.min(cd, Math.abs(at - crossingsHere[c]));
            curbCrossing[p] = cd;
          }
          const busTo = bus && side < 0 && sd > 0 ? busEdge(bus, at) : 0;
          const held = side < 0 && sd < Math.max(nosed, busTo);
          // En el carril del bus y en lo que le sigue, esta calle solo pone las medidas: la vereda es de lo que hay ahí.
          const lent = sd < busTo + past && busTo > 0;
          // Pasado el carril manda la calle más cercana, y entre los dos la avenida.
          const key = sd < 0 || held ? sd - prio * priorityWeight : lent ? sd - busTo - LENT_TIE : sd;
          if (key >= ownKey[p]) continue;
          ownKey[p] = key;
          sidewalk[p] = lent ? 0 : own;
          across[p] = lent && !busFits(bus!, at, busRoom) ? UNPARTED - (fitted ? (m[0] + m[1]) / 2 : hw) : side;
          along[p] = at;
          lanes[p] = fitted && code ? Math.sign(code) * (laneCount * laneCodeStride + (m[0] + m[1]) / laneCount) : code;
          tone[p] = look ? roadTone * look.tone : roadTone;
          if (req.fit && !lent && sd > 0.6 && sd < 3.5) seen[p] = tilePiece(req.fit, n, at, lastSide);
          if (look) {
            wear[p] = look.wear;
            state[p * 4 + 1] = sd > 1 && !lent ? look.behind : look.patchAt(at, side);
            look.coverAt(at, side, state, p * 4 + 2);
          }
          let jd = eventFar;
          for (let b = 0; b < boxesHere.length; b += 2) jd = Math.min(jd, Math.abs(at - boxesHere[b]) - boxesHere[b + 1]);
          // Del lado del parterre no hay rejillas, y las líneas de la avenida siguen de largo en cada boca.
          if (fresh && (edge === nose?.turn || side < -fresh.drains * hw)) state[p * 4 + 2] = state[p * 4 + 3] = NO_COVER;
          junction[p] = edge ? eventFar : jd;
          let cd = eventFar;
          let next = at;
          if (!edge || edge === nose?.main) {
            for (let c = 0; c < crossingsHere.length; c++) {
              const d = Math.abs(at - crossingsHere[c]);
              if (d < cd) [cd, next] = [d, crossingsHere[c]];
            }
          }
          crossing[p] = cd;
          const onward = at < next ? ends[n][1] || last - next > CROSSING_REACH : at > next && (ends[n][0] || next - first > CROSSING_REACH);
          owned[p] = known + (onward ? ONWARD : 0);
          owner[p] = n;
          bearing[p] = heading;
        }
      }
    }
  }

  for (let p = 0; p < count; p++) {
    sidewalk[p] = Math.max(sidewalk[p], strip[p]);
    curbWalk[p] = Math.max(curbWalk[p], curbStrip[p]);
  }

  corners.round((p, d) => {
    curb[p] = Math.min(curb[p], d);
    let top = 0;
    for (let c = 1; c < 4; c++) if (surface[p * 4 + c] < surface[p * 4 + top]) top = c;
    // Entre dos calles de distinto material, junto al borde van las dos, la otra por debajo: el shader lee cada material por su lado.
    for (let c = top; c < 4; c++) if (c === top || (d > -g.t && surface[p * 4 + c] < influence)) surface[p * 4 + c] = Math.min(surface[p * 4 + c], d);
  });
  if (nose) {
    const { r, main, turn } = nose;
    for (let p = 0; p < count; p++) {
      if (main[p] >= r || turn[p] >= r) continue;
      const sd = r - Math.hypot(r - main[p], r - turn[p]);
      curb[p] = Math.min(curb[p], sd);
      surface[p * 4] = Math.min(surface[p * 4], sd);
    }
  }

  const middle = (n: number, at: number): number => (req.fit && tileSection(req.fit, n, at, _section) ? (_section[1] - _section[0]) / 2 : 0);
  straightZebras({ curb, owner, bearing, across, along, crossing, ramp: curbCrossing }, arms.map(({ xz, s, crossings, half }, n) => ({ xz, s, crossings, half, shift: (at) => middle(n, at) })), g, eventFar);

  // Un parterre angosto se ensancha hasta donde la textura lo dibuja entero; su raya amarilla se corre con él.
  const medians = wearSetup?.config.median;
  const single = roads.map((road, n) => !!road[6] && road[0] >= minPriority && !looks[n]?.fresh);
  // La que lleva el parterre anotado como vereda de su izquierda también es media avenida: ahí la raya del bordillo es amarilla.
  const wholes = withBuses(owner, across, buses);
  const halved = medians ? halfAvenues({ curb, owner: wholes, bearing, across }, single, medians, g.side, g.t) : [];
  if (halved.includes(true)) for (let p = 0; p < count; p++) if (owned[p] && owned[p] < 1 + DIVIDED && halved[owner[p]]) owned[p] += DIVIDED;
  const median = medians ? narrowMedians({ curb, owner: wholes, bearing, across }, single, medians, g.side, g.t) : new Float32Array(count);
  for (let p = 0; p < count; p++) {
    if (!median[p]) continue;
    across[p] += Math.sign(across[p]) * shiftAt(curb[p], median[p]);
    for (let o = p * 4; o < p * 4 + 4; o++) if (surface[o] < influence) surface[o] += median[p];
    curb[p] += median[p];
  }

  // El de cualquier ancho sube con su bordillo, como en todas las fotos: su avenida no le sabe ninguna vereda.
  const [slow, fast] = medians?.island.priority ?? [0, 0];
  const divided = roads.map(([prio, , swLeft, , , , oneway], n) => !!oneway && swLeft <= 0 && prio >= slow && prio <= fast && !looks[n]?.fresh);
  const island = medians ? betweenHalves({ curb, owner: wholes, bearing, across }, divided, roads.map(([prio]) => prio < minPriority), medians, g.side, g.t) : new Uint8Array(count);

  if (req.fit) fillPieces(seen, curb, curbWalk, sidewalk, surface, state, median, island, medians, g);

  for (const [mat, ...rings] of areas) {
    fillArea(rings, req.channelOf[mat], surface, influence, g);
    // Un patio de asfalto se maneja: queda al nivel de la calle.
    if (req.channelOf[mat] === 0) fillArea(rings, 0, curb, influence, g, 1);
  }

  // Parques en el canal 0; canchas en el 1, y cada texel (también el borde de `influence`
  // alrededor) guarda el código y el marco de la cancha más cercana para dibujar sus líneas.
  const ground = scratch.take(Float32Array, count * 4);
  const frame = state;
  for (let p = 0; p < count; p++) {
    ground[p * 4] = influence;
    ground[p * 4 + 1] = influence;
    ground[p * 4 + 3] = wear[p];
  }
  for (const rings of parks) fillArea(rings, 0, ground, influence, g);
  // Un parque llega hasta su vereda: ahí no se pavimenta.
  for (let p = 0; p < count; p++) if (ground[p * 4] < g.t) state[p * 4 + 1] = Math.min(state[p * 4 + 1], WEAR_REACH);
  for (const rings of lawns) {
    const d = areaDistance(rings, influence, g);
    if (!d) continue;
    for (let j = 0; j < d.h; j++) for (let i = 0; i < d.w; i++) if (d.sd[j * d.w + i] < 0) state[((j + d.j0) * g.side + i + d.i0) * 4] = PARK_LAWN;
  }
  const courts = pitches.map((pitch) => pitch.slice(2, 8) as unknown as Court);
  const court = new Uint16Array(pitches.length > 1 ? count : 0);
  for (const [n, [sport, kind, ...shape]] of pitches.entries()) {
    const rings = shape.slice(6) as number[][];
    const d = areaDistance(rings, influence, g);
    if (!d) continue;
    const [cx, cz, ax, az, hl, hw] = courtLines(courts[n], rings[0]);
    for (let j = 0; j < d.h; j++) {
      const rz = g.z0 + (j + d.j0 - 0.5) * g.t - cz;
      for (let i = 0; i < d.w; i++) {
        const sd = d.sd[j * d.w + i];
        const p = (j + d.j0) * g.side + i + d.i0;
        if (sd >= ground[p * 4 + 1] || sd > PITCH_REACH * g.t) continue;
        const rx = g.x0 + (i + d.i0 - 0.5) * g.t - cx;
        ground[p * 4 + 1] = sd;
        ground[p * 4 + 2] = sport * PITCH_CODE_STRIDE + kind;
        court[p] = n + 1;
        // En el borde sigue el estado del suelo: mezclado con el marco, se leería como otro piso.
        if (sd > (PITCH_REACH - 1) * g.t) continue;
        frame[p * 4] = rx * ax + rz * az;
        frame[p * 4 + 1] = rz * ax - rx * az;
        frame[p * 4 + 2] = hl;
        frame[p * 4 + 3] = hw;
      }
    }
  }
  markCourtSeams(court, ground, g.side);
  joinCourts(courts, ground, g);
  paveBetween(courts.filter((_, n) => hardCourt(pitches[n][0], pitches[n][1])), ground, g);

  if (wearSetup) {
    // En el cruce mismo el ajuste no manda: el ancho de cada calle se mira antes y después de él.
    const sides = (road: Arm, at: number): [number, number] => {
      const n = arms.indexOf(road);
      const found = [at - GRID_LOOK, at + GRID_LOOK].filter((q) => req.fit && q > road.s[0] && q < road.s[road.s.length - 1] && tileSection(req.fit, n, q, _section)).map((q) => {
        tileSection(req.fit!, n, q, _section);
        return [_section[0] + _section[2], _section[1] + _section[3]];
      });
      if (!found.length) return [road.half, road.half];
      return [0, 1].map((k) => found.reduce((sum, w) => sum + w[k], 0) / found.length) as [number, number];
    };
    markGrids(crossGrids(arms, wearSetup.config.grid, lit ?? [], sides, req.crossing), state, curb, g);
  }

  if (wearSetup) paintVerge(wearSetup.verge, ground, 2, (p) => ground[p * 4 + 1] >= influence, [g.x0, g.z0], g.t, g.side);

  // El adoquín hexagonal se avisa en el último canal (tierra), con una distancia que ahí no puede haber.
  for (let p = 0; p < count; p++) if (hexed[p] && surface[p * 4 + 3] >= influence) surface[p * 4 + 3] = influence + HEXED;
  const t0 = halves(surface, req.spare);
  const t3 = halves(ground, req.spare);
  const t4 = halves(frame, req.spare);
  const pair = scratch.take(Float32Array, count * 4);
  const turn = (2 * Math.PI) / period;
  for (let p = 0; p < count; p++) {
    const o = p * 4;
    pair[o] = sidewalk[p];
    pair[o + 1] = across[p];
    if (!owned[p]) continue;
    // Solo importa el ángulo: el largo lleva lo que se sabe de la calzada.
    pair[o + 2] = Math.sin(along[p] * turn) * owned[p];
    pair[o + 3] = Math.cos(along[p] * turn) * owned[p];
  }
  const t1 = halves(pair, req.spare);
  for (let p = 0; p < count; p++) {
    const o = p * 4;
    pair[o] = lanes[p];
    pair[o + 1] = junction[p];
    pair[o + 2] = crossing[p];
    pair[o + 3] = tone[p];
  }
  const t2 = halves(pair, req.spare);
  const floor: FloorField = { kind: new Uint8Array(count), edge: new Uint16Array(count), walk: new Uint16Array(count), crossing: new Uint16Array(count), junction: new Uint16Array(count) };
  for (let p = 0; p < count; p++) {
    const o = p * 4;
    let nearest = o;
    let inside = -1;
    for (let c = 3; c >= 0; c--) {
      if (surface[o + c] <= surface[nearest]) nearest = o + c;
      if (surface[o + c] < 0) inside = c;
    }
    floor.kind[p] = inside >= 0 ? inside : surface[nearest] <= sidewalk[p] ? 4 : ground[o + 1] < 0 ? 5 : ground[o] < 0 ? 6 : 7;
    floor.edge[p] = t0[nearest];
    floor.walk[p] = t1[o];
    floor.crossing[p] = t2[o + 2];
    floor.junction[p] = t2[o + 1];
  }
  // Donde se juntan las veredas de dos calles es una esquina aunque los datos no traigan el cruce: el shader pone ahí una sola cuadrícula.
  if (wearSetup) {
    const ground = scratch.take(Uint8Array, count);
    // También el primer texel de la calzada, para que la mezcla entre texeles no la corte en el bordillo; donde hay paso cebra no, que ya es esquina.
    for (let p = 0; p < count; p++) ground[p] = floor.kind[p] === 4 && owned[p] ? 2 : floor.kind[p] > 3 || (curb[p] > -1.5 * g.t && crossing[p] > 12) ? 1 : 0;
    const { reach, known } = wearSetup.config.seam;
    const touched = seams(owner, bearing, ground, junction, g.side, g.t, reach, known);
    halves(Float32Array.from(touched, (p) => junction[p])).forEach((v, k) => (t2[touched[k] * 4 + 1] = v));
  }
  const spots = sidewalkSpots(roads, arms, looks, surface, ground, g, req);
  for (const [n, bus] of buses.entries()) {
    if (!bus || !wearSetup) continue;
    const { block } = wearSetup.clutter.spots;
    const clear = (x: number, z: number): boolean => {
      const p = Math.round((z - g.z0) / g.t + 0.5) * g.side + Math.round((x - g.x0) / g.t + 0.5);
      return x >= req.x0 && z >= req.z0 && x < req.x0 + req.size && z < req.z0 + req.size && owner[p] === n && curb[p] < 0 && junction[p] > block.corner && crossing[p] > block.crossing;
    };
    busBlocks(busRoads[n], bus, looks[n]?.seed ?? n, block, clear, (...at) => spots.push(CLUTTER.indexOf('block'), ...at));
  }
  return { data: t4.some((v) => v !== 0) ? [t0, t1, t2, t3, t4] : [t0, t1, t2, t3], floor, raise: raiseField(curb, curbWalk, curbCrossing, curbFresh, median, influence, g, req), spots: new Float32Array(spots) };
}

/**
 * Entre dos calzadas (m, de lado a lado): lo más angosto que `any` se cierra (a la resolución de
 * las texturas saldría festoneado), y una franja sin vereda ni pasto, si no llega a `bare`.
 */
const SLIVER = { any: 1.6, bare: 5 };
/** Lo hondo que queda un texel cerrado (m): lo bastante para que al mezclarse con los de al lado no asome el suelo. */
const CLOSED = 1;

/** La mayor distancia al borde (o lo que se le dé) a `reach` texeles o menos de `p` (deja de buscar al llegar a `enough`): lo ancho que es el lugar. */
function widthAt(curb: Float32Array, p: number, reach: number, side: number, enough: number): number {
  const count = curb.length;
  let most = curb[p];
  const rows = p >= reach * side && p < count - reach * side ? reach : 0;
  for (let r = -rows; r <= rows; r++) {
    const q = p + r * side;
    const cols = q >= reach && q < count - reach ? reach : 0;
    for (let c = q - cols; c <= q + cols; c++) if (curb[c] > most) most = curb[c];
    if (most >= enough) return most;
  }
  return most;
}

/** Cierra un texel entre dos calzadas con lo que tenga a `near` o menos: si son de distinto material, el primero en dibujarse queda hasta su borde y el otro lo llena. */
function closeOver(surface: Float32Array, curb: Float32Array, p: number, near: number): void {
  const at = p * 4;
  const reach = Math.max(near, Math.min(surface[at], surface[at + 1], surface[at + 2], surface[at + 3]));
  let first = -1;
  let filled = false;
  for (let o = at; o < at + 4; o++) {
    if (surface[o] > reach) continue;
    if (first < 0) first = o;
    else {
      surface[o] = -CLOSED;
      filled = true;
    }
  }
  if (!filled) surface[first] = -CLOSED;
  curb[p] = -CLOSED;
}

/**
 * Junto al borde de una calzada, la de otro material que empieza a `near` o menos sigue por debajo, sin pasar de ese borde:
 * al mezclarse un texel de cada una asomaba una rendija de suelo en medio de la calle.
 */
function underlay(surface: Float32Array, curb: Float32Array, near: number, g: Grid): void {
  for (let p = 0; p < curb.length; p++) {
    if (curb[p] > 0 || curb[p] < -1.5 * g.t) continue;
    let on = false;
    for (let o = p * 4; o < p * 4 + 4; o++) {
      if (on && surface[o] > 0 && surface[o] < near) surface[o] = curb[p];
      on ||= surface[o] <= 0;
    }
  }
}

/**
 * Cada pieza de suelo entre calzadas, de un solo material: las calles de alrededor traen su código (`seen`)
 * y aquí se reparte a toda la pieza, también un par de texeles hacia la calzada para que el filtrado del
 * borde lea lo mismo.
 */
function fillPieces(seen: Int8Array, curb: Float32Array, walk: Float32Array, sidewalk: Float32Array, surface: Float32Array, state: Float32Array, median: Float32Array, island: Uint8Array, medians: MedianConfig | undefined, g: Grid): void {
  const { side } = g;
  const count = seen.length;
  const code = new Int8Array(count).fill(-1);
  const done = new Uint8Array(count);
  const stack = new Int32Array(count);
  const votes = new Int32Array(32);
  const near = SLIVER.bare / 2 + g.t;
  for (let seed = 0; seed < count; seed++) {
    if (done[seed] || curb[seed] <= 0) continue;
    votes.fill(0);
    let [read, size, wide, walked, kept, between] = [0, 0, 0, 0, 0, 0];
    stack[size++] = seed;
    done[seed] = 1;
    while (read < size) {
      const p = stack[read++];
      if (seen[p] >= 0) votes[seen[p]]++;
      wide = Math.max(wide, curb[p]);
      walked = Math.max(walked, walk[p]);
      if (median[p]) kept++;
      between += island[p];
      const i = p % side;
      if (i > 0 && !done[p - 1] && curb[p - 1] > 0) done[(stack[size++] = p - 1)] = 1;
      if (i < side - 1 && !done[p + 1] && curb[p + 1] > 0) done[(stack[size++] = p + 1)] = 1;
      if (p >= side && !done[p - side] && curb[p - side] > 0) done[(stack[size++] = p - side)] = 1;
      if (p < count - side && !done[p + side] && curb[p + side] > 0) done[(stack[size++] = p + side)] = 1;
    }
    let best = -1;
    for (let c = 0; c < votes.length; c++) if (votes[c] > (best < 0 ? 0 : votes[best])) best = c;
    if (!kept && (wide < SLIVER.any / 2 || (wide < SLIVER.bare / 2 && walked < 0.3 && (best < 0 || groundOf(best) !== GROUND.grass)))) {
      for (let k = 0; k < size; k++) closeOver(surface, curb, stack[k], near);
      continue;
    }
    // Las puntas junto a un retorno no tienen enfrente la otra calzada, pero son del mismo parterre.
    if (medians && between >= medians.island.share * size) for (let k = 0; k < size; k++) island[stack[k]] = 1;
    const known = best < 0 ? (wide < 4 ? NARROW | GROUND.cement : GROUND.photo) : best;
    const paved = groundOf(known) === GROUND.cement && !(known & NARROW);
    // En un barrio sin retiros la vereda sigue por toda la pieza, no solo hasta donde llega su calle.
    let built = 0;
    for (let k = 0; k < size && !built; k++) if (state[stack[k] * 4 + 1] > WEAR_REACH + 1) built = 1;
    for (let k = 0; k < size; k++) {
      const p = stack[k];
      code[p] = known;
      if (!built) continue;
      if (!paved) state[p * 4 + 1] = Math.min(state[p * 4 + 1], WEAR_REACH);
      else if (curb[p] > 1) {
        state[p * 4 + 1] = WEAR_REACH + 2;
        if (known & TILED || sidewalk[p] > 0) sidewalk[p] = Math.max(sidewalk[p], 1);
      }
    }
  }
  // La punta de un parterre que se va cerrando: se corta donde ya no llega al ancho.
  for (let p = 0; p < count; p++) {
    if (median[p] || curb[p] <= 0 || curb[p] >= SLIVER.any / 2 || widthAt(curb, p, 3, side, SLIVER.any / 2) >= SLIVER.any / 2) continue;
    closeOver(surface, curb, p, near);
  }
  underlay(surface, curb, near, g);
  for (let ring = 0; ring < 2; ring++) {
    const from = code.slice();
    const isle = island.slice();
    for (let p = 0; p < count; p++) {
      if (from[p] >= 0) continue;
      const i = p % side;
      code[p] = Math.max(i > 0 ? from[p - 1] : -1, i < side - 1 ? from[p + 1] : -1, p >= side ? from[p - side] : -1, p < count - side ? from[p + side] : -1);
      if (curb[p] <= 0) island[p] = Math.max(i > 0 ? isle[p - 1] : 0, i < side - 1 ? isle[p + 1] : 0, p >= side ? isle[p - side] : 0, p < count - side ? isle[p + side] : 0);
    }
  }
  const paths = sidewalk.slice();
  for (let p = 0; p < count; p++) {
    if (code[p] < 0) continue;
    state[p * 4] = pieceValue(code[p]);
    if (medians && island[p] && !median[p]) {
      sidewalk[p] = Math.max(paths[p], medians.island.curb);
      walk[p] = 1;
    }
    if (!median[p] || !medians) continue;
    // Con vereda de cualquiera de sus lados, el que se ensanchó va entero de cemento. El que ya tenía su ancho la conserva donde está.
    const walked = median[p] > 0.01 && widthAt(paths, p, 2, side, 0.6) >= 0.6;
    sidewalk[p] = walked ? medians.walk[GROUND.cement] : Math.max(medians.walk[groundOf(code[p])], median[p] > 0.01 ? 0 : paths[p]);
    walk[p] = 1;
  }
}

/** Lo que va en las veredas de este tramo, fuera de cualquier calzada, parque o cancha. */
function sidewalkSpots(roads: RawRoad[], arms: Arm[], looks: (StreetWear | null)[], surface: Float32Array, ground: Float32Array, g: Grid, req: RoadRequest): number[] {
  const out: number[] = [];
  if (!wearSetup) return out;
  const free = (x: number, z: number): boolean => {
    if (x < req.x0 || z < req.z0 || x >= req.x0 + req.size || z >= req.z0 + req.size) return false;
    const o = (Math.round((z - g.z0) / g.t + 0.5) * g.side + Math.round((x - g.x0) / g.t + 0.5)) * 4;
    return Math.min(surface[o], surface[o + 1], surface[o + 2], surface[o + 3]) > 0.1 && ground[o] > 0 && ground[o + 1] > 1;
  };
  for (const [n, road] of roads.entries()) {
    const [priority, hw, left, right, , , , , xz, s, , , parkLeft = 0, parkRight = 0] = road;
    const spot: ClutterRoad = {
      priority, xz, s,
      edge: (at, side) => {
        if (!req.fit || !tileSection(req.fit, n, at, _section)) return side ? [hw + parkRight, right] : [hw + parkLeft, left];
        return [_section[side] + _section[2 + side], _section[4 + side]];
      },
      boxes: arms[n].boxes, crossings: arms[n].crossings, seed: looks[n]?.seed ?? n,
    };
    clutterSpots(spot, wearSetup.clutter, wearSetup.find, free, out);
  }
  return out;
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Hasta cuánto adentro de un suelo a ras sigue subiendo la vereda (m): sus texels no caen justo en el borde. */
const FLUSH = 3.7;

/** Cuánto sube el suelo en cada texel: la vereda y la manzana detrás, con rebaje en los cruces peatonales. */
function raiseField(curb: Float32Array, walk: Float32Array, crossing: Float32Array, fresh: Uint8Array, median: Float32Array, influence: number, g: Grid, req: RoadRequest): RaiseField {
  const count = curb.length;
  const edge = new Int16Array(count);
  const rise = new Uint8Array(count);
  for (let p = 0; p < count; p++) edge[p] = Math.round(curb[p] * 1000);
  if (!wearSetup) return { edge, rise };
  const { raise: cfg, flat } = wearSetup;
  // Distancia a lo que se queda como está (0 = adentro).
  const away = scratch.take(Float32Array, count, influence);
  const [x1, z1] = [req.x0 + req.size, req.z0 + req.size];
  for (const ring of flat.polygons) fillArea([ring], 0, away, influence, g, 1);
  for (const ring of flat.flush) {
    const d = areaDistance([ring], influence, g);
    for (let k = 0; d && k < d.sd.length; k++) {
      const p = (Math.floor(k / d.w) + d.j0) * g.side + (k % d.w) + d.i0;
      away[p] = Math.min(away[p], d.sd[k] + FLUSH);
    }
  }
  const spans = [...flat.spans, ...flat.circles.map((c) => [c.x, c.z, c.x, c.z, c.radius])];
  for (const [ax, az, bx, bz, half] of spans) {
    const reach = half + 2;
    if (Math.max(ax, bx) + reach < req.x0 || Math.min(ax, bx) - reach > x1 || Math.max(az, bz) + reach < req.z0 || Math.min(az, bz) - reach > z1) continue;
    const [i0, i1] = span(Math.min(ax, bx) - reach, Math.max(ax, bx) + reach, g.x0, g);
    const [j0, j1] = span(Math.min(az, bz) - reach, Math.max(az, bz) + reach, g.z0, g);
    const [ex, ez] = [bx - ax, bz - az];
    const len2 = Math.max(ex * ex + ez * ez, 1e-6);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const rx = g.x0 + (i - 0.5) * g.t - ax;
        const rz = g.z0 + (j - 0.5) * g.t - az;
        const u = Math.min(1, Math.max(0, (rx * ex + rz * ez) / len2));
        const p = j * g.side + i;
        away[p] = Math.min(away[p], hypot(rx - u * ex, rz - u * ez) - half);
      }
    }
  }
  // Un parterre más angosto que un par de texeles saldría hecho pedazos: se queda al ras. Lo ancho que es cada
  // lugar es la mayor distancia al borde que hay cerca. El de una avenida recién hecha sube entero, por angosto que sea, y también el que se ensanchó (`median`).
  const { side } = g;
  const { ramp } = cfg;
  for (let p = 0; p < count; p++) {
    const d = curb[p];
    // Los demás no suben, sea lo ancho que sea.
    if (walk[p] <= cfg.walk[0] || d >= influence - 0.05 || away[p] <= 0) continue;
    const [low, high] = fresh[p] ? cfg.thin : cfg.wide;
    const thick = median[p] ? 1 : smoothstep(low, high, d >= high ? d : widthAt(curb, p, 2, side, high));
    const up = thick * smoothstep(cfg.walk[0], cfg.walk[1], walk[p]) * (1 - smoothstep(influence - cfg.back, influence - 0.05, d)) * smoothstep(0, 1.8, away[p]);
    if (up <= 0) continue;
    const flush = Math.max(smoothstep(ramp.from, ramp.to, crossing[p]), smoothstep(0.1, ramp.depth, d));
    rise[p] = Math.round(cfg.height * 1000 * up * (ramp.share + (1 - ramp.share) * flush));
  }
  return { edge, rise };
}

/** Distancia con signo (negativa adentro, regla par-impar) de un polígono en su recuadro de texels. */
function areaDistance(
  rings: number[][],
  influence: number,
  g: Grid,
): { i0: number; j0: number; w: number; h: number; sd: Float32Array } | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k += 2) {
      minX = Math.min(minX, ring[k]);
      maxX = Math.max(maxX, ring[k]);
      minZ = Math.min(minZ, ring[k + 1]);
      maxZ = Math.max(maxZ, ring[k + 1]);
    }
  }
  const [i0, i1] = span(minX - influence, maxX + influence, g.x0, g);
  const [j0, j1] = span(minZ - influence, maxZ + influence, g.z0, g);
  if (i0 > i1 || j0 > j1) return null;
  const w = i1 - i0 + 1;
  const h = j1 - j0 + 1;
  const dist = new Float32Array(w * h).fill(influence);
  const flip = new Uint8Array(w * h + 1);

  for (const ring of rings) {
    const n = ring.length / 2;
    for (let k = 0, m = n - 1; k < n; m = k++) {
      const ax = ring[m * 2];
      const az = ring[m * 2 + 1];
      const bx = ring[k * 2];
      const bz = ring[k * 2 + 1];
      // Cruces del borde con cada fila de texels: marca dónde cambia adentro/afuera.
      const [r0, r1] = span(Math.min(az, bz), Math.max(az, bz), g.z0, g);
      for (let j = Math.max(r0, j0); j <= Math.min(r1, j1); j++) {
        const pz = g.z0 + (j - 0.5) * g.t;
        if (az <= pz === bz <= pz) continue;
        const xc = ax + ((pz - az) * (bx - ax)) / (bz - az);
        const first = Math.floor((xc - g.x0) / g.t + 0.5) + 1;
        if (first <= i1) flip[(j - j0) * w + Math.max(first, i0) - i0] ^= 1;
      }
      // Distancia a este borde en su vecindario.
      const ex = bx - ax;
      const ez = bz - az;
      const len2 = ex * ex + ez * ez;
      const [c0, c1] = span(Math.min(ax, bx) - influence, Math.max(ax, bx) + influence, g.x0, g);
      const [q0, q1] = span(Math.min(az, bz) - influence, Math.max(az, bz) + influence, g.z0, g);
      for (let j = Math.max(q0, j0); j <= Math.min(q1, j1); j++) {
        const rz = g.z0 + (j - 0.5) * g.t - az;
        for (let i = Math.max(c0, i0); i <= Math.min(c1, i1); i++) {
          const rx = g.x0 + (i - 0.5) * g.t - ax;
          const u = len2 > 0 ? Math.min(1, Math.max(0, (rx * ex + rz * ez) / len2)) : 0;
          const [qx, qz] = [rx - u * ex, rz - u * ez];
          const q = (j - j0) * w + i - i0;
          if (qx * qx + qz * qz > dist[q] * dist[q] * (1 + 1e-9)) continue;
          const d = hypot(qx, qz);
          if (d < dist[q]) dist[q] = d;
        }
      }
    }
  }

  for (let j = 0; j < h; j++) {
    let inside = 0;
    for (let i = 0; i < w; i++) {
      const q = j * w + i;
      inside ^= flip[q];
      if (inside) dist[q] = -dist[q];
    }
  }
  return { i0, j0, w, h, sd: dist };
}

/** Polígono relleno como distancia con signo en un canal (se queda el mínimo con lo que ya había). */
function fillArea(rings: number[][], channel: number, surface: Float32Array, influence: number, g: Grid, stride = 4): void {
  const d = areaDistance(rings, influence, g);
  if (!d) return;
  for (let j = 0; j < d.h; j++) {
    for (let i = 0; i < d.w; i++) {
      const sd = d.sd[j * d.w + i];
      const o = ((j + d.j0) * g.side + i + d.i0) * stride + channel;
      if (sd < surface[o]) surface[o] = sd;
    }
  }
}

scope.onmessage = async (event: MessageEvent<RoadRequest | WorkerSetup | CurbRequest>) => {
  if ('field' in event.data) {
    const mesh = buildCurbs(event.data);
    scope.postMessage(mesh, [mesh.positions.buffer, mesh.normals.buffer, mesh.uvs.buffer, mesh.index.buffer]);
    return;
  }
  if ('districts' in event.data) {
    wearSetup = { ...event.data, find: districtFinder(event.data.districts) };
    return;
  }
  const req = event.data;
  try {
    const data = JSON.parse(new TextDecoder().decode(req.file)) as ChunkData;
    const { data: textures, floor, raise, spots } = rasterize(data, req);
    const result: RoadResult = { id: req.id, ok: true, side: Math.round(req.size / req.raster.texel) + 2, data: textures, floor, raise, spots };
    scope.postMessage(
      result,
      [...textures.map((t) => t.buffer), ...Object.values(floor).map((f) => f.buffer), raise.edge.buffer, raise.rise.buffer, spots.buffer],
    );
  } catch (err) {
    const error: RoadError = { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    scope.postMessage(error);
  }
};
