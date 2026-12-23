import * as THREE from 'three/webgpu';
import type { Finish } from '../render/monumentMaterial';
import type { SignFace } from '../render/signAtlas';
import { seedOf } from './downtown';
import { Batch, PATTERN, isPlanning, patternOf } from './monumentParts';
import type { PlaceKit, PlaceSite, PlaceType } from './placeKit';
import { type Facade, type FaceKit, type Glass, type Opening, type RingPoint, Strip, areaOf, buildFace, outlineOf } from './quarterFace';
import { type BronzeSet, bronzeMesh } from './quarterBronzes';
import { type Balcony, type Beam, type Crane, type Frame, type PartsKit, type Plate, type Post, type Rail, buildBalcony, buildBeam, buildCrane, buildFrame, buildPlate, buildPost, buildRail, cap, sides } from './quarterParts';
import { type PlacedSign, buildSign } from './towerBase';

/** Una cara de un cuerpo: los lados que cubre (varios seguidos con `smooth` van como una sola cara curva) y su fachada. */
export interface Face {
  edges: number[];
  smooth?: boolean;
  /** Una de `facades`, con otras filas o franjas de más. */
  style?: string;
  add?: Facade;
}

/** Un macizo de un edificio, del alto `y[0]` al `y[1]` sobre la base (0 = desde el suelo). */
export interface Mass {
  id?: string;
  ring: RingPoint[];
  y: number[];
  color: string;
  pattern?: string;
  scale?: number[];
  faces?: Face[];
  /** Antepecho: alto (el techo queda por debajo de `y[1]`) y grosor. */
  parapet?: number[];
  roof?: string;
  soffit?: string;
  /** Baranda corrida sobre el canto de la terraza: cuál y en qué lados. */
  rail?: { kind: string; edges: number[]; inset: number };
  /** No entra en la física (una pieza hueca o un adorno). */
  ghost?: boolean;
}

export interface QuarterBuilding {
  id: string;
  name: string;
  /** Altura del mundo de su planta baja. */
  base: number;
  /** De dónde sale su forma y su color, con fecha. */
  source: string;
  masses?: Mass[];
  balconies?: Balcony[];
  plates?: Plate[];
  posts?: Post[];
  beams?: Beam[];
  signs?: PlacedSign[];
  frame?: Frame;
  crane?: Crane;
}

/**
 * Un conjunto de edificios vecinos dibujados por sus fachadas (tipo `quarter`): cada uno son
 * macizos con pisos, vanos, franjas, balcones y aleros descritos en config/sites. Todos comparten
 * sus mallas (una por material) y su versión de lejos. Las plantas van en las coordenadas del plano
 * de niveles (metros del mundo, x al este y z al sur); `origin` es ese punto en el que está el lugar.
 */
export interface QuarterFile {
  name: string;
  sources: string[];
  origin: number[];
  clear: number[][][];
  /** Hasta dónde se ve lo chico y desde dónde entra la versión de lejos (m, al centro del conjunto). */
  detail: { near: number; far: number };
  /** Cuánto se entierran los muros bajo el suelo más bajo de la huella. */
  bury: number;
  /** Cuánto antes del cielo raso (m) deja de pasarse por debajo de un volumen en el aire. */
  under: number;
  colors: Record<string, string>;
  finishes: Record<string, Finish>;
  /** El acabado (de `finishes`) de lo calado: balaustres y mallas. */
  cutout: string;
  glasses: Record<string, Glass>;
  openings: Record<string, Opening>;
  facades: Record<string, Facade>;
  rails: Record<string, Rail>;
  buildings: QuarterBuilding[];
  /** Estatuas y bustos cercanos, ya hechos en un archivo aparte. */
  bronzes?: BronzeSet;
}

function check(f: QuarterFile, where: string): void {
  const need = (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`${where}: ${what}`);
  };
  need(f.sources?.length > 0 && f.origin?.length === 2 && f.detail?.near > 0 && f.detail.far > 0, 'faltan sources, origin o detail');
  need(Object.hasOwn(f.finishes, f.cutout), `acabado desconocido "${f.cutout}"`);
  for (const [k, g] of Object.entries(f.glasses)) need(Object.hasOwn(f.finishes, g.finish), `glasses.${k}: acabado desconocido "${g.finish}"`);
  for (const [k, o] of Object.entries(f.openings)) need(Object.hasOwn(f.glasses, o.glass) && o.h > 0 && o.panes?.length === 2, `openings.${k}: vidrio desconocido, alto o panes`);
  const facade = (d: Facade | undefined, at: string): void => {
    for (const r of d?.rows ?? []) {
      need(r.h > 0 && r.spans?.length > 0 && r.seq?.length > 0, `${at}: cada fila necesita h, spans y seq`);
      for (const o of r.seq) need(!o || Object.hasOwn(f.openings, o), `${at}: vano desconocido "${o}"`);
    }
  };
  for (const [k, d] of Object.entries(f.facades)) facade(d, `facades.${k}`);
  if (f.bronzes) need(Object.hasOwn(f.finishes, f.bronzes.finish) && f.bronzes.figures.every((b) => b.at?.length === 2 && Number.isFinite(b.y) && !!b.source), 'bronzes: acabado desconocido o una figura sin at, y o source');
  for (const b of f.buildings) {
    need(Number.isFinite(b.base) && !!b.source, `${b.id}: faltan base o source`);
    for (const m of b.masses ?? []) {
      need(m.ring.length >= 3 && m.y[1] > m.y[0], `${b.id}: un macizo necesita 3 puntos e y creciente`);
      for (const face of m.faces ?? []) {
        need(face.edges.every((e) => e >= 0 && e < m.ring.length), `${b.id}: lado fuera de la huella`);
        need(!face.style || Object.hasOwn(f.facades, face.style), `${b.id}: fachada desconocida "${face.style}"`);
        facade(face.add, b.id);
      }
    }
    for (const c of b.balconies ?? []) need(Object.hasOwn(f.rails, c.rail), `${b.id}: baranda desconocida "${c.rail}"`);
  }
}

/** Los búferes de una versión (de cerca o de lejos). */
interface Layer {
  stone: Batch;
  detail: Batch;
  rails: Batch;
  glass: Map<string, Batch>;
}

class QuarterBuilder {
  private readonly root: THREE.Group;
  private readonly site: PlaceSite;
  private readonly colors = new Map<string, THREE.Color>();

  constructor(
    private readonly f: QuarterFile,
    private readonly kit: PlaceKit,
  ) {
    // Las plantas van en coordenadas del plano: el grupo las corre al marco del lugar.
    this.root = new THREE.Group();
    this.root.name = `${kit.root.name}-edificios`;
    this.root.position.set(-f.origin[0], 0, -f.origin[1]);
    kit.root.add(this.root);
    const all = f.buildings.flatMap((b) => [...(b.masses ?? []).flatMap((m) => m.ring), ...(b.frame?.ring ?? [])]);
    const mid = (k: number): number => (Math.min(...all.map((p) => p[k])) + Math.max(...all.map((p) => p[k]))) / 2;
    this.site = kit.site(mid(0) - f.origin[0], mid(1) - f.origin[1]);
  }

  private color(name: string): THREE.Color {
    let c = this.colors.get(name);
    if (!c) {
      const hex = this.f.colors[name] ?? name;
      if (!hex.startsWith('#')) throw new Error(`${this.f.name}: color desconocido "${name}"`);
      c = new THREE.Color(hex);
      this.colors.set(name, c);
    }
    return c;
  }

  private ground(x: number, z: number): number {
    return this.kit.terrain(x - this.f.origin[0], z - this.f.origin[1]);
  }

  *build(): Generator<void> {
    const { f } = this;
    for (const lite of [false, true]) {
      const layer: Layer = { stone: new Batch(), detail: new Batch(), rails: new Batch(), glass: new Map() };
      for (const b of f.buildings) yield* this.building(b, layer, lite);
      const near = lite ? 'lejos' : 'cerca';
      const add = (batch: Batch, material: THREE.Material, name: string, shadow: boolean): THREE.Mesh | null => {
        if (batch.empty) return null;
        const mesh = new THREE.Mesh(batch.build(), material);
        mesh.name = `${this.root.name}-${near}-${name}`;
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        this.root.add(mesh);
        if (lite) this.site.far(mesh, f.detail.far);
        else this.site.near(mesh, name.startsWith('chico') ? f.detail.near : f.detail.far);
        return mesh;
      };
      add(layer.stone, this.kit.materials.stone, 'muros', true);
      yield;
      for (const [finish, batch] of layer.glass) add(batch, this.kit.finish(f.finishes[finish]), `vidrio-${finish}`, f.finishes[finish].opacity === undefined);
      yield;
      add(layer.detail, this.kit.materials.stone, 'chico', false);
      add(layer.rails, this.kit.finish(f.finishes[f.cutout]), f.buildings.some((b) => b.frame) ? 'calado' : 'chico-calado', false);
      yield;
    }
    if (f.bronzes) this.bronzes(f.bronzes);
  }

  /** Las estatuas llegan solas, después de armar el lugar: no lo demoran. */
  private bronzes(set: BronzeSet): void {
    const group = new THREE.Group();
    group.name = `${this.root.name}-bronces`;
    this.root.add(group);
    this.site.near(group, set.near);
    for (const b of set.figures) this.site.circle(b.at[0] - this.f.origin[0], b.at[1] - this.f.origin[1], b.solid, b.y + 1.9, false, b.y);
    if (isPlanning()) return;
    bronzeMesh(set, this.kit.finish(this.f.finishes[set.finish]), this.color(set.color))
      .then((mesh) => {
        mesh.name = group.name;
        group.add(mesh);
        mesh.matrixAutoUpdate = false;
        group.updateMatrixWorld(true);
      })
      .catch((err: unknown) => console.error(this.f.name, err));
  }

  private *building(b: QuarterBuilding, layer: Layer, lite: boolean): Generator<void> {
    const { f } = this;
    const top = Math.max(1, ...(b.masses ?? []).map((m) => m.y[1]), b.frame?.height ?? 0);
    const flood = (batch: Batch): Batch => {
      batch.flood.splice(0, 3, this.kit.flood, b.base, top);
      return batch;
    };
    const glass = (finish: string): Batch => {
      let g = layer.glass.get(finish);
      if (!g) layer.glass.set(finish, (g = new Batch()));
      return flood(g);
    };
    const common = { stone: flood(layer.stone), detail: flood(layer.detail), glass, color: (n: string) => this.color(n), lite, base: b.base };
    const face: FaceKit = { ...common, glasses: f.glasses, openings: f.openings, seed: seedOf(b.id) };
    const parts: PartsKit = { ...common, rails: flood(layer.rails), rail: (n) => f.rails[n] };
    for (const [k, m] of (b.masses ?? []).entries()) {
      this.mass(m, { ...face, seed: face.seed + k * 1000 }, parts);
      yield;
    }
    for (const p of b.plates ?? []) buildPlate(p, parts);
    for (const c of b.balconies ?? []) buildBalcony(c, parts);
    for (const p of b.posts ?? []) {
      buildPost(p, parts);
      if (lite || p.loose) continue;
      for (const [x, z] of p.at) {
        const half = Math.max(p.size[0], p.size[1] ?? 0) / 2;
        this.site.circle(x - f.origin[0], z - f.origin[1], half, b.base + p.y[1], false, b.base + p.y[0]);
      }
    }
    for (const p of b.beams ?? []) buildBeam(p, parts);
    if (b.frame) {
      buildFrame(b.frame, parts);
      if (!lite) this.block(b.frame.ring, b.base - f.bury, b.base + b.frame.height);
    }
    if (b.crane) buildCrane(b.crane, parts);
    for (const s of b.signs ?? []) {
      buildSign(s, { base: b.base, detail: layer.stone, signRect: (q) => this.kit.signRect(q), signOffset: this.kit.signOffset } as Parameters<typeof buildSign>[1]);
    }
  }

  private block(ring: readonly RingPoint[], y0: number, y1: number, open?: number): void {
    const [ox, oz] = this.f.origin;
    this.site.block(outlineOf(ring, 4).points.map((p) => new THREE.Vector3(p.x - ox, 0, p.y - oz)), y0, y1, undefined, open);
  }

  /** Un macizo: sus caras (con o sin fachada), el techo con su antepecho y, si está en el aire, el cielo raso. Al planear, solo lo que ataja. */
  private mass(m: Mass, kit: FaceKit, parts: PartsKit): void {
    const { points, first } = outlineOf(m.ring);
    const flip = areaOf(points) > 0;
    const [y0, y1] = m.y;
    const sunk = y0 === 0 ? Math.min(0, Math.min(...points.map((p) => this.ground(p.x, p.y))) - this.f.bury - kit.base) : y0;
    if (isPlanning()) {
      if (!m.ghost && !kit.lite) this.block(m.ring, kit.base + sunk, kit.base + y1, y0 > 0 ? kit.base + y0 - this.f.under : undefined);
      return;
    }
    const covered = new Set(m.faces?.flatMap((v) => v.edges));
    const faces: Face[] = [...(m.faces ?? []), ...m.ring.map((_, i) => i).filter((i) => !covered.has(i)).map((i) => ({ edges: [i] }))];
    const n = points.length;
    faces.forEach((v, j) => {
      const runs = v.smooth ? [v.edges] : v.edges.map((e) => [e]);
      runs.forEach((run, k) => {
        const from = first[run[0]];
        const last = run[run.length - 1];
        const to = last + 1 < first.length ? first[last + 1] : n;
        const count = (to > from ? to : to + n) - from;
        const pts = Array.from({ length: count + 1 }, (_, i) => points[(from + i) % n]);
        const before = points[(from + n - 1) % n];
        const after = points[(from + count + 1) % n];
        const strip = flip ? new Strip(pts.reverse(), after, before) : new Strip(pts, before, after);
        const style = v.style ? this.f.facades[v.style] : {};
        const add = v.add;
        const facade: Facade = add
          ? { ...style, ...add, rows: [...(style.rows ?? []), ...(add.rows ?? [])], belts: [...(style.belts ?? []), ...(add.belts ?? [])], ribs: [...(style.ribs ?? []), ...(add.ribs ?? [])], racks: [...(style.racks ?? []), ...(add.racks ?? [])], awnings: [...(style.awnings ?? []), ...(add.awnings ?? [])] }
          : style;
        buildFace(strip, facade, m, sunk, y1, { ...kit, seed: kit.seed + j * 97 + k * 31 });
      });
    });
    const base = kit.base;
    const [ph, pw] = m.parapet ?? [0, 0];
    const roof = base + y1 - ph;
    const wall = this.color(m.color);
    cap(kit.stone, points, roof, true, this.color(m.roof ?? m.color), { pattern: PATTERN.stucco, ao: ph ? 0.85 : 1 });
    if (y0 > 0) cap(kit.stone, points, base + y0, false, this.color(m.soffit ?? m.color), { ao: 0.6 });
    if (ph) {
      for (const s of sides(m.ring)) {
        s.flat(kit.stone, 0, s.length, base + y1, -pw, 0, true, wall);
        if (kit.lite) continue;
        const cut = s.breaks(0, s.length);
        for (let k = 0; k + 1 < cut.length; k++) kit.stone.quad(s.at(cut[k + 1], roof, -pw), s.at(cut[k], roof, -pw), s.at(cut[k], base + y1, -pw), s.at(cut[k + 1], base + y1, -pw), wall, { ao: 0.8 });
      }
    }
    if (m.rail) {
      const all = sides(m.ring);
      for (const i of m.rail.edges) buildRail(all[i], this.f.rails[m.rail.kind], roof, m.rail.inset, parts);
    }
    if (m.pattern) patternOf(m.pattern);
    if (!m.ghost && !kit.lite) this.block(m.ring, base + sunk, base + y1, y0 > 0 ? base + y0 - this.f.under : undefined);
  }
}

export const QUARTER: PlaceType<QuarterFile> = {
  check,
  signs: (f): SignFace[] => f.buildings.flatMap((b) => b.signs ?? []),
  lights: () => [],
  clear: (f) => f.clear.map((ring) => ring.map(([x, z]) => [x - f.origin[0], z - f.origin[1]])),
  build: (f, kit) => new QuarterBuilder(f, kit).build(),
};
