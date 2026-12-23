import type * as THREE from 'three/webgpu';
import config from '../../config/vehicles.json';
import { type Finish, MeshBuilder, type Vec3 } from './meshBuilder';
import { type BodyShape, buildShell, cornerAt, cornerSide, type Curve, scanShell, shellField, type ShellScan, type ShellSize } from './shell';
import { AMBER, type Skin, type Stroke, texelOf } from './skin';

/** Pieza suelta de un vehículo (config/vehicles.json → pieces): una sola forma entre `box`, `blob` y `tube`. */
interface Piece {
  finish: string;
  box?: number[][];
  blob?: number[][];
  square?: number;
  tilt?: number;
  tube?: number[][];
  radius?: number | number[];
  /** Guardabarros: arco de fleje alrededor de un eje [x, y, z, radio, medio ancho, desde, hasta] (grados). */
  fender?: number[];
  /** También del otro lado. */
  both?: boolean;
  /** Hasta qué nivel de detalle se dibuja (0 = solo cerca). */
  until?: number;
  /** Dobla con la rueda de adelante. */
  steers?: boolean;
  /** Nace en la carrocería: su primer punto baja hasta tocarla (una antena en un techo curvo). */
  rooted?: boolean;
}

interface WheelSet {
  x: number;
  track: number;
  radius: number;
  width: number;
  rim: string;
  steers?: boolean;
  /** Dobles de cada lado. */
  twin?: boolean;
  /** Una sola al medio (moto). */
  single?: boolean;
}

interface Shell {
  /** Misma forma que otra (con su dibujo debajo del propio). */
  like?: string;
  length: number;
  width: number;
  height: number;
  /** Dónde queda su centro en el vehículo (la cabina de un camión). */
  offset?: number;
  arch: number;
  body: BodyShape;
  /** Márgenes del parabrisas y la luneta: abajo, arriba y al costado (m). */
  glass?: { screen: number[]; back: number[] };
  /** Desde qué inclinación un vidrio se dibuja en la vista de arriba (0 = parado, 1 = acostado). */
  above: number;
  /** Protector negro alrededor de las ruedas (m). */
  cladding?: number;
  /** Balde abierto: [atrás, adelante, medio ancho, piso]. */
  bed?: number[];
  skin: Skin;
}

export interface VehicleType {
  length: number;
  width: number;
  height: number;
  shell?: string;
  wheels: WheelSet[];
  pieces: Piece[];
  /** Una luz de cada par [x, y, z]; z 0 = una sola. */
  head: number[];
  tail: number[];
}

export type VehicleName = keyof typeof config.types;

const types = config.types as unknown as Record<string, VehicleType>;
const drawings = config.shells as unknown as Record<string, Shell>;
const shells: Record<string, Shell> = Object.fromEntries(Object.entries(drawings).map(([name, own]) => [name, own.like ? { ...drawings[own.like], like: own.like, skin: over(drawings[own.like].skin, own.skin) } : own]));
const shellNames = Object.keys(shells);
const finishes = config.finishes as Record<string, Finish>;
const rims = config.rims as Record<string, { spokes: number; share: number; dish: number; metal: string; dark: string; spoke: number }>;

/** Un dibujo encima de otro. */
function over(base: Skin, extra: Skin): Skin {
  const join = (view: keyof Skin): Stroke[] => [...(base[view] ?? []), ...(extra[view] ?? [])];
  return { side: join('side'), front: join('front'), rear: join('rear'), top: join('top') };
}

export const LEVELS = config.levels.length;

export function vehicleType(name: string): VehicleType {
  const type = types[name];
  if (!type) throw new Error(`config/vehicles.json no tiene el vehículo "${name}"`);
  return type;
}

function finishOf(name: string): Finish {
  const f = finishes[name];
  if (!f) throw new Error(`config/vehicles.json → finishes no tiene "${name}"`);
  return f;
}

/** Medidas de una carrocería, con las ruedas que caen dentro de ella. */
function sizeOf(name: string): ShellSize {
  const shell = shells[name];
  const type = Object.values(types).find((t) => t.shell === name);
  if (!type) throw new Error(`Ningún vehículo usa la carrocería "${name}"`);
  const offset = shell.offset ?? 0;
  const inside = type.wheels.filter((w) => Math.abs(w.x - offset) < shell.length / 2);
  return {
    length: shell.length,
    width: shell.width,
    height: shell.height,
    axles: inside.map((w) => w.x - offset),
    wheelRadius: inside[0]?.radius ?? 0,
    archRadius: shell.arch,
  };
}

/** ¿El vidrio está tan inclinado que se dibuja en la vista de arriba? */
const leans = ([[x0, y0], [x1, y1]]: Curve, above: number): boolean => Math.abs(x1 - x0) / Math.hypot(x1 - x0, y1 - y0) > above;

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Lo que el dibujo saca de la forma: parabrisas, luneta y el hueco de las ruedas (de lejos no se recorta). */
function derived(shell: Shell, size: ShellSize): Skin {
  const out: Required<Skin> = { side: [], front: [], rear: [], top: [] };
  const c = shell.body.cabin;
  const sideAt = (y: number): number => {
    const s = c!.side;
    let k = 0;
    while (k < s.length - 2 && y > s[k + 1][0]) k++;
    return mix(s[k][1], s[k + 1][1], Math.min(Math.max((y - s[k][0]) / (s[k + 1][0] - s[k][0]), 0), 1));
  };
  if (c && shell.glass) {
    for (const [line, margin, bow, front] of [[c.screen, shell.glass.screen, c.bow[0], 1], [c.back, shell.glass.back, c.bow[1], -1]] as const) {
      const [[x0, y0], [x1, y1]] = line;
      const rake = Math.hypot(x1 - x0, y1 - y0);
      const above = leans(line, shell.above);
      const outline = (grow: number): number[][] => {
        const [t0, t1] = [(margin[0] - grow) / rake, 1 - (margin[1] - grow) / rake];
        const row = (t: number): number[][] => {
          const [x, y] = [mix(x0, x1, t), mix(y0, y1, t)];
          const half = sideAt(y) - margin[2] + grow;
          return Array.from({ length: 9 }, (_, k) => {
            const z = half * (k / 4 - 1);
            return above ? [x - front * bow * (z / (size.width / 2)) ** 2, z] : [z, y];
          });
        };
        return [...row(t0), ...row(t1).reverse()];
      };
      const strokes: Stroke[] = [
        { ink: 'part', tone: 0.13, poly: outline(0.022) },
        { ink: 'glass', tone: 0.2, poly: outline(0) },
      ];
      out[above ? 'top' : front > 0 ? 'front' : 'rear'].push(...strokes);
    }
  }
  for (const axle of size.axles) {
    if (shell.cladding) out.side.push({ ink: 'part', tone: 0.3, oval: [axle, size.wheelRadius, size.archRadius + shell.cladding, size.archRadius + shell.cladding] });
    out.side.push({ ink: 'part', tone: 0.08, oval: [axle, size.wheelRadius, size.archRadius + 0.004, size.archRadius + 0.004] });
  }
  return out;
}

/**
 * Los faros dan la vuelta a la esquina: el del costado empieza a la altura en que el de adelante (o el de
 * atrás) llega a ella, y los dos la cruzan. Las direccionales que quedan sobre la
 * esquina, solo al costado; los focos se corren hacia adentro.
 */
function wrapped(skin: Skin, shell: Shell, size: ShellSize): Skin {
  const field = shellField(shell.body, size);
  const side = [...(skin.side ?? [])];
  const out: Skin = { ...skin, side };
  for (const [view, end] of [['front', 1], ['rear', -1]] as const) {
    const face = [...(skin[view] ?? [])];
    out[view] = face;
    const lamp = face.findIndex((s) => s.ink === 'lamp' && s.poly && s.both);
    if (lamp < 1) continue;
    const reach = Math.max(...side.filter((s) => s.ink === 'lamp').flatMap((s) => (s.poly ?? []).map(([x]) => x * end)));
    const near = (s: Stroke): boolean => (s.poly ?? []).filter(([x]) => Math.abs(x * end - reach) < 1e-6).length === 2;
    const beside = side.findIndex((s) => s.ink === 'lamp' && s.tone > AMBER && near(s));
    if (beside < 0 || reach < size.length / 2 - 0.05) continue;
    // El marco va siempre justo debajo de su faro.
    for (const back of [0, 1]) {
      const [a, b] = [face[lamp - back], side[beside - back]];
      if (!a.poly || !b.poly || a.ink !== (back ? 'part' : 'lamp') || !near(b)) continue;
      const outer = Math.max(...a.poly.map(([z]) => z));
      const flat = a.poly;
      // Altura del borde de abajo y del de arriba en la esquina, que también cambia con la altura.
      const heights = (z: number): number[] => {
        const cuts = flat.flatMap(([z0, y0], k) => {
          const [z1, y1] = flat[(k + 1) % flat.length];
          return (z0 - z) * (z1 - z) <= 0 && z0 !== z1 ? [y0 + ((y1 - y0) * (z - z0)) / (z1 - z0)] : [];
        });
        return [Math.min(...cuts), Math.max(...cuts)];
      };
      const [low, high] = [0, 1].map((k) => {
        let y = heights(outer - 1e-4)[k];
        let corner = cornerAt(field, size, y, end);
        for (let i = 0; i < 6; i++) {
          y = heights(Math.min(corner[1], outer - 1e-4))[k];
          corner = cornerAt(field, size, y, end);
        }
        return [corner[0], y];
      });
      /** Cambia las dos puntas de un contorno por otras que siguen derecho hasta pasar la esquina. */
      const extend = (poly: number[][], isEnd: (q: number[]) => boolean, ends: (y: number, lowest: boolean) => number[][]): number[][] => {
        const middle = poly.filter(isEnd).reduce((sum, [, y]) => sum + y / 2, 0);
        return poly.flatMap((q, k) => {
          if (!isEnd(q)) return [q];
          const points = ends(q[1], q[1] < middle);
          return isEnd(poly[(k + 1) % poly.length]) ? points : points.reverse();
        });
      };
      face[lamp - back] = { ...a, poly: extend(flat, ([z]) => z === outer, (y) => [[outer, y], [size.width / 2 + 0.1, y]]) };
      const inner = Math.max(...b.poly.map(([x]) => x * end).filter((x) => x < reach - 1e-6));
      side[beside - back] = {
        ...b,
        poly: extend(b.poly, ([x]) => Math.abs(x * end - reach) < 1e-6, (_, lowest) => {
          const [x, y] = lowest ? low : high;
          return [[Math.max(x, inner) * end, y], [end * (size.length / 2 + 0.1), y]];
        }),
      };
    }
    const [, edge] = cornerAt(field, size, face[lamp].poly!.reduce((sum, [, y]) => sum + y, 0) / face[lamp].poly!.length, end);
    // Los focos entran en lo que queda del faro antes de la esquina: más juntos y más chicos, a media altura.
    const outline = skin[view]![lamp].poly!;
    const inside = Math.min(...outline.map(([z]) => z));
    const [bottom, top] = [Math.min(...outline.map(([, y]) => y)), Math.max(...outline.map(([, y]) => y))];
    const middle = (z: number): number => {
      const cuts = outline.flatMap(([z0, y0], k) => {
        const [z1, y1] = outline[(k + 1) % outline.length];
        return (z0 - z) * (z1 - z) <= 0 && z0 !== z1 ? [y0 + ((y1 - y0) * (z - z0)) / (z1 - z0)] : [];
      });
      return (Math.min(...cuts) + Math.max(...cuts)) / 2;
    };
    const spare = edge - 0.02;
    const bulbs = face.filter((s) => s.ink === 'lamp' && s.oval && s.tone > AMBER && s.oval[1] > bottom && s.oval[1] < top);
    const share = Math.min((spare - inside) / (Math.max(...bulbs.map(({ oval }) => oval![0] + oval![2])) - inside), 1);
    out[view] = face.flatMap((s) => {
      if (s.ink !== 'lamp' || !s.oval) return [s];
      const [z, y, rz, ry] = s.oval;
      if (bulbs.includes(s)) {
        const at = inside + (z - inside) * share;
        return [{ ...s, oval: [at, y + middle(at) - middle(z), rz * share, ry * share] }];
      }
      if (z + rz <= spare) return [s];
      return s.tone < AMBER ? [] : [{ ...s, oval: [spare - rz, y, rz, ry] }];
    });
  }
  return out;
}

/** Lo que hay que pintar de cada carrocería, en el orden de sus capas. */
export const vehicleDrawings = (): { name: string; size: ShellSize; skin: Skin }[] =>
  shellNames.map((name) => {
    const size = sizeOf(name);
    return { name, size, skin: wrapped(over(derived(shells[name], size), shells[name].skin), shells[name], size) };
  });

/** Huella de lo dibujado: si la config cambió y no se volvió a pintar, se avisa al desarrollar. */
export function drawingsKey(): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify([config.skin.size, vehicleDrawings()])) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16);
}

const scans = new Map<string, ShellScan>();

function addShell(b: MeshBuilder, name: string, level: number): void {
  const shell = shells[name];
  const size = sizeOf(name);
  const form = shell.like ?? name;
  let scan = scans.get(form);
  if (!scan) scans.set(form, (scan = scanShell(shell.body, size)));
  // Qué tan acostada tiene que estar una cara para llevar la vista de arriba: el parabrisas, aunque esté
  // inclinado; la trompa y la cola (con sus faros y luneta), solo si es casi plana.
  const { flat, slanted } = config.skin;
  const cabin = shell.body.cabin;
  const lying = (x: number): number => {
    if (!cabin) return flat;
    const [screen, back] = [cabin.screen, cabin.back];
    if (x > screen[0][0]) return flat;
    if (x > (screen[1][0] + back[1][0]) / 2) return leans(screen, shell.above) ? slanted : flat;
    return leans(back, shell.above) && x > back[0][0] ? slanted : flat;
  };
  // La parrilla y los faros se dibujan de frente: la cara que los toca usa esa vista aunque ya se acueste
  // hacia el capó; si no, el borde del dibujo sale cortado cara por cara.
  const marks = (over({}, shell.skin).front ?? []).flatMap(({ poly, line, width = 0 }) => {
    const points = poly ?? line;
    return points ? [[0, 1].flatMap((k) => [Math.min(...points.map((q) => q[k])) - width, Math.max(...points.map((q) => q[k])) + width])] : [];
  });
  const facing = (corners: readonly (readonly number[])[]): boolean => {
    const [y0, y1] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
    const [z0, z1] = [Math.min(...corners.map((c) => Math.abs(c[2]))), Math.max(...corners.map((c) => Math.abs(c[2])))];
    return marks.some(([a, b, low, high]) => z1 > (a < 0 ? 0 : a) && z0 < b && y1 > low && y0 < high);
  };
  b.shift = shell.offset ?? 0;
  const detail = config.levels[level];
  buildShell(
    b,
    scan,
    {
      chart: (n, corners) => {
        const x = corners[0][0];
        if (n[1] > lying(x) && n[1] > Math.abs(n[2]) * 1.25) return cabin && x > cabin.screen[0][0] && n[0] > config.skin.nose && facing(corners) ? 1 : 3;
        return cornerSide(n) > 0 ? 0 : n[0] > 0 ? 1 : 2;
      },
      texel: texelOf(size, shellNames.indexOf(name), config.skin.size),
      finish: finishOf('skin'),
      dark: finishOf('under'),
      liner: finishOf('liner'),
      bed: shell.bed,
    },
    { rings: Math.round(detail.rings * (1 + Math.max(size.length / 5.2 - 1, 0) * 0.2)), points: detail.points, arches: detail.arches },
  );
  b.shift = 0;
}

/** Una rueda con su neumático, aro y tapa. `out` = z de su cara de afuera; `side` = de qué lado. */
function addWheel(b: MeshBuilder, set: WheelSet, z: number, side: 1 | -1, level: number): void {
  const { radius: r, width: w } = set;
  const rim = rims[set.rim];
  const segments = config.levels[level].wheel;
  const at: Vec3 = [set.x, r, z];
  b.pivot = [set.x, r, z, set.steers ? 2 : 1];
  const tire = finishOf('tire');
  const inner = r * rim.share;
  const h = w / 2;
  const metal: Finish = { color: rim.metal, rough: 0.32, metal: 0.75 };
  const dark: Finish = { color: rim.dark, rough: 0.6, metal: 0.4 };
  if (level === 2) {
    b.lathe(at, set.single ? [[-h, r], [h, r]] : [[-h, 0], [-h, r], [h, r]], tire, segments, side);
    b.lathe(at, [[h, r], [h, 0]], finishOf('farWheel'), segments, side);
    b.pivot = [0, 0, 0, 0];
    return;
  }
  const round = Math.min(0.035, h * 0.4);
  const profile: [number, number][] = level === 0
    ? [[-h, inner], [-h, r - round], [-h + round * 0.4, r - round * 0.3], [-h + round, r], [h - round, r], [h - round * 0.4, r - round * 0.3], [h, r - round], [h - 0.004, inner + 0.012], [h - 0.012, inner]]
    : [[-h, r - round], [-h + round * 0.6, r], [h - round * 0.6, r], [h, r - round], [h - 0.01, inner]];
  b.lathe(at, profile, tire, segments, side, undefined, false);
  // Por dentro va tapada; la de una moto se ve de los dos lados.
  if (!set.single) b.lathe(at, [[-h, 0], [-h, level === 0 ? inner : r - round]], dark, segments, side);
  // Aro: pestaña brillante, plato hundido y rayos que salen de la tapa del centro.
  const lip = inner * 0.9;
  const deep = h - rim.dish;
  b.lathe(at, [[h - 0.012, inner], [h - 0.004, inner * 0.97], [h - 0.02, lip], [deep, lip * 0.97]], metal, segments, side);
  if (rim.spokes === 0) {
    b.lathe(at, [[deep, lip * 0.97], [deep + rim.dish * 0.75, inner * 0.55], [deep + rim.dish * 0.4, inner * 0.3], [deep + rim.dish * 0.7, inner * 0.22], [deep + rim.dish * 0.7, 0]], metal, segments, side, undefined, false);
  } else {
    b.lathe(at, [[deep, lip * 0.97], [deep, 0]], dark, segments, side);
    const front = z + side * (h - 0.012);
    const back = z + side * (deep + 0.004);
    for (let k = 0; k < rim.spokes; k++) {
      const t = (k / rim.spokes) * Math.PI * 2;
      const [c, s] = [Math.cos(t), Math.sin(t)];
      const corner = (along: number, across: number, depth: number): Vec3 => [set.x + c * along - s * across, r + s * along + c * across, depth];
      const [r0, r1] = [inner * 0.12, lip * 0.99];
      const [w0, w1] = [(inner * rim.spoke) / 2, (inner * rim.spoke * 0.72) / 2];
      const sunk = z + side * (h - 0.012 - rim.dish * 0.35);
      const [a, bb, cc, d] = [corner(r0, -w0, sunk), corner(r1, -w1, front), corner(r1, w1, front), corner(r0, w0, sunk)];
      const [e, f, g, i] = [corner(r0, -w0 * 1.2, back), corner(r1, -w1 * 1.3, back), corner(r1, w1 * 1.3, back), corner(r0, w0 * 1.2, back)];
      if (side > 0) {
        b.face(a, bb, cc, d, metal);
        if (level === 0) {
          b.face(e, f, bb, a, metal);
          b.face(d, cc, g, i, metal);
        }
      } else {
        b.face(d, cc, bb, a, metal);
        if (level === 0) {
          b.face(a, bb, f, e, metal);
          b.face(i, g, cc, d, metal);
        }
      }
    }
    b.lathe(at, [[h - 0.02 - rim.dish * 0.3, inner * 0.2], [h - 0.012 - rim.dish * 0.3, inner * 0.15], [h - 0.01 - rim.dish * 0.3, 0]], metal, Math.min(segments, 12), side);
  }
  b.pivot = [0, 0, 0, 0];
}

const DETAIL: readonly (readonly [number, number, number])[] = [[14, 8, 8], [8, 5, 5], [6, 3, 3]];

/** El punto de la carrocería que queda justo debajo de `at`, un poco adentro. */
function onBody(shellName: string, [x, y, z]: readonly number[]): number[] {
  const shell = shells[shellName];
  const field = shellField(shell.body, sizeOf(shellName));
  let low = y;
  while (low > 0 && field(x - (shell.offset ?? 0), low, z) > -0.01) low -= 0.005;
  return low > 0 ? [x, low, z] : [x, y, z];
}

function addPiece(b: MeshBuilder, p: Piece, level: number, type: VehicleType): void {
  if (level > (p.until ?? 0)) return;
  const finish = finishOf(p.finish);
  const [around, rows, sides] = DETAIL[level];
  const front = type.wheels.find((w) => w.steers);
  if (p.steers && front) b.pivot = [front.x, front.radius, 0, 3];
  for (const side of p.both ? [1, -1] : [1]) {
    const flip = (v: readonly number[]): Vec3 => [v[0], v[1], v[2] * side];
    if (p.box) b.box(flip(p.box[0]), p.box[1] as unknown as Vec3, finish);
    if (p.blob) b.blob(flip(p.blob[0]), p.blob[1] as unknown as Vec3, finish, [around, rows], p.square ?? 0.4, ((p.tilt ?? 0) * Math.PI) / 180);
    if (p.tube) b.tube((p.rooted && type.shell ? [onBody(type.shell, p.tube[0]), ...p.tube.slice(1)] : p.tube).map(flip), p.radius ?? 0.02, finish, sides);
    if (p.fender) {
      const [x, y, z, r, half, from, to] = p.fender;
      const arc = [(from * Math.PI) / 180, (to * Math.PI) / 180];
      const steps = [10, 6, 3][level];
      b.lathe([x, y, z * side], [[-half, r - 0.02], [-half * 0.8, r], [half * 0.8, r], [half, r - 0.02]], finish, steps, 1, arc, false);
      b.lathe([x, y, z * side], [[half, r - 0.022], [-half, r - 0.022]], finishOf('under'), steps, 1, arc);
    }
  }
  b.pivot = [0, 0, 0, 0];
}

/** Malla de un vehículo en un nivel de detalle (0 = cerca). */
export function vehicleGeometry(name: string, level: number): THREE.BufferGeometry {
  const type = vehicleType(name);
  const b = new MeshBuilder();
  if (type.shell) addShell(b, type.shell, level);
  for (const set of type.wheels) {
    if (set.single) {
      addWheel(b, set, 0, 1, level);
      addWheel(b, { ...set, width: set.width * 0.98 }, 0, -1, level);
      continue;
    }
    for (const side of [1, -1] as const) {
      // De lejos el hueco no se recorta: la rueda asoma un poco para que no la tape la carrocería.
      const z = side * (set.track / 2 + (level === 2 ? config.farWheelOut : 0));
      addWheel(b, set, z, side, level);
      if (set.twin && level < 2) addWheel(b, set, z - side * set.width * 1.15, side, level);
    }
  }
  for (const piece of type.pieces) addPiece(b, piece, level, type);
  return b.build(`${name}-${level}`);
}
