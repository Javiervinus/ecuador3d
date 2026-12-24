import * as THREE from 'three/webgpu';
import glyphs from '../../config/glyphs.json';
import type { SignFace } from '../render/signAtlas';
import { Batch, isPlanning, patternOf } from './monumentParts';
import type { Building, Clock, Figure, Mass, Part, PavilionFile, Point, Rail, Repeat, Sign, Slab, Solid, Stairs } from './pavilionFormat';
import { type Ink, Pen, frame, inkOf } from './pavilionPen';
import { type Glyph, bar, blades, letters, mass, outline, plate, rail, roof, sail, slab, stairs, trace, turned, wire } from './pavilionShapes';
import type { PlaceKit, PlaceLight, PlaceSite, PlaceType } from './placeKit';

/** Una figura esculpida: posiciones en 16 bits dentro de su caja, normales en 8, su índice y, si tiene, un tono (rgb lineal en 8 bits) por punto, en base64. */
interface FigureFile {
  min: number[];
  size: number[];
  position: string;
  normal: string;
  index: string;
  tone?: string;
}

const FIGURES = import.meta.glob<FigureFile>('../../config/sites/figures/*.json', { eager: true, import: 'default' });
const FONTS = glyphs as unknown as Record<string, Record<string, Glyph>>;
/** Ancho de las cajas con las que se rellena un piso que no es un rectángulo (m). */
const STRIP = 1;

function need(ok: boolean, where: string, what: string): void {
  if (!ok) throw new Error(`${where}: ${what}`);
}

/** Todas las piezas de una lista, también las de sus grupos. */
function* everyPart(parts: readonly Part[]): Generator<Part> {
  for (const p of parts) {
    yield p;
    if (p.is === 'group') yield* everyPart(p.parts);
  }
}

/** Revisa los nombres al cargar: un material, hueco, módulo o letra que no existe es un error y no una pieza que falta. */
function check(f: PavilionFile, where: string): void {
  need(typeof f.name === 'string' && Array.isArray(f.sources) && f.sources.length > 0, where, 'faltan "name" o las fuentes ("sources")');
  need(Array.isArray(f.origin) && f.origin.length === 2 && f.near > 0 && f.wall > 0, where, 'faltan origin, near > 0 o wall > 0');
  const look = (name: string | undefined, what: string): void => need(name === undefined || Object.hasOwn(f.looks, name), where, `${what}: material desconocido "${name}"`);
  for (const [name, l] of Object.entries(f.looks)) {
    patternOf(l.pattern ?? 'none');
    need(!l.finish || Object.hasOwn(f.finishes, l.finish), where, `looks.${name}: acabado desconocido "${l.finish}"`);
  }
  for (const [name, o] of Object.entries(f.openings ?? {})) for (const l of [o.fill, o.reveal, o.frame?.look, o.surround?.look, o.sill?.look, o.lintel?.look, o.louvers?.look]) look(l, `openings.${name}`);
  const ids = new Set<string>();
  for (const b of f.buildings) {
    need(!ids.has(b.id), where, `el edificio ${b.id} está dos veces`);
    ids.add(b.id);
    for (const [from, to] of Object.entries(b.swap ?? {})) for (const l of [from, to]) look(l, `${b.id}.swap`);
  }
  for (const [name, parts] of [...f.buildings.map((b) => [b.id, b.parts] as const), ...Object.entries(f.modules ?? {})]) {
    for (const p of everyPart(parts)) {
      if (p.is === 'use') need(!!f.modules && Object.hasOwn(f.modules, p.module), where, `${name}: módulo desconocido "${p.module}"`);
      if (p.is === 'letters') need(Object.hasOwn(FONTS, p.font), where, `${name}: letra desconocida "${p.font}"`);
      if (p.is === 'figure') need(Object.keys(FIGURES).some((k) => k.endsWith(`/${p.file}.json`)), where, `${name}: falta la figura "${p.file}"`);
    }
  }
}

function signs(f: PavilionFile): SignFace[] {
  return [...f.buildings.map((b) => b.parts), ...Object.values(f.modules ?? {})].flatMap((parts) => [...everyPart(parts)].filter((p): p is Sign => p.is === 'sign'));
}

const lights = (f: PavilionFile): PlaceLight[] => (f.lights ?? []).map((l) => ({ ...l, x: l.x - f.origin[0], z: l.z - f.origin[1] }));

/** Dónde queda cada copia de una pieza repetida. */
function copies(r: Repeat | undefined): THREE.Matrix4[] {
  if (!r) return [new THREE.Matrix4()];
  return Array.from({ length: r.count }, (_, k) => {
    const [x, y, z] = r.step ?? [0, 0, 0];
    const m = new THREE.Matrix4().makeTranslation(x * k, y * k, z * k);
    if (!r.turn) return m;
    const [cx, cz] = r.around ?? [0, 0];
    return m.multiply(frame([cx, 0, cz], r.turn * k)).multiply(new THREE.Matrix4().makeTranslation(-cx, 0, -cz));
  });
}

const MIRROR = new THREE.Matrix4().makeScale(1, 1, -1);

function bytes(text: string): ArrayBuffer {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let k = 0; k < raw.length; k++) out[k] = raw.charCodeAt(k);
  return out.buffer;
}

export function figureGeometry(name: string): THREE.BufferGeometry {
  const f = Object.entries(FIGURES).find(([k]) => k.endsWith(`/${name}.json`))![1];
  const raw = new Uint16Array(bytes(f.position));
  const position = new Float32Array(raw.length);
  for (let k = 0; k < raw.length; k++) position[k] = f.min[k % 3] + (raw[k] / 65535) * f.size[k % 3];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bytes(f.normal)), 3, true));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(f.index)), 1));
  if (f.tone) g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(bytes(f.tone)), 3, true));
  return g;
}

/** La física de una pieza: lo que su matriz (sin inclinaciones) lleva del marco de la pieza al del lugar. */
class Body {
  constructor(
    private readonly site: PlaceSite,
    private readonly wall: number,
  ) {}

  /** Caja con centro (x, z), medios lados y altura en el marco de `m`. */
  box(m: THREE.Matrix4, x: number, z: number, u: number, v: number, turn: number, y0: number, y1: number, floor: boolean): void {
    const c = new THREE.Vector3(x, 0, z).applyMatrix4(m);
    const e = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn)).transformDirection(m);
    const lift = m.elements[13];
    this.site.box(c.x, c.z, u, v, Math.atan2(e.z, e.x), y1 + lift, floor, y0 + lift);
  }

  circle(m: THREE.Matrix4, x: number, z: number, r: number, y0: number, y1: number, floor: boolean): void {
    const c = new THREE.Vector3(x, 0, z).applyMatrix4(m);
    this.site.circle(c.x, c.z, r, y1 + m.elements[13], floor, y0 + m.elements[13]);
  }

  /** Muro delgado de a a b, entre dos alturas que pueden cambiar de punta a punta. */
  line(m: THREE.Matrix4, a: readonly number[], b: readonly number[], height: number): void {
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length = Math.hypot(dx, dz);
    if (length < 1e-3) return;
    const n = Math.max(1, Math.ceil(Math.abs(dy) / 0.4));
    for (let k = 0; k < n; k++) {
      const [t, y] = [(k + 0.5) / n, a[1] + (dy * (k + 0.5)) / n];
      this.box(m, a[0] + dx * t, a[2] + dz * t, length / n / 2, this.wall / 2, Math.atan2(dz, dx), y - 0.2, y + height, false);
    }
  }

  /** Un piso de cualquier contorno, en franjas. */
  area(m: THREE.Matrix4, points: readonly Point[], y0: (x: number, z: number) => number, y1: (x: number, z: number) => number, floor: boolean, hole?: readonly number[]): void {
    const xs = points.map((p) => p[0]);
    const [min, max] = [Math.min(...xs), Math.max(...xs)];
    const cuts = [...new Set([...points.map((p) => p[0]), ...(hole ? [hole[0], hole[2]] : [])])].filter((x) => x >= min && x <= max).sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const n = Math.max(1, Math.ceil((cuts[i] - cuts[i - 1]) / STRIP));
      // Lo recto entre dos vértices va en una sola caja.
      const spans = (x: number): number[] => {
        const hits = points.flatMap(([ax, az], k) => {
          const [bx, bz] = points[(k + 1) % points.length];
          return ax > x !== bx > x ? [az + ((bz - az) * (x - ax)) / (bx - ax)] : [];
        });
        if (hole && x > hole[0] && x < hole[2]) hits.push(hole[1], hole[3]);
        return hits.sort((a, b) => a - b);
      };
      const [l, r] = [spans(cuts[i - 1] + 1e-3), spans(cuts[i] - 1e-3)];
      const straight = l.every((z, k) => Math.abs(z - r[k]) < 0.02) && Math.abs(y1(cuts[i - 1], 0) - y1(cuts[i], 0)) < 0.02;
      const w = (cuts[i] - cuts[i - 1]) / (straight ? 1 : n);
      if (w < 0.01) continue;
      for (let j = 0; j < (straight ? 1 : n); j++) {
        const x = cuts[i - 1] + (j + 0.5) * w;
        const z = spans(x);
        for (let k = 1; k < z.length; k += 2) {
          const c = (z[k - 1] + z[k]) / 2;
          this.box(m, x, c, w / 2, (z[k] - z[k - 1]) / 2, 0, y0(x, c), y1(x, c), floor);
        }
      }
    }
  }
}

/** Arma un grupo de edificios: todas sus piezas juntas en una malla por acabado, y otra con lo que solo se ve de cerca. */
class PavilionBuilder {
  private readonly inks: Map<string, Ink>;
  private readonly batches = new Map<string, Batch>();
  /** Las esferas de los relojes: sus agujas las mueve world/monuments.ts. */
  private readonly faces: THREE.Matrix4[] = [];
  private hands: Clock | null = null;

  constructor(
    private readonly f: PavilionFile,
    private readonly kit: PlaceKit,
  ) {
    const { x, z } = kit.root.position;
    need(Math.hypot(x - f.origin[0], z - f.origin[1]) < 1.5 && Math.abs(kit.root.rotation.y) < 1e-6, kit.root.name, `su lat/lon da (${x.toFixed(1)}, ${z.toFixed(1)}) y "origin" dice (${f.origin}); el rumbo va en 90`);
    this.inks = new Map(Object.entries(f.looks).map(([name, l]) => [name, inkOf(l)]));
  }

  *build(): Generator<void> {
    const { f, kit } = this;
    // Lo de cada edificio cae donde dice el plano, aunque el lat/lon redondee unos centímetros.
    const [ox, oz] = [kit.root.position.x, kit.root.position.z];
    for (const b of f.buildings) yield* this.building(b, b.at[0] - ox, b.at[1] - oz);
    const [cx, cz] = [0, 1].map((k) => f.buildings.reduce((s, b) => s + b.at[k], 0) / f.buildings.length);
    const site = kit.site(cx - ox, cz - oz);
    for (const [key, batch] of this.batches) {
      if (batch.empty) continue;
      const [finish, near] = key.split('|');
      const mesh = new THREE.Mesh(batch.build(), finish ? kit.finish(f.finishes[finish]) : kit.materials.stone);
      mesh.name = `${kit.root.name}${finish ? `-${finish}` : ''}${near ? '-cerca' : ''}`;
      mesh.castShadow = !near && f.finishes[finish]?.opacity === undefined;
      mesh.receiveShadow = true;
      kit.root.add(mesh);
      if (near) site.near(mesh, f.near);
      yield;
    }
    if (this.hands) kit.clock(this.faces, this.hands);
  }

  private *building(b: Building, x: number, z: number): Generator<void> {
    const { f, kit } = this;
    const base = b.base === 'ground' ? kit.terrain(x, z) : b.base;
    const site = kit.site(x, z);
    const body = new Body(site, f.wall);
    const flood = kit.flood * (b.flood ?? 1);
    let height = 1;
    for (const p of b.parts) if ('y' in p && Array.isArray(p.y)) height = Math.max(height, p.y[1]);
    const batchOf = (finish: string, near: boolean): Batch => {
      const key = `${finish}|${near ? 1 : ''}`;
      let batch = this.batches.get(key);
      if (!batch) this.batches.set(key, (batch = new Batch()));
      batch.flood.splice(0, 3, flood, base, height);
      return batch;
    };
    const m = frame([x, base, z], b.turn);
    if (b.mirror) m.multiply(MIRROR);
    const pen = new Pen(this.inks, batchOf, m, false, b.swap);
    yield* this.parts(b.parts, pen, body);
    for (const s of b.solids ?? []) this.solid(s, m, body);
  }

  private solid(s: Solid, m: THREE.Matrix4, body: Body): void {
    if (s.box) body.box(m, s.box[0], s.box[1], s.box[2], s.box[3], THREE.MathUtils.degToRad(s.box[4] ?? 0), s.y[0], s.y[1], !!s.floor);
    if (s.circle) body.circle(m, s.circle[0], s.circle[1], s.circle[2], s.y[0], s.y[1], !!s.floor);
  }

  private *parts(parts: readonly Part[], pen: Pen, body: Body): Generator<void> {
    for (const p of parts) {
      for (const m of copies(p.repeat)) {
        const at = pen.at(m, p.near);
        if (p.is === 'use') yield* this.parts(this.f.modules![p.module], this.nested(p, at).at(new THREE.Matrix4(), false, p.swap), body);
        else if (p.is === 'group') yield* this.parts(p.parts, this.nested(p, at), body);
        else {
          this.part(p, at, body);
          yield;
        }
      }
    }
  }

  private part(p: Part, pen: Pen, body: Body): void {
    const { f } = this;
    const open = !!p.open;
    // Al planear solo cuenta la física: armar las formas para no guardarlas demoraba la entrada.
    const drawn = !isPlanning();
    switch (p.is) {
      case 'mass':
        if (drawn) mass(pen, p, f.openings ?? {});
        if (!open) this.block(p, pen, body);
        break;
      case 'slab':
        if (drawn) slab(pen, p);
        if (!open) this.floor(p, pen, body);
        break;
      case 'box': {
        const own = pen.at(frame(p.at, p.turn ?? 0, p.tilt));
        if (drawn) own.box(0, 0, 0, p.size[0], p.size[1], p.size[2], p.look);
        if (!open && !p.near) body.box(own.matrix, 0, 0, p.size[0] / 2, p.size[2] / 2, 0, 0, p.size[1], !!p.floor);
        break;
      }
      case 'bar':
        if (drawn) bar(pen, p);
        if (p.solid) for (let k = 1; k < p.path.length; k++) this.post(p.path[k - 1], p.path[k], p.r ?? Math.max(...(p.flat ?? [0.04])) / 2, pen, body);
        break;
      case 'wire':
        if (drawn) wire(pen, p, f.motifs ?? {});
        break;
      case 'rail':
        if (drawn) rail(pen, p);
        if (!open) this.fence(p, pen, body);
        break;
      case 'stairs':
        if (drawn) stairs(pen, p);
        if (!open) this.flight(p, pen, body);
        break;
      case 'roof':
        if (drawn) roof(pen, p);
        break;
      case 'plate':
        if (drawn) plate(pen, p);
        if (p.solid) {
          const points = trace(p.outline);
          const [us, ys] = [points.map((q) => q[0]), points.map((q) => q[1])];
          const [u0, u1] = [Math.min(...us), Math.max(...us)];
          body.box(pen.at(frame(p.at, p.turn ?? 0)).matrix, (u0 + u1) / 2, -p.thickness / 2, (u1 - u0) / 2, Math.max(p.thickness, f.wall) / 2, 0, Math.min(...ys), Math.max(...ys), false);
        }
        break;
      case 'turned':
        if (drawn) turned(pen, p);
        if (p.solid) {
          const ys = p.profile.map((q) => q[1]);
          body.circle(pen.matrix, p.at[0], p.at[2], Math.max(...p.profile.map((q) => q[0])), p.at[1] + Math.min(...ys), p.at[1] + Math.max(...ys), false);
        }
        break;
      case 'sail':
        if (drawn) sail(pen, p);
        break;
      case 'letters':
        if (drawn) letters(pen, p, FONTS[p.font]);
        break;
      case 'sign':
        this.sign(p, pen);
        break;
      case 'blades':
        if (drawn) blades(pen, p);
        if (!open) body.box(pen.at(frame(p.at, p.turn ?? 0)).matrix, 0, 0, p.size[0] / 2, Math.max(p.size[2], f.wall) / 2, 0, 0, p.size[1] + 0.4, false);
        break;
      case 'figure':
        this.figure(p, pen);
        break;
      case 'clock':
        this.faces.push(pen.at(frame(p.at, p.turn ?? 0)).matrix);
        this.hands = p;
        break;
    }
  }

  private nested(p: { at: number[]; turn?: number; tilt?: Point; mirror?: boolean }, pen: Pen): Pen {
    const m = frame(p.at, p.turn ?? 0, p.tilt);
    if (p.mirror) m.multiply(MIRROR);
    return pen.at(m);
  }

  /** Un macizo: el que nace en el suelo se trepa como un edificio; el que va en alto deja pasar por debajo. */
  private block(p: Mass, pen: Pen, body: Body): void {
    const { points } = outline(p.ring);
    const m = pen.matrix;
    body.area(m, points, () => p.y[0], () => p.y[1] - (p.parapet?.drop ?? 0), !!p.top);
  }

  private floor(p: Slab, pen: Pen, body: Body): void {
    const [gx, gz] = p.slope ?? [0, 0];
    const lift = (x: number, z: number): number => x * gx + z * gz;
    body.area(pen.matrix, outline(p.ring).points, (x, z) => p.y[0] + lift(x, z), (x, z) => p.y[1] + lift(x, z), p.floor !== false, p.hole);
  }

  /** Un poste: lo que ataja es su pie, y si va inclinado, cada tramo hasta donde llega una persona. */
  private post(a: readonly number[], b: readonly number[], r: number, pen: Pen, body: Body): void {
    const [low, high] = a[1] <= b[1] ? [a, b] : [b, a];
    const rise = high[1] - low[1];
    const lean = Math.hypot(high[0] - low[0], high[2] - low[2]);
    const n = Math.max(1, Math.ceil(lean / 0.5));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      body.circle(pen.matrix, low[0] + (high[0] - low[0]) * t, low[2] + (high[2] - low[2]) * t, Math.max(r, this.f.wall / 2), low[1] + (rise * k) / n, low[1] + (rise * (k + 1)) / n, false);
    }
  }

  private fence(p: Rail, pen: Pen, body: Body): void {
    for (let k = 1; k < p.path.length; k++) body.line(pen.matrix, p.path[k - 1], p.path[k], p.height);
  }

  private flight(p: Stairs, pen: Pen, body: Body): void {
    const [dx, dz] = [p.to[0] - p.from[0], p.to[2] - p.from[2]];
    const length = Math.hypot(dx, dz);
    const rise = (p.to[1] - p.from[1]) / p.steps;
    for (let k = 0; k < p.steps; k++) {
      const t = (k + 0.5) / p.steps;
      const top = p.from[1] + (k + 1) * rise;
      body.box(pen.matrix, p.from[0] + dx * t, p.from[2] + dz * t, length / p.steps / 2 + 0.02, p.width / 2, Math.atan2(dz, dx), p.solid ? p.from[1] : top - 0.25, top, true);
    }
  }

  private sign(p: Sign, pen: Pen): void {
    const own = pen.at(frame(p.at, p.turn ?? 0));
    const [w, h] = p.size;
    const z = this.kit.signOffset;
    const v = (x: number, y: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
    own.quad(v(-w / 2, 0), v(w / 2, 0), v(w / 2, h), v(-w / 2, h), 'letrero', 1, this.kit.signRect(p));
  }

  private figure(p: Figure, pen: Pen): void {
    pen.at(frame(p.at, p.turn ?? 0).scale(new THREE.Vector3(p.scale, p.scale, p.scale))).geometry(figureGeometry(p.file), p.look);
  }
}

export const PAVILION: PlaceType<PavilionFile> = {
  check,
  signs,
  lights,
  // Con el rumbo en 90 (se comprueba al armar), el marco del lugar es el del mundo corrido a su origen.
  clear: (f) => (f.clear ?? []).map((ring) => ring.map(([x, z]): Point => [x - f.origin[0], z - f.origin[1]])),
  build: (f, kit) => new PavilionBuilder(f, kit).build(),
};
