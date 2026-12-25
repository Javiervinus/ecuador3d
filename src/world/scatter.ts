import * as THREE from 'three/webgpu';
import { InstancedMesh } from '../render/three/instancing';
import { Batch, PATTERN, colorsOf, isPlanning, patternOf } from './monumentParts';
import { figureGeometry, loadFigures } from './figures';
import type { PlaceKit, PlaceType } from './placeKit';

/** Una figura de config/sites/figures/. `bands`: hacia atrás de `from` (m en la figura) va con franjas de `width` m. */
interface FigureShape {
  figure: string;
  pattern?: string;
  bands?: { from: number; width: number };
}

/** Un arquito de hierro: ancho, alto y radio de la varilla. */
interface HoopShape {
  hoop: [width: number, height: number, r: number];
}

/** El herraje de una reja, visto de frente (m): varillas por sus puntos y púas de cuatro caras (alto de la base, del vientre y de la punta, y medio ancho). `mirror`: también al otro lado. */
interface IronShape {
  iron: { r: number; mirror?: boolean; rods: [number, number][][]; spears: [x: number, base: number, belly: number, tip: number, half: number][] };
}

/** [x, z del mundo, alto del pie sobre el terreno, giro en grados, tamaño, color, y cuánto levanta la frente (grados)] */
type Spot = [x: number, z: number, lift: number, turn: number, size: number, color: string, pitch?: number];

interface Group {
  shape: FigureShape | HoopShape | IronShape;
  /** Hasta dónde se ven (m, desde el centro de cada cuadro). */
  near: number;
  shadow?: boolean;
  /** Están encima de un árbol de config/grounds/plants/: se ven cuando él. */
  perched?: boolean;
  /** Altura fija de su suelo (el agua, un murito) en vez del terreno. */
  level?: number;
  at?: Spot[];
  /**
   * Uno cada `every` m a lo largo de unas líneas del mundo ([x, z] o [x, z, alto]), con el pie a `lift` m. `bay`: van
   * parejos entre postes puestos cada tantos metros, como los reparte una baranda (grounds/structures/rails.ts).
   */
  along?: { every: number; bay?: number; lift: number; color: string; lines: [x: number, z: number, y?: number][][] };
  /** Lo que ataja cada una, a tamaño 1: radio y alto. */
  solid?: [r: number, height: number];
}

/**
 * Lo chico que se repite por un lugar (tipo `scatter`, config/sites/<archivo>.json): iguanas, arquitos de una
 * cerca, raíces. Cada forma se dibuja con instancias, por cuadros que se esconden juntos.
 */
export interface ScatterFile {
  name: string;
  /** De dónde salieron las formas, los colores y los sitios. */
  sources: string[];
  /** El punto del mundo donde está el lugar (el de su lat/lon en monuments.list, con rumbo 90). */
  origin: [number, number];
  /** Lado de cada cuadro (m). */
  cell: number;
  colors: Record<string, string>;
  groups: Group[];
}

function check(f: ScatterFile, where: string): void {
  if (!(f.sources?.length > 0 && f.groups?.length > 0 && f.cell > 0)) throw new Error(`${where}: faltan "sources", "groups" o "cell"`);
  for (const g of f.groups) {
    if (!(g.near > 0)) throw new Error(`${where}: un grupo sin "near"`);
    const odd = g.at?.find((a) => a.length < 6 || !Object.hasOwn(f.colors, a[5]));
    if (odd) throw new Error(`${where}: sitio mal escrito: ${JSON.stringify(odd)}`);
    if (g.along && !Object.hasOwn(f.colors, g.along.color)) throw new Error(`${where}: no hay un color "${g.along.color}"`);
  }
}

const WHITE = new THREE.Color('#ffffff');

/** La forma en claro, por pasos: la tiñe el color de cada instancia. */
function* figure({ figure: file, pattern, bands }: FigureShape): Generator<void, THREE.BufferGeometry | null> {
  const g = figureGeometry(file);
  if (!g) return null;
  yield;
  const index = g.getIndex()!;
  const p = g.getAttribute('position');
  const uv = new Float32Array(p.count * 2);
  // A lo largo del cuerpo y, de través, desde el lomo hacia abajo por cada costado.
  for (let v = 0; v < p.count; v++) uv.set([p.getX(v), Math.abs(p.getZ(v)) - p.getY(v)], v * 2);
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const sides: [number[], number[]] = [[], []];
  for (let k = 0; k < index.count; k += 3) {
    const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)];
    sides[bands && (p.getX(a) + p.getX(b) + p.getX(c)) / 3 < bands.from ? 1 : 0].push(a, b, c);
  }
  yield;
  const batch = new Batch();
  for (const [tail, list] of sides.entries()) {
    if (!list.length) continue;
    const part = g.clone();
    part.setIndex(list);
    batch.geometry(part, new THREE.Matrix4(), WHITE, { paint: 1, ...(tail && bands ? { pattern: PATTERN.stripes, scale: [1 / bands.width, 1] } : pattern ? { pattern: patternOf(pattern) } : {}) });
    part.dispose();
    yield;
  }
  const tone = g.getAttribute('color');
  const out = batch.build();
  const color = out.getAttribute('color');
  // Cada parte repite todos los puntos de la figura.
  if (tone) for (let v = 0; v < color.count; v++) color.setXYZ(v, tone.getX(v % p.count), tone.getY(v % p.count), tone.getZ(v % p.count));
  g.dispose();
  return out;
}

/** Varillas de tres caras que siguen sus puntos, en el plano xy. */
function rod(batch: Batch, line: readonly (readonly number[])[], r: number): void {
  const m = new THREE.Matrix4();
  for (let k = 0; k + 1 < line.length; k++) {
    const [[ax, ay], [bx, by]] = [line[k], line[k + 1]];
    const g = new THREE.CylinderGeometry(r, r, Math.hypot(bx - ax, by - ay), 3, 1, true);
    m.makeRotationZ(Math.atan2(by - ay, bx - ax) - Math.PI / 2).setPosition((ax + bx) / 2, (ay + by) / 2, 0);
    batch.geometry(g, m, WHITE, { paint: 1 });
    g.dispose();
  }
}

function iron({ r, mirror, rods, spears }: IronShape['iron']): THREE.BufferGeometry {
  const batch = new Batch();
  for (const line of rods) {
    rod(batch, line, r);
    if (mirror) rod(batch, line.map(([x, y]) => [-x, y]), r);
  }
  const m = new THREE.Matrix4();
  for (const [x, base, belly, tip, half] of spears) {
    // El cono de arriba y el de abajo, con las aristas hacia los lados y el canto a lo ancho de la reja.
    for (const [from, to, r0, r1] of [[belly, tip, half, 0], [base, belly, half * 0.35, half]]) {
      const g = new THREE.CylinderGeometry(r1, r0, to - from, 4, 1, true);
      batch.geometry(g, m.makeScale(1, 1, 0.5).setPosition(x, (from + to) / 2, 0), WHITE, { paint: 1 });
      g.dispose();
    }
  }
  return batch.build();
}

/** Medio aro sobre dos patas, a lo largo de x. */
function hoop([width, height, r]: HoopShape['hoop']): THREE.BufferGeometry {
  const half = width / 2;
  const line = [[-half, -0.05], [-half, height - half], ...Array.from({ length: 5 }, (_, k) => [-Math.cos(((k + 1) / 6) * Math.PI) * half, height - half + Math.sin(((k + 1) / 6) * Math.PI) * half]), [half, height - half], [half, -0.05]];
  const batch = new Batch();
  rod(batch, line, r);
  return batch.build();
}

/** Los sitios de un grupo, con los que salen de sus líneas. */
function spotsOf(g: Group): Spot[] {
  const out = [...(g.at ?? [])];
  if (!g.along) return out;
  const { bay, lift, color, lines } = g.along;
  for (const line of lines) {
    let left = g.along.every / 2;
    for (let k = 0; k + 1 < line.length; k++) {
      const [[ax, az, ay = 0], [bx, bz, by = 0]] = [line[k], line[k + 1]];
      const length = Math.hypot(bx - ax, bz - az);
      const bays = bay ? Math.max(1, Math.round(length / bay)) : 0;
      const every = bays ? length / bays / Math.round(length / bays / g.along.every) : g.along.every;
      if (bays) left = every / 2;
      const turn = (Math.atan2(bz - az, bx - ax) * 180) / Math.PI;
      for (; left < length; left += every) out.push([ax + ((bx - ax) * left) / length, az + ((bz - az) * left) / length, lift + ay + ((by - ay) * left) / length, turn, 1, color]);
      left -= length;
    }
  }
  return out;
}

function* group(f: ScatterFile, g: Group, kit: PlaceKit, colors: Record<string, THREE.Color>): Generator<void> {
  const cells = new Map<string, Spot[]>();
  for (const a of spotsOf(g)) {
    const key = `${Math.floor(a[0] / f.cell)},${Math.floor(a[1] / f.cell)}`;
    const list = cells.get(key);
    if (list) list.push(a);
    else cells.set(key, [a]);
  }
  const solid = g.solid;
  if (isPlanning() && !solid) return;
  const local = (a: Spot): [number, number] => [a[0] - f.origin[0], a[1] - f.origin[1]];
  const ground = (x: number, z: number): number => g.level ?? kit.terrain(x, z);
  const { shape } = g;
  // Al planear solo cuenta la física.
  const geometry = isPlanning() ? null : 'hoop' in shape ? hoop(shape.hoop) : 'iron' in shape ? iron(shape.iron) : yield* figure(shape);
  yield;
  for (const list of cells.values()) {
    const at = list.map(local);
    const [cx, cz] = [0, 1].map((k) => at.reduce((sum, p) => sum + p[k], 0) / at.length);
    const site = kit.site(cx, cz);
    if (solid) for (const [k, [x, z]] of at.entries()) site.post(x, z, solid[0] * list[k][4], ground(x, z) + solid[1] * list[k][4]);
    if (!geometry) continue;
    const mesh = new InstancedMesh(geometry, kit.materials.paint, list.length);
    mesh.name = `${kit.root.name}-${'hoop' in shape ? 'hoops' : 'iron' in shape ? 'iron' : shape.figure}`;
    const m = new THREE.Matrix4();
    const tilt = new THREE.Matrix4();
    for (const [k, [, , lift, turn, size, color, pitch]] of list.entries()) {
      const [x, z] = at[k];
      m.makeRotationY((-turn * Math.PI) / 180);
      if (pitch) m.multiply(tilt.makeRotationZ((pitch * Math.PI) / 180));
      mesh.setMatrixAt(k, m.scale(new THREE.Vector3(size, size, size)).setPosition(x, ground(x, z) + lift, z));
      mesh.setColorAt(k, colors[color]);
    }
    mesh.castShadow = g.shadow ?? false;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    kit.root.add(mesh);
    site.near(mesh, g.near, g.perched);
    yield;
  }
}

export const SCATTER: PlaceType<ScatterFile> = {
  check,
  signs: () => [],
  lights: () => [],
  clear: () => [],
  load: (f) => loadFigures(f.groups.flatMap(({ shape }) => ('figure' in shape ? shape.figure : []))),
  *build(f, kit) {
    const colors = colorsOf(f.colors);
    for (const g of f.groups) yield* group(f, g, kit, colors);
  },
};
