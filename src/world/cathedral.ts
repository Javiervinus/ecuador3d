import * as THREE from 'three/webgpu';
import glyphs from '../../config/glyphs.json';
import type { Finish } from '../render/monumentMaterial';
import { Face, facesOf } from './church';
import { type FigureShape, type Profile, archHole, archPath, figure, pointedHole, rectHole, roundHole, sweep, wall } from './classical';
import { arcadeHead, archivolt, finialCross, gablet, lace, lancetTracery, openSpire, pinnacle, pointedPanel, pointedRise, polygon, roseTracery, share } from './gothic';
import { Batch, type Glow, PATTERN, type Surface, colorsOf, glowOf, isPlanning } from './monumentParts';
import type { Glyph } from './pavilionShapes';
import type { PlaceKit, PlaceType } from './placeKit';
import { pave } from './street';

/**
 * Una catedral neogótica de dos torres (tipo `cathedral`, config/sites/<archivo>.json), hermana de la
 * iglesia de world/church.ts y armada con las mismas piezas (world/classical.ts y world/gothic.ts): el
 * pórtico de tres portadas con su terraza, el rosetón y la galería entre las torres, las agujas caladas, la
 * nave con sus capillas, el cimborrio y las alas de la curia. Marco local: origen al pie del centro del
 * pórtico, x hacia adentro (la fachada mira a −x) y z a la derecha de quien entra. Largos en m, alturas
 * desde la base (la mediana del suelo en `ground.samples`).
 */
export interface CathedralFile {
  name: string;
  /** De dónde salió cada forma y color, con su fecha. */
  sources: string[];
  clear: number[][][];
  /** El atrio, entre la vereda y las portadas: su contorno, cuánto sube sobre el terreno, la grilla y el dibujo. */
  forecourt: { ring: number[][]; lift: number; step: number; scale: number };
  ground: { samples: number[][]; bury: number; wall: number };
  detail: { near: number; sides: number; curve: number };
  finishes: { glass: Finish; rails: Finish };
  colors: Record<'wall' | 'trim' | 'roof' | 'slate' | 'glass' | 'stained' | 'void' | 'door' | 'gold' | 'red' | 'relief' | 'statue' | 'clock' | 'iron' | 'cross' | 'paving', string>;
  glow: Record<'glass' | 'stained' | 'clock' | 'gallery' | 'portal' | 'belfry', Glow>;
  profiles: { cornice: Profile; band: Profile; base: Profile; hood: Profile };
  /** Cuánto lo alumbran los reflectores en las torres y el cimborrio, respecto del resto. */
  floodTop: number;
  /** Pórtico: fondo, medio ancho, alto de la terraza; portadas [centro, luz, arranque, agudeza, arquivoltas, puertas, ancho de cada arquivolta], tras un labio de `lip`; `lintel`: el letrero de la puerta central, angostado por `wide`, con el borde de adentro de cada mitad en `at`; `pleats`: los pliegues del muro sobre la central [cada cuánto, hasta qué z]; baranda [alto, tramo]; festón [alto, tramo]. */
  porch: { depth: number; half: number; height: number; portals: number[][]; lip: number; lintel: { text: string; height: number; wide: number; at: number }[]; pleats: number[]; rail: number[]; lace: number[]; oculi: number[][] };
  /** Contrafuertes del pórtico: centros, [ancho, vuelo], pináculo [ancho, fuste, aguja] y el tabernáculo de su pie [ancho, vuelo, alto, gablete]. */
  piers: { at: number[]; size: number[]; pinnacle: number[]; niche: number[] };
  /** Lienzo del rosetón: plano (x), alto, nicho [centro, radio, hondura] y rosetón [radio, hojas, grosor]. */
  rose: { x: number; height: number; niche: number[]; window: number[] };
  /** Galería entre las torres: [piso, arranque, tope, vanos, hondura], su baranda [alto, tramo] y sus pináculos [ancho, alto]. */
  gallery: { arcade: number[]; rail: number[]; pinnacles: number[]; statue: number };
  tower: {
    /** Primera cara (x), lado, distancia del eje, alto del fuste. */
    at: number[];
    /** Contrafuertes de esquina: [ancho, vuelo] y a qué alturas llevan gablete [y, alto]. */
    corner: number[];
    gablets: number[][];
    /** Ventana de lancetas [luz, antepecho, arranque, agudeza] y su gablete [ancho, alto]. */
    window: number[];
    hood: number[];
    /** Reloj [altura, radio]. */
    clock: number[];
    /** Festón bajo el campanario: alto, tramo y altura de su pie. */
    lace: number[];
    /** Campanario: [piso, arranque, tope, vanos, hondura] y baranda [alto, tramo]. */
    belfry: number[];
    rail: number[];
    pinnacle: number[];
    /** Linterna de ocho lados: [pie, radio, alto, luz del vano, arranque]. */
    lantern: number[];
    /** Aguja: [radio abajo, arriba, alto, hileras, grosor, nervio, crochets], su remate [radio, alto, aguja] y cruz [alto, brazo, grosor, altura del brazo]. */
    spire: number[];
    cap: number[];
    cross: number[];
  };
  /**
   * Cuerpo: planta baja (naves laterales y capillas) y planta alta en cruz, sus alturas, el faldón que las une
   * [vuelo, alto], los brazos del techo (su borde de lado a lado y la punta de su cumbrera, que nace en el
   * crucero), la cumbrera y las ventanas apuntadas de cada una [luz, antepecho, arranque, tramo].
   */
  nave: { low: number[][]; lowHeight: number; lean: number[]; high: number[][]; arms: { line: number[][]; tip: number[] }[]; highHeight: number; ridge: number; windows: number[]; lowWindows: number[]; buttress: number[] };
  /** Cimborrio: centro, [pie, radio, alto, luz, arranque], pináculos [ancho, fuste, aguja], cuerpo de arriba [radio, alto], aguja [radio, alto] y la figura (alto). */
  crossing: { center: number[]; drum: number[]; pinnacle: number[]; upper: number[]; spire: number[]; statue: number };
  /** Alas de la curia: planta, pisos [pie de la ventana, alto], alto, vanos por cara y remate. */
  wings: { rect: number[]; height: number; parapet: number; rows: number[][]; window: number[]; bay: number; balcony: number[]; pinnacle: number[] }[];
  /** Verja del atrio: tramos, [alto], pilares [lado, alto, separación]. */
  fence: { runs: number[][][]; height: number; pillar: number[] };
  statue: FigureShape;
}

type V = THREE.Vector3;
const at = (x: number, y: number, z: number): THREE.Matrix4 => new THREE.Matrix4().makeTranslation(x, y, z);
const FRONT = Math.PI / 2;

const LETTERS = glyphs.bold as unknown as Record<string, Glyph>;

function check(f: CathedralFile, where: string): void {
  const need = (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`${where}: ${what}`);
  };
  need(typeof f.name === 'string' && f.sources?.length > 0, 'faltan "name" o las fuentes ("sources")');
  need(f.clear?.length > 0 && f.clear.every((r) => r.length > 2), '"clear" debe traer polígonos');
  need(f.ground?.samples.length > 0 && f.ground.wall > 0, 'faltan los puntos del terreno o "ground.wall"');
  need(f.nave.high.length > 2 && f.nave.low.length > 2 && f.nave.arms.every((a) => a.line.length > 3), 'la nave necesita sus plantas');
  need(f.porch.portals.every((p) => p.length === 7), 'cada portada: [centro, luz, arranque, agudeza, arquivoltas, puertas, ancho de arquivolta]');
  need(f.porch.lintel.every((l) => [...l.text].every((ch) => ch === ' ' || Object.hasOwn(LETTERS, ch))), 'al letrero del dintel le faltan letras: correr pipeline/textures/build_glyphs.py');
  need(f.wings.every((w) => w.rect.length === 4 && w.bay > 0), 'cada ala necesita su planta y un tramo > 0');
}

/** Vértices de un lote desde los que se pasa a malla. */
const PIECE = 8_000;

class CathedralBuilder {
  private readonly col: ReturnType<typeof colorsOf<keyof CathedralFile['colors']>>;
  private readonly stone = new Batch();
  private readonly detail = new Batch();
  private readonly glass = new Batch();
  private readonly rails = new Batch();
  private readonly stucco: Surface = { pattern: PATTERN.stucco };
  private readonly panes: THREE.Material;
  private readonly bars: THREE.Material;
  private readonly base: number;
  /** Las esferas de los relojes: sus agujas marcan la hora del juego. */
  private readonly dials: THREE.Matrix4[] = [];

  constructor(
    private readonly f: CathedralFile,
    private readonly kit: PlaceKit,
  ) {
    this.col = colorsOf(f.colors);
    this.panes = kit.finish(f.finishes.glass);
    this.bars = kit.finish({ ...f.finishes.rails, cutout: true });
    const heights = f.ground.samples.map(([x, z]) => kit.terrain(x, z)).sort((a, b) => a - b);
    this.base = heights[Math.floor(heights.length / 2)];
  }

  *build(): Generator<void> {
    this.solids();
    // Al planear solo cuenta la física.
    if (isPlanning()) return;
    yield;
    this.flood(1, this.f.tower.lantern[0]);
    for (const part of [this.porch(), this.rose(), this.gallery(), this.tower(-1), this.tower(1), this.nave(), this.wings(), this.crossing(), this.fence()]) {
      for (const _ of part) {
        yield;
        yield* this.flush(PIECE);
      }
    }
    const court = this.f.forecourt;
    pave(this.stone, court.ring, (x, z) => this.kit.terrain(x, z) + court.lift, court.step, this.col.paving, { pattern: PATTERN.pavers, scale: [court.scale, court.scale] });
    yield;
    const { kit, f } = this;
    const dial = f.tower.clock[1];
    kit.clock(this.dials, { hour: [0.1, dial * 0.5], minute: [0.07, dial * 0.74], thickness: 0.03, color: f.colors.void });
    yield* this.flush(0);
  }

  /** Pasa a mallas los lotes con más de `limit` vértices: así ninguno crece hasta costar un cuadro entero. */
  private *flush(limit: number): Generator<void> {
    const { kit, f } = this;
    for (const [batch, name, material, shadow, near] of [
      [this.stone, 'stone', kit.materials.stone, true, false],
      [this.glass, 'glass', this.panes, false, false],
      [this.detail, 'detail', kit.materials.stone, false, true],
      [this.rails, 'rails', this.bars, false, true],
    ] as const) {
      if (batch.vertices <= limit) continue;
      const mesh = new THREE.Mesh(batch.build(), material);
      mesh.name = `${kit.root.name}-${name}`;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      kit.root.add(mesh);
      if (near) kit.near(mesh, f.detail.near);
      yield;
    }
  }

  /** Reflectores de lo que se arme desde ahora: fuerza respecto del lugar, pie y alto. */
  private flood(share: number, height: number, foot = 0): void {
    for (const b of [this.stone, this.detail, this.glass, this.rails]) b.flood.splice(0, 3, this.kit.flood * share, this.base + foot, height);
  }

  private put(g: THREE.BufferGeometry, m: THREE.Matrix4, color: THREE.Color, surface: Surface = {}, batch = this.stone): void {
    const shared = share(g, !!surface.pattern);
    batch.geometry(shared, m, color, surface);
    shared.dispose();
  }

  private box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: THREE.Color, surface: Surface = this.stucco, batch = this.stone): void {
    batch.box(at((x0 + x1) / 2, this.base + (y0 + y1) / 2, (z0 + z1) / 2), x1 - x0, y1 - y0, z1 - z0, color, surface);
  }

  private block(ring: readonly (readonly number[])[], top: number): void {
    this.kit.block(
      ring.map(([x, z]) => new THREE.Vector3(x, 0, z)),
      this.base - this.f.ground.bury,
      this.base + top,
    );
  }

  private rect(x0: number, x1: number, z0: number, z1: number, top: number): void {
    this.block(
      [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ],
      top,
    );
  }

  /** Techo plano de un rectángulo. */
  private deck(x0: number, x1: number, y: number, z0: number, z1: number, color = this.col.roof): void {
    const p = (x: number, z: number): V => new THREE.Vector3(x, this.base + y, z);
    this.stone.quad(p(x0, z1), p(x1, z1), p(x1, z0), p(x0, z0), color, this.stucco);
  }

  private molding(points: number[][], y: number, profile: Profile, color = this.col.trim, closed = false): void {
    this.put(sweep(points.map(([x, z]) => new THREE.Vector3(x, this.base + y, z)), new THREE.Vector3(0, 1, 0), profile, { closed }), new THREE.Matrix4(), color);
  }

  /** Moldura alrededor de un vano apuntado de la cara `face`. */
  private hood(face: Face, u: number, y0: number, width: number, impost: number, sharp: number, o = 0, batch = this.stone): void {
    this.put(sweep(archPath(u, y0, width, impost, sharp, Math.max(4, Math.round(width * 1.4))), new THREE.Vector3(0, 0, 1), this.f.profiles.hood), face.m(0, 0, o), this.col.trim, {}, batch);
  }

  /** Baranda gótica de u0 a u1 en la cara: dos rieles, montantes y una puntita cada tanto. */
  private balustrade(face: Face, u0: number, u1: number, y: number, height: number, bay: number, o: number): void {
    const { trim } = this.col;
    const length = u1 - u0;
    const n = Math.max(1, Math.round(length / bay));
    for (const [h, t] of [
      [0.08, 0.16],
      [height - 0.08, 0.16],
    ])
      this.stone.box(face.m((u0 + u1) / 2, y + h, o), length, t, 0.2, trim);
    for (let k = 0; k <= n; k++) {
      const u = u0 + (length * k) / n;
      this.detail.box(face.m(u, y + height / 2, o), 0.12, height, 0.14, trim);
      if (k === n) break;
      // Cuadrifolio de cada tramo.
      const r = Math.min(length / n, height) * 0.3;
      this.put(new THREE.TorusGeometry(r, 0.05, 3, 8), face.m(u + length / n / 2, y + height / 2, o), trim, {}, this.detail);
    }
  }

  /** Lienzo de festones pegado a la cara de u0 a u1. */
  private lace(face: Face, u0: number, u1: number, y: number, [height, pitch]: number[], o = 0): void {
    this.put(lace(u1 - u0, height, pitch, 0.1, 2), face.m(u0, y, o), this.col.trim, {}, this.detail);
    this.stone.box(face.m((u0 + u1) / 2, y + height + 0.12, o + 0.08), u1 - u0, 0.24, 0.24, this.col.trim);
  }

  private figure(x: number, y: number, z: number, height: number, color: THREE.Color, batch = this.stone): void {
    // La figura mira a +z: hacia la calle (−x).
    this.put(figure(height, this.f.statue, 8).geometry, at(x, this.base + y, z).multiply(new THREE.Matrix4().makeRotationY(-FRONT)), color, {}, batch);
  }

  // ---------------------------------------------------------------- pórtico

  private *porch(): Generator<void> {
    const { f, col } = this;
    const P = f.porch;
    const { curve } = f.detail;
    const face = facesOf(0, P.depth, -P.half, P.half, this.base)[0];
    const c = P.half;
    // El muro con sus tres bocas (abiertas desde el suelo) y los óculos.
    const shape = new THREE.Shape([new THREE.Vector2(P.half * 2, P.height), new THREE.Vector2(0, P.height), new THREE.Vector2(0, -f.ground.bury)]);
    const mouths = [...P.portals].sort((a, b) => a[0] - b[0]);
    for (const [z, span, impost, sharp] of mouths) for (const p of archPath(c + z, -f.ground.bury, span, impost, sharp, curve)) shape.lineTo(p.x, p.y);
    shape.lineTo(P.half * 2, -f.ground.bury);
    for (const [z, y, r] of P.oculi) shape.holes.push(roundHole(c + z, y, r));
    const first = P.lip;
    const front = new THREE.ExtrudeGeometry(shape, { depth: first, bevelEnabled: false, curveSegments: curve }).translate(0, 0, -first);
    yield;
    this.put(front, face.m(0, 0, 0), col.wall, this.stucco);
    yield;
    // Los costados y la terraza.
    for (const z of [-P.half, P.half]) this.box(first, P.depth + 0.2, -f.ground.bury, P.height, Math.min(z, z - Math.sign(z) * 0.4), Math.max(z, z - Math.sign(z) * 0.4), col.wall);
    this.deck(0, P.depth + 0.2, P.height, -P.half, P.half);
    for (const portal of P.portals) {
      yield;
      yield* this.portal(face, c, portal);
    }
    yield;
    for (const [z, y, r] of P.oculi) {
      this.put(new THREE.CircleGeometry(r, 16), face.m(c + z, y, -0.35), col.stained, { glow: glowOf(f.glow.stained) }, this.glass);
      this.put(new THREE.TorusGeometry(r + 0.08, 0.12, 6, 20), face.m(c + z, y, 0), col.trim);
    }
    // Pliegues del muro, de la faja al arco de la portada central.
    const [pitch, reach] = P.pleats;
    const [, span, impost, sharp] = P.portals[0];
    const r = span * sharp;
    for (let k = -Math.floor(reach / pitch); k <= reach / pitch; k++) {
      const z = k * pitch;
      const rise = Math.sqrt(Math.max(0, (r + 0.5) ** 2 - (Math.abs(z) + r - span / 2) ** 2));
      const top = P.height - P.lace[0] - 0.2;
      if (top - impost - rise > 0.1) this.detail.box(face.m(c + z, (top + impost + rise) / 2, 0.03), 0.1, top - impost - rise, 0.07, col.trim);
    }
    // Faja de festones y baranda de la terraza, entre los contrafuertes.
    const [lh] = P.lace;
    const edges = f.piers.at.map((z) => c + z).sort((a, b) => a - b);
    const half = f.piers.size[0] / 2;
    for (let k = 0; k + 1 < edges.length; k++) {
      this.lace(face, edges[k] + half, edges[k + 1] - half, P.height - lh - 0.25, P.lace, 0.02);
      yield;
      this.balustrade(face, edges[k] + half, edges[k + 1] - half, P.height, P.rail[0], P.rail[1], -0.15);
    }
    for (const side of facesOf(0, P.depth, -P.half, P.half, this.base).filter((_, k) => k % 2)) {
      yield;
      this.lace(side, 0, P.depth, P.height - lh - 0.25, P.lace, 0.02);
      this.balustrade(side, 0, P.depth, P.height, P.rail[0], P.rail[1], -0.15);
    }
    for (const z of f.piers.at) {
      yield;
      yield* this.pier(z);
    }
    yield;
  }

  /** Una portada: arquivoltas escalonadas sobre sus jambas de columnillas, el tímpano y las puertas. */
  private *portal(face: Face, c: number, [z, span, impost, sharp, steps, doors, narrow]: number[]): Generator<void> {
    const { f, col } = this;
    const first = f.porch.lip;
    const { curve, sides } = f.detail;
    const u = c + z;
    const depth = (f.porch.depth - first) / steps;
    const portal = glowOf(f.glow.portal);
    let w = span;
    this.hood(face, u, impost, span + 0.1, impost, sharp);
    yield;
    for (let k = 0; k < steps; k++) {
      const o = -first - k * depth;
      const next = w - narrow * 2;
      // Hacia adentro, menos cielo.
      const deep: Surface = { ao: 0.92 - (0.34 * k) / steps, glow: portal };
      this.put(archivolt(w + 0.02, next, impost, sharp, depth + (k === steps - 1 ? 0.05 : 0), curve), face.m(u, 0, o), col.gold, deep);
      this.put(sweep(archPath(0, impost, next, impost, sharp, curve), new THREE.Vector3(0, 0, 1), [[0, 0], [0.12, 0], [0.12, 0.1], [0, 0.1]]), face.m(u, 0, o), col.relief, deep, this.detail);
      this.foliage(face, u, o, impost, w, next, sharp, k % 2 ? col.relief : col.gold, deep);
      yield;
      const shaft = k < steps / 3 ? col.red : col.gold;
      for (const s of [-1, 1]) {
        const x = u + (s * (w + next)) / 4;
        const jw = (w - next) / 2;
        // Zócalo de arquillos, y la jamba con su columnilla.
        this.stone.box(face.m(x, (1.9 - f.ground.bury) / 2, o - depth / 2), jw, 1.9 + f.ground.bury, depth, col.red, deep);
        this.stone.box(face.m(x, (1.9 + impost) / 2, o - depth / 2), jw, impost - 1.9, depth, shaft, { ...deep, ao: 0.62 });
        this.put(pointedPanel(jw * 0.72, 0.3, 1.25, 0.9, 3), face.m(x, 0, o + 0.02), col.gold, deep, this.detail);
        this.put(new THREE.CylinderGeometry(jw * 0.36, jw * 0.36, impost - 2.2, sides / 2, 1, true), face.m(x - s * jw * 0.2, (impost + 1.9) / 2, o + jw * 0.1), shaft, deep, this.detail);
        this.stone.box(face.m(x - s * 0.04, impost - 0.12, o - depth / 2 + 0.06), jw + 0.1, 0.3, depth + 0.12, col.red, deep);
        this.stone.box(face.m(x - s * 0.04, 1.95, o - depth / 2 + 0.06), jw + 0.1, 0.18, depth + 0.12, col.red, deep);
      }
      w = next;
      yield;
    }
    // Fondo: el tímpano labrado, el dintel y las hojas de madera.
    const o = -f.porch.depth + 0.02;
    const lintel = impost + 0.15;
    const inside: Surface = { ao: 0.72, glow: portal };
    this.put(pointedPanel(w + 0.1, lintel, Math.max(impost, lintel), sharp, curve), face.m(u, 0, o + 0.04), col.relief, inside);
    yield;
    for (const _ of this.tympanum(face, u, o + 0.05, lintel, w, pointedRise(w, sharp), inside)) yield;
    this.stone.box(face.m(u, lintel - 0.18, o + 0.1), w, 0.4, 0.24, col.trim, { glow: portal });
    if (doors > 1) for (const [half, line] of f.porch.lintel.entries()) {
      yield;
      this.lettering(line, half ? 1 : -1, face.m(u, lintel - 0.18 - line.height / 2, o + 0.225));
    }
    yield;
    const post = 0.34;
    const dw = (w - post * (doors + 1)) / doors;
    for (let k = 0; k <= doors; k++) this.stone.box(face.m(u - w / 2 + post / 2 + k * (dw + post), (lintel - 0.38) / 2, o + 0.12), post, lintel - 0.38, 0.28, col.trim, { glow: portal });
    for (let k = 0; k < doors; k++) {
      const x = u - w / 2 + post + k * (dw + post) + dw / 2;
      const h = lintel - 0.38;
      this.stone.box(face.m(x, h / 2, o), dw, h, 0.06, col.door, { ao: 0.75 });
      for (const s of [-1, 1]) for (const [y0, y1] of [[0.25, 0.4], [0.45, 0.92]]) this.detail.box(face.m(x + (s * dw) / 4, (h * (y0 + y1)) / 2, o + 0.05), dw * 0.36, h * (y1 - y0), 0.05, col.door, { ao: 0.9 });
    }
    // En el parteluz, la figura del santo bajo su doselete.
    if (doors > 1) {
      this.figure(f.porch.depth - 0.42, 1.95, z, 1.5, col.statue, this.detail);
      this.stone.box(face.m(u, 0.975, o + 0.4), 0.42, 1.95, 0.42, col.trim, { glow: portal });
      this.put(pinnacle(0.42, 0.14, 0.4, 0), face.m(u, 3.5, o + 0.42), col.trim, { glow: portal }, this.detail);
    }
  }

  /** Hojas labradas a lo largo de una arquivolta: dados girados, uno cada 45 cm. */
  private foliage(face: Face, u: number, o: number, impost: number, outer: number, inner: number, sharp: number, color: THREE.Color, surface: Surface): void {
    const path = archPath(0, impost, (outer + inner) / 2, impost, sharp, 24);
    const size = (outer - inner) * 0.24;
    let left = 0.2;
    for (let k = 1; k < path.length; k++) {
      const [a, b] = [path[k - 1], path[k]];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const turn = new THREE.Matrix4().makeRotationZ(Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 4);
      for (; left < length; left += 0.45) {
        const t = left / length;
        this.detail.box(face.m(u + a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, o).multiply(turn), size, size, 0.12, color, surface);
      }
      left -= length;
    }
  }

  /** Tímpano: un medallón arriba con su figura y dos arcos abajo, cada uno con el suyo. */
  private *tympanum(face: Face, u: number, o: number, y: number, w: number, rise: number, surface: Surface): Generator<void> {
    const { relief, gold, trim } = this.col;
    const ring = (du: number, dy: number, r: number): void => {
      this.put(new THREE.TorusGeometry(r, r * 0.13, 5, 18), face.m(u + du, y + dy, o), trim, surface, this.detail);
      this.put(new THREE.CircleGeometry(r, 18), face.m(u + du, y + dy, o + 0.01), gold, { ...surface, ao: 0.55 }, this.detail);
      for (const [x, h, s] of [[0, 0.42, 0.24], [0, -0.12, 0.42], [-0.32, -0.3, 0.26], [0.32, -0.3, 0.26]]) this.put(new THREE.SphereGeometry(r * s, 7, 5).scale(0.8, 1.15, 0.4), face.m(u + du + x * r, y + dy + h * r, o + 0.02), relief, surface, this.detail);
    };
    ring(0, rise * 0.68, w * 0.125);
    yield;
    for (const s of [-1, 1]) {
      const du = s * w * 0.215;
      this.put(sweep(archPath(du, y + 0.24, w * 0.4, y + 0.3, 0.8, 6), new THREE.Vector3(0, 0, 1), [[0, 0], [0.09, 0], [0.09, 0.08], [0, 0.08]]), face.m(u, 0, o - 0.02), trim, surface, this.detail);
      ring(du, rise * 0.36, w * 0.085);
      for (const t of [-1, 1]) ring(du + t * w * 0.095, rise * 0.15, w * 0.045);
      yield;
    }
  }

  /** Letras pintadas sobre el dintel: de `m` hacia el lado `side`, con el borde de adentro en `line.at`. */
  private lettering(line: CathedralFile['porch']['lintel'][number], side: number, m: THREE.Matrix4): void {
    const gap = 0.12;
    const list = [...line.text].map((c) => (c === ' ' ? { w: 0.28, shapes: [] } : LETTERS[c]));
    const em = line.height * line.wide;
    const total = (list.reduce((sum, g) => sum + g.w + gap, 0) - gap) * em;
    let x = side > 0 ? line.at : line.at - total;
    for (const glyph of list) {
      for (const { o, h } of glyph.shapes) {
        const path = (points: readonly (readonly number[])[]): THREE.Vector2[] => points.map(([px, py]) => new THREE.Vector2(x + px * em, py * line.height));
        const shape = new THREE.Shape(path(o));
        for (const hole of h ?? []) shape.holes.push(new THREE.Path(path(hole)));
        this.put(new THREE.ShapeGeometry(shape), m, this.col.statue, {}, this.detail);
      }
      x += (glyph.w + gap) * em;
    }
  }

  /** Contrafuerte del pórtico: pilar, pináculo y, a su pie, el tabernáculo rojo con un evangelista. */
  private *pier(z: number): Generator<void> {
    const { f, col } = this;
    const [w, out] = f.piers.size;
    const [pw, shaft, spire] = f.piers.pinnacle;
    const [nw, no, nh, gable] = f.piers.niche;
    const top = f.porch.height;
    this.box(-out, 0.4, -f.ground.bury, top, z - w / 2, z + w / 2, col.wall);
    const face = facesOf(-out, 0.4, z - w / 2, z + w / 2, this.base)[0];
    // Las aristas blancas del pilar y su corona de gabletes.
    for (const u of [0.09, w / 2, w - 0.09]) this.stone.box(face.m(u, (nh + top) / 2, 0.05), 0.14, top - nh, 0.12, col.trim);
    for (const y of [top * 0.62, top]) for (const fc of facesOf(-out, 0.4, z - w / 2, z + w / 2, this.base)) this.put(gablet(fc.length * 1.06, 1.35, 0.16, 0.14), fc.m(fc.length / 2, y - 0.6, 0.02), col.trim);
    this.put(pinnacle(pw, shaft, spire, 6), at(-out + pw * 0.7, this.base + top, z), col.trim);
    yield;
    // Tabernáculo.
    const n0 = -out - no;
    const golden: Surface = { glow: glowOf(f.glow.portal).multiplyScalar(0.5) };
    this.box(n0, -out, -f.ground.bury, 2.0, z - nw / 2, z + nw / 2, col.red, golden);
    this.box(n0 - 0.06, -out, 2.0, 2.2, z - nw / 2 - 0.06, z + nw / 2 + 0.06, col.gold, golden);
    this.box(-out - 0.12, -out, 2.2, nh, z - nw / 2, z + nw / 2, col.red, golden);
    for (const s of [-1, 1]) this.put(new THREE.CylinderGeometry(0.1, 0.1, nh - 2.2, 7), at(n0 + 0.12, this.base + (nh + 2.2) / 2, z + s * (nw / 2 - 0.12)), col.gold, golden);
    const niche = facesOf(n0, -out, z - nw / 2, z + nw / 2, this.base)[0];
    this.put(gablet(nw + 0.24, gable, no * 0.9, 0.16), niche.m(nw / 2, nh - 0.1, -no * 0.85), col.trim);
    this.put(pointedPanel(nw * 0.72, nh, nh, 0.8, 4), niche.m(nw / 2, -0.1, 0.03), col.red, golden, this.detail);
    this.figure(n0 + no / 2, 2.2, z, nh - 2.9, col.statue, this.detail);
    for (let k = 0; k < 2; k++) this.put(new THREE.ShapeGeometry(new THREE.Shape(archPath(0, 0.25, nw * 0.36, 1.35, 0.8, 4).map((p) => new THREE.Vector2(p.x, p.y)))), niche.m(nw * (0.27 + k * 0.46), 0, 0.015), col.gold, golden, this.detail);
  }

  // ---------------------------------------------------------------- rosetón y galería

  private *rose(): Generator<void> {
    const { f, col } = this;
    const R = f.rose;
    const [tx, side, off] = f.tower.at;
    const half = off - side / 2;
    const [ny, nr, nd] = R.niche;
    const [r, petals, thick] = R.window;
    const face = facesOf(R.x, tx + side, -half, half, this.base)[0];
    const { curve } = f.detail;
    // El lienzo, abierto en un gran arco ciego.
    const y0 = f.porch.height;
    this.put(wall(0, half * 2, y0, R.height, nd, [], [archHole(half, y0 + 0.3, nr * 2, ny)], curve * 2), face.m(0, 0, 0), col.wall, this.stucco);
    yield;
    this.put(sweep(archPath(half, y0 + 0.3, nr * 2, ny, 0.5, curve * 2), new THREE.Vector3(0, 0, 1), f.profiles.hood), face.m(0, 0, 0), col.trim);
    const back = new THREE.Shape(archPath(0, y0, nr * 2 + 0.2, ny, 0.5, curve * 2).map((p) => new THREE.Vector2(p.x, p.y)));
    back.holes.push(roundHole(0, ny, r));
    this.put(new THREE.ShapeGeometry(back, curve * 4), face.m(half, 0, -nd + 0.01), col.wall, this.stucco);
    yield;
    // Vitral oscuro de día, encendido de noche, y su tracería.
    this.put(new THREE.CircleGeometry(r, 40), face.m(half, ny, -nd - 0.25), col.stained, { glow: glowOf(f.glow.stained), pattern: PATTERN.glazing, scale: [18, 18] }, this.glass);
    const tracery = yield* roseTracery(r, petals, thick, curve);
    yield;
    this.put(tracery, face.m(half, ny, -nd - 0.2), col.relief);
    yield;
    this.put(new THREE.TorusGeometry(r + 0.12, 0.2, 6, 40), face.m(half, ny, -nd + 0.05), col.trim);
    this.box(R.x + nd + 0.3, tx + side, y0, R.height, -half, half, col.wall);
    this.molding([[R.x, half], [R.x, -half]], R.height - 0.5, f.profiles.band);
  }

  private *gallery(): Generator<void> {
    const { f, col } = this;
    const G = f.gallery;
    const [tx, side, off] = f.tower.at;
    const half = off - side / 2;
    const [floor, impost, top, bays, depth] = G.arcade;
    const face = facesOf(f.rose.x, tx + side, -half, half, this.base)[0];
    const light: Surface = { glow: glowOf(f.glow.gallery) };
    const length = half * 2;
    this.arcade(face, 0, length, G.arcade, col.trim);
    yield;
    this.box(f.rose.x + depth, tx + side, floor, top, -half, half, col.wall, { ...this.stucco, ...light, ao: 0.7 });
    this.deck(f.rose.x, tx + side, top, -half, half);
    this.deck(f.rose.x, f.rose.x + depth, floor + 0.01, -half, half, col.wall);
    yield;
    // Puerta al fondo, y la baranda con sus agujitas.
    this.stone.box(face.m(half, floor + (impost - floor) / 2, -depth + 0.03), length / bays / 1.6, impost - floor, 0.06, col.void);
    this.molding([[f.rose.x, half], [f.rose.x, -half]], top - 0.35, f.profiles.band);
    this.balustrade(face, 0, length, top + 0.4, G.rail[0], G.rail[1], 0);
    yield;
    const [pw, ph] = G.pinnacles;
    const n = Math.round(length / 1.1);
    const small = share(pinnacle(pw, G.rail[0] + 0.4, ph, 0), false);
    for (let k = 0; k <= n; k++) this.stone.geometry(small, face.m((length * k) / n, top + 0.4, 0), col.trim);
    small.dispose();
    this.stone.box(face.m(half, top + 0.9, -0.5), 0.8, 1.6, 0.8, col.trim);
    this.figure(f.rose.x + 0.5, top + 1.7, 0, G.statue, col.statue);
  }

  /** Vanos apuntados sobre columnillas en la cara, de u0 a u1: [piso, arranque, tope, vanos, hondura]. */
  private arcade(face: Face, u0: number, u1: number, [floor, impost, top, bays]: number[], color: THREE.Color): void {
    const w = (u1 - u0) / bays;
    const r = Math.min(0.15, w * 0.11);
    this.put(arcadeHead(u1 - u0, bays, impost, top, r * 2.2, 0.8, 0.35, 4), face.m(u0, 0, 0), this.col.wall, this.stucco);
    const shaft = new THREE.CylinderGeometry(r, r, impost - floor, 7, 1, true);
    for (let k = 0; k <= bays; k++) {
      this.stone.geometry(shaft, face.m(u0 + k * w, (floor + impost) / 2, -0.17), color);
      this.stone.box(face.m(u0 + k * w, impost, -0.17), r * 2.7, 0.22, 0.4, color);
      this.detail.box(face.m(u0 + k * w, floor + 0.12, -0.17), r * 2.7, 0.24, 0.4, color);
    }
    shaft.dispose();
    for (let k = 0; k < bays; k++) this.put(sweep(archPath(u0 + (k + 0.5) * w, impost, w - r * 2.2, impost, 0.8, 4), new THREE.Vector3(0, 0, 1), [[0, 0], [0.1, 0], [0.1, 0.07], [0, 0.07]]), face.m(0, 0, 0), color, {}, this.detail);
  }

  // ---------------------------------------------------------------- torres

  private *tower(sideOf: number): Generator<void> {
    const { f, col } = this;
    const T = f.tower;
    const [x0, side, off, height] = T.at;
    const { curve } = f.detail;
    const cz = sideOf * off;
    const cx = x0 + side / 2;
    const z0 = cz - side / 2;
    const [cw, cd] = T.corner;
    const [ww, sill, impost, sharp] = T.window;
    const [clockY, clockR] = T.clock;
    const [bf, , btop, , bdepth] = T.belfry;
    const faces = facesOf(x0, x0 + side, z0, z0 + side, this.base);
    // La cara que da a la nave no lleva vanos abajo: la tapa el cuerpo.
    for (const [i, face] of faces.entries()) {
      const inner = i === (sideOf > 0 ? 3 : 1);
      const mid = side / 2;
      const open = !inner && i !== 2;
      this.put(wall(0, side, -f.ground.bury, height, 0.5, [], open ? [pointedHole(mid, sill, ww, impost, sharp)] : [], curve), face.m(0, 0, 0), col.wall, this.stucco);
      if (open) {
        yield;
        const apex = impost + pointedRise(ww, sharp);
        this.put(pointedPanel(ww, sill, impost, sharp, curve), face.m(mid, 0, -0.42), col.stained, { glow: glowOf(f.glow.glass), pattern: PATTERN.glazing, scale: [3, 3] }, this.glass);
        this.put(lancetTracery(ww, sill, impost, sharp, 0.13, 0.18, 5), face.m(mid, 0, -0.35), col.trim);
        this.hood(face, mid, sill, ww + 0.1, impost, sharp);
        this.stone.box(face.m(mid, sill - 0.15, 0.12), ww + 1.2, 0.3, 0.34, col.trim);
        // Marco con agujitas a los lados y su gablete con florón.
        const [hw, hh] = T.hood;
        for (const s of [-1, 1]) {
          this.stone.box(face.m(mid + (s * hw) / 2, (sill - 1.6 + impost) / 2, 0.08), 0.16, impost - sill + 1.6, 0.16, col.trim);
          this.put(pinnacle(0.2, 0.5, 1.5, 0), face.m(mid + (s * hw) / 2, impost, 0.12), col.trim);
        }
        this.put(sweep([new THREE.Vector3(-hw / 2 + 0.25, impost + 0.7, 0), new THREE.Vector3(0, impost + hh, 0), new THREE.Vector3(hw / 2 - 0.25, impost + 0.7, 0)], new THREE.Vector3(0, 0, 1), [[0, 0], [0.16, 0], [0.16, 0.14], [0, 0.14]]), face.m(mid, 0, 0), col.trim);
        this.put(pinnacle(0.18, 0.1, 0.9, 2), face.m(mid, Math.max(impost + hh, apex) - 0.1, 0.1), col.trim);
      }
      yield;
      if (open) this.clock(face, mid, clockY, clockR);
      this.lace(face, cw, side - cw, T.lace[2], T.lace);
      yield;
      // Campanario abierto, baranda y contrafuertes de las esquinas.
      this.arcade(face, cw * 0.8, side - cw * 0.8, T.belfry, col.trim);
      this.balustrade(face, cw, side - cw, btop + 0.35, T.rail[0], T.rail[1], -0.1);
      yield;
      for (const u of [cw / 2, side - cw / 2]) {
        this.stone.box(face.m(u, (btop - f.ground.bury) / 2, cd / 2), cw, btop + f.ground.bury, cd, col.wall, this.stucco);
        for (const du of [-cw / 2 + 0.07, cw / 2 - 0.07]) this.stone.box(face.m(u + du, (btop + f.porch.height) / 2, cd + 0.04), 0.13, btop - f.porch.height, 0.1, col.trim);
        for (const [gy, gh] of T.gablets) this.put(gablet(cw + 0.24, gh, 0.22, 0.13), face.m(u, gy, cd), col.trim);
      }
      yield;
    }
    // Interior del campanario, en sombra; de noche, encendido.
    const core = bdepth + 0.2;
    this.box(x0 + 0.5, x0 + side - 0.5, bf - 0.3, bf, z0 + 0.5, z0 + side - 0.5, col.wall);
    this.box(x0 + core, x0 + side - core, bf, btop, z0 + core, z0 + side - core, col.wall, { ao: 0.45, glow: glowOf(f.glow.belfry) });
    for (const sx of [0, 1]) for (const sz of [0, 1]) this.box(x0 + (sx ? side - cw : 0), x0 + (sx ? side : cw), bf - 1, btop, z0 + (sz ? side - cw : 0), z0 + (sz ? side : cw), col.wall);
    this.deck(x0 - cd, x0 + side + cd, btop + 0.36, z0 - cd, z0 + side + cd);
    const e = cd + 0.02;
    const ring = [[x0 - e, z0 - e], [x0 + side + e, z0 - e], [x0 + side + e, z0 + side + e], [x0 - e, z0 + side + e]];
    this.molding(ring, btop, f.profiles.band, col.trim, true);
    this.molding(ring, f.porch.height - 0.2, f.profiles.band, col.trim, true);
    this.molding(ring, 0, f.profiles.base, col.trim, true);
    const [pw, shaft, spire] = T.pinnacle;
    this.flood(f.floodTop, T.lantern[2] + T.spire[2] * 2, T.lantern[0]);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.put(pinnacle(pw, shaft, spire, 7), at(cx + sx * (side / 2 - cw / 2 + 0.1), this.base + btop + 0.3, cz + sz * (side / 2 - cw / 2 + 0.1)), col.trim);
    yield;
    yield* this.spire(cx, cz);
    this.flood(1, T.lantern[0]);
    yield;
  }

  private clock(face: Face, u: number, y: number, r: number): void {
    const { f, col } = this;
    this.put(new THREE.CircleGeometry(r, 24), face.m(u, y, 0.06), col.clock, { glow: glowOf(f.glow.clock) });
    this.put(new THREE.TorusGeometry(r, 0.1, 6, 24), face.m(u, y, 0.06), col.trim);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const m = face.m(u, y, 0.075).multiply(new THREE.Matrix4().makeRotationZ(a)).multiply(at(0, r * 0.78, 0));
      this.detail.box(m, k % 3 ? 0.05 : 0.09, r * 0.2, 0.02, col.void);
    }
    this.dials.push(face.m(u, y, 0.09));
  }

  /** Linterna de ocho lados, aguja calada, remate y cruz. */
  private *spire(cx: number, cz: number): Generator<void> {
    const { f, col } = this;
    const T = f.tower;
    const [y0, r, h, span, impost] = T.lantern;
    const turn = Math.PI / 8;
    yield* this.octagon(cx, cz, y0, r, h, span, impost, turn);
    yield;
    const foot = y0 + h;
    const lit = glowOf(f.glow.belfry).multiplyScalar(0.35);
    // Agujitas en los ocho filos.
    const small = share(pinnacle(0.42, 0.9, 2.3, 3), false);
    for (const [x, z] of polygon(cx, cz, r + 0.1, 8, turn)) this.stone.geometry(small, at(x, this.base + foot - 0.9, z), col.trim);
    small.dispose();
    const [r0, r1, sh, rows, thick, rib, leaves] = T.spire;
    const spin = new THREE.Matrix4().makeRotationY(-turn);
    yield;
    const cage = yield* openSpire(8, r0, r1, sh, rows, thick, rib, leaves, 2);
    yield;
    this.put(cage, at(cx, this.base + foot, cz).multiply(spin), col.trim, { glow: lit });
    yield;
    const [cr, ch, tip] = T.cap;
    const top = foot + sh;
    this.put(new THREE.CylinderGeometry(cr * 1.25, cr * 1.05, 0.3, 8), at(cx, this.base + top, cz), col.trim);
    for (const [x, z] of polygon(cx, cz, cr * 0.95, 8, turn)) this.stone.box(at(x, this.base + top + ch / 2, z), 0.13, ch, 0.13, col.trim);
    this.put(new THREE.CylinderGeometry(cr * 0.55, cr * 0.55, ch, 6), at(cx, this.base + top + ch / 2, cz), col.wall, { ao: 0.7 });
    this.put(new THREE.CylinderGeometry(cr * 1.15, cr * 1.15, 0.22, 8), at(cx, this.base + top + ch, cz), col.trim);
    this.put(new THREE.CylinderGeometry(0.1, cr * 0.9, tip, 8), at(cx, this.base + top + ch + tip / 2, cz), col.trim);
    this.put(new THREE.SphereGeometry(0.26, 8, 6), at(cx, this.base + top + ch + tip, cz), col.trim);
    const [ch2, arm, t, where] = T.cross;
    this.put(finialCross(ch2, arm, t, where), at(cx, this.base + top + ch + tip, cz).multiply(new THREE.Matrix4().makeRotationY(FRONT)), col.cross);
  }

  /** Tambor de ocho lados con un vano apuntado por cara y su gablete: pie, radio, alto, luz y arranque (desde el pie). */
  private *octagon(cx: number, cz: number, y0: number, r: number, h: number, span: number, impost: number, turn: number, glass = false): Generator<void> {
    const { f, col } = this;
    const width = 2 * r * Math.sin(Math.PI / 8);
    const apothem = r * Math.cos(Math.PI / 8);
    for (let k = 0; k < 8; k++) {
      const a = turn + ((k + 0.5) / 8) * Math.PI * 2;
      const n = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const u = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), n);
      const face = new Face(new THREE.Vector3(cx, this.base + y0, cz).addScaledVector(n, apothem).addScaledVector(u, -width / 2), u, n, width);
      this.put(wall(0, width, 0, h, 0.35, [], [pointedHole(width / 2, 0.5, span, impost, 0.8)], 5), face.m(0, 0, 0), col.wall, this.stucco);
      this.hood(face, width / 2, 0.5, span + 0.04, impost, 0.8);
      this.put(gablet(width * 0.95, h * 0.34, 0.16, 0.12), face.m(width / 2, h * 0.86, 0.03), col.trim);
      if (glass) {
        this.put(pointedPanel(span, 0.5, impost, 0.8, 5), face.m(width / 2, 0, -0.3), col.stained, { glow: glowOf(f.glow.glass) }, this.glass);
        this.put(lancetTracery(span, 0.5, impost, 0.8, 0.1, 0.12, 3), face.m(width / 2, 0, -0.26), col.trim, {}, this.detail);
      }
      if (k % 2) yield;
    }
    this.put(new THREE.CylinderGeometry(apothem * 0.55, apothem * 0.55, h, 8), at(cx, this.base + y0 + h / 2, cz), col.wall, { ao: 0.5, glow: glowOf(f.glow.belfry) });
    this.put(new THREE.CylinderGeometry(r + 0.18, r + 0.05, 0.3, 8).rotateY(turn), at(cx, this.base + y0 + h, cz), col.trim);
    this.put(new THREE.CylinderGeometry(r + 0.05, r + 0.3, 0.4, 8).rotateY(turn), at(cx, this.base + y0 + 0.1, cz), col.trim);
  }

  // ---------------------------------------------------------------- nave y cimborrio

  /** Las caras de una planta cerrada (x, z), vistas desde afuera. */
  private around(ring: number[][]): Face[] {
    const area = ring.reduce((s, [x, z], k) => s + x * ring[(k + 1) % ring.length][1] - ring[(k + 1) % ring.length][0] * z, 0);
    const pts = area > 0 ? [...ring].reverse() : ring;
    return pts.map(([x, z], k) => {
      const [nx, nz] = pts[(k + 1) % pts.length];
      const length = Math.hypot(nx - x, nz - z);
      const u = new THREE.Vector3((nx - x) / length, 0, (nz - z) / length);
      return new Face(new THREE.Vector3(x, this.base, z), u, new THREE.Vector3(-u.z, 0, u.x), length);
    });
  }

  /** Muro alrededor de una planta, con una ventana apuntada por tramo y un contrafuerte entre ellos. */
  private *windowed(ring: number[][], y0: number, y1: number, [span, sill, impost, bay]: number[], buttress: number[] | null, hidden = false): Generator<void> {
    const { f, col } = this;
    for (const face of this.around(ring)) {
      // Lo que tapa un ala de la curia va ciego.
      const mid = face.at(face.length / 2, 0, 1);
      const covered = hidden && f.wings.some(({ rect: [x0, x1, z0, z1] }) => mid.x > x0 && mid.x < x1 && mid.z > z0 && mid.z < z1);
      const n = covered ? 0 : Math.floor(face.length / bay);
      const step = n ? face.length / n : face.length;
      const centers = Array.from({ length: n }, (_, k) => (k + 0.5) * step);
      this.put(wall(0, face.length, y0, y1, 0.5, [], centers.map((u) => pointedHole(u, sill, span, impost, 0.9)), 5), face.m(0, 0, 0), col.wall, this.stucco);
      for (const u of centers) {
        yield;
        this.put(pointedPanel(span, sill, impost, 0.9, 5), face.m(u, 0, -0.4), col.stained, { glow: glowOf(f.glow.glass), pattern: PATTERN.glazing, scale: [3, 3] }, this.glass);
        this.put(lancetTracery(span, sill, impost, 0.9, 0.12, 0.12, 3), face.m(u, 0, -0.36), col.trim, {}, this.detail);
        this.hood(face, u, sill, span + 0.05, impost, 0.9, 0, this.detail);
      }
      if (buttress) {
        yield;
        const [w, d, rise, tip] = buttress;
        for (let k = 0; k < Math.max(1, n); k++) {
          this.stone.box(face.m(k * step, (y0 + y1) / 2, d / 2 - 0.2), w, y1 - y0, d + 0.4, col.wall, this.stucco);
          this.put(pinnacle(w * 0.8, rise, tip, 0), face.m(k * step, y1, d / 2 - 0.2), col.trim);
        }
      }
      yield;
    }
    // `sweep` saca la moldura a la derecha del recorrido.
    const loop = this.around(ring).map((face) => [face.origin.x, face.origin.z]);
    this.molding([...loop].reverse(), y1 - 0.45, f.profiles.band, col.trim, true);
  }

  private *nave(): Generator<void> {
    const { f, col } = this;
    this.flood(1, f.nave.highHeight);
    const N = f.nave;
    yield* this.windowed(N.low, -f.ground.bury, N.lowHeight, N.lowWindows, null, true);
    const flat = new THREE.ShapeGeometry(new THREE.Shape(N.low.map(([x, z]) => new THREE.Vector2(x, -z)))).rotateX(-FRONT);
    this.put(flat, at(0, this.base + N.lowHeight, 0), col.roof, this.stucco);
    yield* this.windowed(N.high, N.lowHeight - 0.2, N.highHeight, N.windows, N.buttress);
    // Faldón de techo bajo al pie del cuerpo alto.
    const [out, rise] = N.lean;
    const faces = this.around(N.high);
    const foot = faces.map((face, k) => {
      const before = faces[(k + faces.length - 1) % faces.length].n;
      const miter = before.clone().add(face.n).multiplyScalar(out / (1 + before.dot(face.n)));
      return face.origin.clone().add(miter).setY(this.base + N.lowHeight + 0.05);
    });
    faces.forEach((face, k) => {
      const next = (k + 1) % faces.length;
      const up = (q: V): V => q.clone().setY(this.base + N.lowHeight + rise);
      this.stone.quad(foot[k], foot[next], up(faces[next].origin), up(face.origin), col.roof, this.stucco);
    });
    // Techo alto: cada brazo a dos aguas desde el crucero, con faldones en su punta.
    const [cx, cz] = f.crossing.center;
    const eave = ([x, z]: number[]): V => new THREE.Vector3(x, this.base + N.highHeight, z);
    const ridge = ([x, z]: number[]): V => new THREE.Vector3(x, this.base + N.ridge, z);
    for (const { line, tip } of N.arms) {
      const [top, cross] = [ridge(tip), ridge([cx, cz])];
      const last = line.length - 1;
      const color = col.roof;
      const flip = new THREE.Vector3().subVectors(eave(line[1]), eave(line[0])).cross(new THREE.Vector3().subVectors(cross, eave(line[0]))).y < 0;
      const quad = (a: V, b: V, c: V, d: V): void => (flip ? this.stone.quad(b, a, d, c, color) : this.stone.quad(a, b, c, d, color));
      quad(eave(line[0]), eave(line[1]), top, cross);
      quad(eave(line[last - 1]), eave(line[last]), cross, top);
      for (let k = 1; k + 1 < last; k++) {
        const [a, b] = [eave(line[k]), eave(line[k + 1])];
        this.stone.tri(flip ? b : a, flip ? a : b, top, color);
      }
    }
  }

  private *crossing(): Generator<void> {
    const { f, col } = this;
    const X = f.crossing;
    const [cx, cz] = X.center;
    const [y0, r, h, span, impost] = X.drum;
    const turn = Math.PI / 8;
    this.flood(f.floodTop, h * 3, y0);
    this.box(cx - r * 1.05, cx + r * 1.05, f.nave.highHeight, y0 + 0.1, cz - r * 1.05, cz + r * 1.05, col.wall);
    yield* this.octagon(cx, cz, y0, r, h, span, impost, turn, true);
    yield;
    const [pw, shaft, spire] = X.pinnacle;
    const big = share(pinnacle(pw, shaft, spire, 4), false);
    for (const [x, z] of polygon(cx, cz, r + 0.15, 8, turn)) this.stone.geometry(big, at(x, this.base + y0 + h - 1.4, z), col.trim);
    big.dispose();
    const [ur, uh] = X.upper;
    // Hombro inclinado entre el tambor y el cuerpo de arriba.
    const y1 = y0 + h;
    this.put(new THREE.CylinderGeometry(ur * 1.1, r * 0.96, 1.6, 8).rotateY(turn), at(cx, this.base + y1 + 0.9, cz), col.wall, this.stucco);
    yield;
    yield* this.octagon(cx, cz, y1 + 1.6, ur, uh, ur * 0.42, uh * 0.6, turn);
    const small = share(pinnacle(0.34, 0.6, 1.6, 0), false);
    for (const [x, z] of polygon(cx, cz, ur + 0.1, 8, turn)) this.stone.geometry(small, at(x, this.base + y1 + 1.6 + uh - 0.5, z), col.trim);
    small.dispose();
    yield;
    const [sr, sh] = X.spire;
    const y2 = y1 + 1.6 + uh;
    const cage = yield* openSpire(8, sr, 0.3, sh, 4, 0.12, 0.1, 5, 2);
    yield;
    this.put(cage, at(cx, this.base + y2, cz).multiply(new THREE.Matrix4().makeRotationY(-turn)), col.trim);
    this.put(new THREE.CylinderGeometry(0.45, 0.35, 0.3, 8), at(cx, this.base + y2 + sh, cz), col.trim);
    this.figure(cx, y2 + sh + 0.15, cz, X.statue, col.trim);
    this.flood(1, f.nave.highHeight);
  }

  // ---------------------------------------------------------------- curia y verja

  private *wings(): Generator<void> {
    const { f, col } = this;
    for (const W of f.wings) {
      const [x0, x1, z0, z1] = W.rect;
      const [ww, frame] = W.window;
      this.flood(1, W.height);
      for (const [i, face] of facesOf(x0, x1, z0, z1, this.base).entries()) {
        yield;
        // La cara pegada a la nave va ciega.
        const blind = (z0 > 0 && i === 3) || (z0 < 0 && i === 1);
        const n = blind ? 0 : Math.max(1, Math.floor(face.length / W.bay));
        const step = face.length / Math.max(1, n);
        const holes: THREE.Path[] = [];
        for (let k = 0; k < n; k++) {
          const u = (k + 0.5) * step;
          for (const [sill, h, grille, scale] of W.rows) {
            const w = (ww * scale) / 2;
            holes.push(rectHole(u - w, sill, u + w, sill + h));
            this.glass.quad(face.at(u - w, sill, -0.26), face.at(u + w, sill, -0.26), face.at(u + w, sill + h, -0.26), face.at(u - w, sill + h, -0.26), col.glass, { glow: glowOf(f.glow.glass).multiplyScalar(k % 3 === 1 ? 0.7 : 0.12), pattern: PATTERN.glazing }, [0, 0, 2, 2]);
            this.stone.box(face.m(u, sill - 0.09, 0.06), w * 2 + frame * 2, 0.18, 0.2, col.trim);
            this.stone.box(face.m(u, sill + h + 0.09, 0.05), w * 2 + frame * 2, 0.18, 0.16, col.trim);
            for (const s of [-1, 1]) this.detail.box(face.m(u + s * (w + frame / 2), sill + h / 2, 0.04), frame, h, 0.1, col.trim);
            if (!grille) continue;
            // Reja de hierro con su punta en arco.
            this.rails.quad(face.at(u - w, sill, 0.14), face.at(u + w, sill, 0.14), face.at(u + w, sill + h + 0.25, 0.14), face.at(u - w, sill + h + 0.25, 0.14), col.iron, { pattern: PATTERN.bars }, [0, 0, w * 2, h + 0.25]);
            for (const y of [sill + 0.1, sill + h * 0.55, sill + h + 0.05]) this.detail.box(face.m(u, y, 0.14), w * 2, 0.05, 0.05, col.iron);
          }
        }
        yield;
        this.put(wall(0, face.length, -f.ground.bury, W.height, 0.3, [], holes, 1), face.m(0, 0, 0), col.wall, this.stucco);
        if (blind) continue;
        yield;
        this.balustrade(face, 0, face.length, W.height + 0.1, W.parapet, 1.2, -0.12);
        // Balcón corrido del primer piso, en la cara de la plaza.
        if (i === 0 && W.balcony.length) {
          const [y, d] = W.balcony;
          this.stone.box(face.m(face.length / 2, y, d / 2), face.length * 0.72, 0.22, d, col.trim);
          this.balustrade(face, face.length * 0.14, face.length * 0.86, y + 0.1, 0.95, 1.0, d - 0.1);
        }
      }
      yield;
      const ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      this.deck(x0, x1, W.height, z0, z1, col.slate);
      this.molding(ring, W.height - 0.4, f.profiles.cornice, col.trim, true);
      this.molding(ring, 0, f.profiles.base, col.trim, true);
      const [pw, shaft, spire] = W.pinnacle;
      const g = share(pinnacle(pw, shaft, spire, 3), false);
      const spots = [...ring, [x0, (z0 * 2 + z1) / 3], [x0, (z0 + z1 * 2) / 3], [(x0 + x1) / 2, z0 > 0 ? z1 : z0]];
      for (const [x, z] of spots) this.stone.geometry(g, at(x + (x === x0 ? 0.3 : x === x1 ? -0.3 : 0), this.base + W.height, z + (z === z0 ? 0.3 : z === z1 ? -0.3 : 0)), col.trim);
      g.dispose();
    }
  }

  /** Los puntos de la verja: cada tramo entre dos pilares, sobre el terreno. */
  private *panels(): Generator<{ p: V; q: V; angle: number; last: boolean }> {
    const F = this.f.fence;
    for (const run of F.runs)
      for (let k = 0; k + 1 < run.length; k++) {
        const [a, b] = [run[k], run[k + 1]];
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / F.pillar[2]));
        const point = (t: number): V => {
          const [x, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          return new THREE.Vector3(x, this.kit.terrain(x, z), z);
        };
        for (let j = 0; j < n; j++) yield { p: point(j / n), q: point((j + 1) / n), angle: Math.atan2(b[1] - a[1], b[0] - a[0]), last: j === n - 1 };
      }
  }

  private *fence(): Generator<void> {
    const { f, col } = this;
    const F = f.fence;
    const [pw, ph] = F.pillar;
    this.flood(0.6, 4);
    for (const { p, q, angle, last } of this.panels()) {
      const length = Math.hypot(q.x - p.x, q.z - p.z);
      const up = new THREE.Vector3(0, F.height, 0);
      this.rails.quad(p, q, q.clone().add(up), p.clone().add(up), col.iron, { pattern: PATTERN.bars }, [0, 0, length, F.height]);
      const turn = new THREE.Matrix4().makeRotationY(-angle);
      const mid = p.clone().add(q).multiplyScalar(0.5);
      for (const y of [0.15, F.height - 0.25]) this.detail.box(at(mid.x, mid.y + y, mid.z).multiply(turn), length, 0.05, 0.04, col.iron);
      for (const post of last ? [p, q] : [p]) {
        this.stone.box(at(post.x, post.y + (ph - 0.4) / 2, post.z), pw, ph + 0.4, pw, col.trim, this.stucco);
        this.stone.box(at(post.x, post.y + ph + 0.05, post.z), pw + 0.12, 0.14, pw + 0.12, col.trim);
      }
      yield;
    }
  }

  /** Todo lo que ataja o se pisa: el pórtico es macizo salvo sus bocas, que entran hasta las puertas. */
  private solids(): void {
    const { f, kit } = this;
    kit.ground(f.forecourt.ring.map(([x, z]) => new THREE.Vector3(x, 0, z)), f.forecourt.lift);
    const P = f.porch;
    const top = this.base + P.height;
    this.rect(P.depth - 0.4, P.depth + 0.2, -P.half, P.half, P.height);
    let from = -P.half;
    for (const [z, span] of [...[...P.portals].sort((a, b) => a[0] - b[0]), [P.half, 0]]) {
      const to = z - span / 2;
      kit.box(P.depth / 2, (from + to) / 2, P.depth / 2, (to - from) / 2, 0, top, true, -Infinity);
      from = z + span / 2;
    }
    const [w, out] = f.piers.size;
    const [nw, no] = f.piers.niche;
    for (const z of f.piers.at) kit.box((0.4 - out - no) / 2, z, (0.4 + out + no) / 2, Math.max(w, nw) / 2, 0, top, false, -Infinity);
    const [x0, side, off] = f.tower.at;
    const cd = f.tower.corner[1];
    this.rect(f.rose.x, x0 + side, side / 2 - off, off - side / 2, f.gallery.arcade[2]);
    for (const s of [-1, 1]) this.rect(x0 - cd, x0 + side + cd, s * off - side / 2 - cd, s * off + side / 2 + cd, f.tower.belfry[2]);
    this.block(f.nave.low, f.nave.lowHeight);
    this.block(f.nave.high, f.nave.highHeight);
    const [cx, cz] = f.crossing.center;
    this.block(polygon(cx, cz, f.crossing.drum[1], 8), f.crossing.drum[0] + f.crossing.drum[2]);
    for (const { rect: [wx0, wx1, z0, z1], height, balcony } of f.wings) {
      this.rect(wx0, wx1, z0, z1, height);
      if (balcony.length) kit.box(wx0 - balcony[1] / 2, (z0 + z1) / 2, balcony[1] / 2, (z1 - z0) * 0.36, 0, this.base + balcony[0] + 1.05, false, this.base + balcony[0] - 0.1);
    }
    for (const { p, q, angle } of this.panels()) kit.box((p.x + q.x) / 2, (p.z + q.z) / 2, Math.hypot(q.x - p.x, q.z - p.z) / 2, f.ground.wall / 2, angle, Math.max(p.y, q.y) + f.fence.height, false, -Infinity);
  }
}

export const CATHEDRAL: PlaceType<CathedralFile> = {
  check,
  signs: () => [],
  lights: () => [],
  clear: (f) => f.clear,
  build: (f, kit) => new CathedralBuilder(f, kit).build(),
};
