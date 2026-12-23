import * as THREE from 'three/webgpu';
import { LOOK } from '../../render/tunnelMaterial';
import type { Bore } from './bore';

type Vec = readonly [number, number, number];
/** Un punto en el marco del túnel: a lo largo, a la derecha y sobre el piso (o a una altura del mundo). */
interface Spot {
  s: number;
  side: number;
  h: number;
}

/** Tramos en que se parte el arco de la bóveda. */
const ARC = 14;

/** Todo un túnel en una sola malla: cada vértice sabe en qué lugar del túnel está y de qué es. */
class Mesh {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly tube: number[] = [];
  private readonly facing: number[] = [];
  private readonly paint: number[] = [];
  private readonly index: number[] = [];
  private readonly colors = new Map<string, THREE.Color>();

  constructor(private readonly bore: Bore) {}

  /** `flat`: `h` es una altura del mundo. `out`: es de afuera (le da la luz del día). */
  vertex(p: Spot, n: Vec, look: number, color: string, flat = false, out = false): number {
    const { bore } = this;
    const at = bore.line.point(p.s, p.side);
    const base = bore.middle(p.s);
    this.position.push(at.x, flat ? p.h : base + p.h, at.z);
    this.normal.push(at.tx * n[0] - at.tz * n[1], n[2], at.tz * n[0] + at.tx * n[1]);
    this.tube.push(p.s, p.side, flat ? p.h - base : p.h, look);
    this.facing.push(n[0], n[1], n[2], out ? 0 : bore.length);
    let c = this.colors.get(color);
    if (!c) this.colors.set(color, (c = new THREE.Color(color)));
    this.paint.push(c.r, c.g, c.b);
    return this.tube.length / 4 - 1;
  }

  /** Cuadrilátero con la cara hacia `n`. */
  quad(corners: readonly Spot[], n: Vec, look: number, color: string, flat = false, out = false): void {
    const v = corners.map((p) => this.vertex(p, n, look, color, flat, out));
    this.face(v[0], v[1], v[2], v[3]);
  }

  /** Une cuatro vértices con la cara hacia donde apuntan sus normales. */
  face(a: number, b: number, c: number, d: number): void {
    const at = (v: number): THREE.Vector3 => new THREE.Vector3().fromArray(this.position, v * 3);
    const [pa, pb, pc, pd] = [a, b, c, d].map(at);
    const cross = pc.clone().sub(pa).cross(pd.clone().sub(pb));
    const n = new THREE.Vector3().fromArray(this.normal, a * 3).add(new THREE.Vector3().fromArray(this.normal, c * 3));
    if (cross.dot(n) >= 0) this.index.push(a, b, c, a, c, d);
    else this.index.push(a, c, b, a, d, c);
  }

  /** Una cara de una hoja: `side` dice cuál, porque su normal mira al cielo por las dos. */
  leaf(corners: readonly Spot[], n: Vec, side: number, color: string): void {
    const v = corners.map((p) => this.vertex(p, n, LOOK.plain, color, true, true));
    if (side > 0) this.index.push(v[0], v[1], v[2], v[0], v[2], v[3]);
    else this.index.push(v[0], v[2], v[1], v[0], v[3], v[2]);
  }

  /** Caja: centro y medios lados (a lo largo, al costado, arriba). */
  box(at: Spot, half: Vec, color: string, look: number = LOOK.plain, flat = false, out = false): void {
    const c = (i: number, j: number, k: number): Spot => ({ s: at.s + i * half[0], side: at.side + j * half[1], h: at.h + k * half[2] });
    const face = (n: Vec, corners: Spot[]): void => this.quad(corners, n, look, color, flat, out);
    face([1, 0, 0], [c(1, -1, -1), c(1, 1, -1), c(1, 1, 1), c(1, -1, 1)]);
    face([-1, 0, 0], [c(-1, -1, -1), c(-1, 1, -1), c(-1, 1, 1), c(-1, -1, 1)]);
    face([0, 1, 0], [c(-1, 1, -1), c(1, 1, -1), c(1, 1, 1), c(-1, 1, 1)]);
    face([0, -1, 0], [c(-1, -1, -1), c(1, -1, -1), c(1, -1, 1), c(-1, -1, 1)]);
    face([0, 0, 1], [c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1)]);
    face([0, 0, -1], [c(-1, -1, -1), c(1, -1, -1), c(1, 1, -1), c(-1, 1, -1)]);
  }

  /** Disco plano que mira hacia `d` a lo largo del túnel. */
  disc(at: Spot, radius: number, d: number, color: string, out = false): void {
    const n: Vec = [d, 0, 0];
    const spot = (k: number): Spot => ({ s: at.s, side: at.side + Math.cos((k * Math.PI) / 12) * radius, h: at.h + Math.sin((k * Math.PI) / 12) * radius });
    for (let k = 0; k < 24; k += 2) this.quad([at, spot(k), spot(k + 1), spot(k + 2)], n, LOOK.plain, color, false, out);
  }

  /** Lámina de `w` × `h` m con su esquina de abajo en `at`, que mira hacia `d`. */
  plate(at: Spot, w: number, h: number, d: number, color: string, out = false): void {
    this.quad([at, { ...at, side: at.side + w }, { s: at.s, side: at.side + w, h: at.h + h }, { ...at, h: at.h + h }], [d, 0, 0], LOOK.plain, color, false, out);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    const f32 = (data: number[], size: number): THREE.BufferAttribute => new THREE.BufferAttribute(new Float32Array(data), size);
    g.setAttribute('position', f32(this.position, 3));
    g.setAttribute('normal', f32(this.normal, 3));
    g.setAttribute('aTube', f32(this.tube, 4));
    g.setAttribute('aFacing', f32(this.facing, 4));
    g.setAttribute('aPaint', f32(this.paint, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(this.index), 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Perfil de adentro en `s`, de la pared izquierda a la derecha: lado, alto y normal hacia adentro. */
function profile(bore: Bore, s: number): { side: number; h: number; n: Vec }[] {
  const { half, box, vault } = bore.cfg.section;
  const v = bore.vault(s);
  const spring = box + (vault.spring - box) * v;
  const out: { side: number; h: number; n: Vec }[] = [];
  const shoulder = Math.min(spring, bore.cfg.wall.painted);
  out.push({ side: -half, h: 0, n: [0, 1, 0] }, { side: -half, h: shoulder, n: [0, 1, 0] });
  for (let k = 0; k <= ARC; k++) {
    const a = Math.PI * (1 - k / ARC);
    const side = Math.cos(a) * half;
    const rise = (vault.crown - vault.spring) * v;
    const n: Vec = v > 0.02 ? [0, -Math.cos(a) / half, -Math.sin(a) / Math.max(rise, 0.3)] : k === 0 || k === ARC ? [0, k ? -1 : 1, 0] : [0, 0, -1];
    const l = Math.hypot(n[1], n[2]);
    out.push({ side, h: spring + Math.sin(a) * rise, n: [0, n[1] / l, n[2] / l] });
  }
  out.push({ side: half, h: shoulder, n: [0, -1, 0] }, { side: half, h: 0, n: [0, -1, 0] });
  return out;
}

/** Trazos de cada cifra en una caja de 1 × 2: x, y, ancho y alto. */
const DIGITS: Record<string, readonly (readonly [number, number, number, number])[]> = {
  5: [[0, 1.75, 1, 0.25], [0, 1, 0.28, 0.8], [0, 0.9, 1, 0.25], [0.72, 0.2, 0.28, 0.75], [0, 0, 1, 0.25]],
  0: [[0, 0, 0.28, 2], [0.72, 0, 0.28, 2], [0.2, 1.75, 0.6, 0.25], [0.2, 0, 0.6, 0.25]],
};

/** Señal de velocidad máxima que mira hacia `d`. */
function limitSign(mesh: Mesh, at: Spot, d: number, value: string, colors: { white: string; metal: string }): void {
  const front = (k: number): Spot => ({ ...at, s: at.s + d * 0.01 * k });
  mesh.box({ ...at, s: at.s - d * 0.03 }, [0.02, 0.4, 0.45], '#b9b8b2');
  mesh.disc(front(1), 0.36, d, '#a81612');
  mesh.disc(front(2), 0.28, d, colors.white);
  // Visto de frente, la derecha de quien lee es el lado contrario del que mira la señal.
  const [w, gap] = [0.15, 0.05];
  [...value].forEach((digit, k) => {
    const left = (k - value.length / 2) * (w + gap) + gap / 2;
    for (const [x, y, dx, dy] of DIGITS[digit] ?? []) {
      const side = d < 0 ? at.side + left + x * w : at.side - left - (x + dx) * w;
      mesh.plate({ s: front(3).s, side, h: at.h - 0.15 + y * 0.15 }, dx * w, dy * 0.15, d, colors.metal);
    }
  });
}

export function buildTunnel(bore: Bore): THREE.BufferGeometry {
  const { cfg, info, line, wide, length } = bore;
  const { section, colors, light } = cfg;
  const { half, sidewalk } = section;
  const mesh = new Mesh(bore);
  const rows = line.rows.map((r) => r.s);
  const lane = half - sidewalk;

  // Calzada, bordillos y veredas, de punta a punta.
  const height = (s: number, side: number): number => bore.floor(s, side) - bore.middle(s);
  const strip = (sides: readonly [number, number][], n: Vec, look: number, color: string): void => {
    let prev: number[] | null = null;
    for (const s of rows) {
      const row = sides.map(([side, probe]) => mesh.vertex({ s, side, h: height(s, probe) }, n, look, color));
      if (prev) for (let k = 0; k + 1 < row.length; k++) mesh.face(prev[k], prev[k + 1], row[k + 1], row[k]);
      prev = row;
    }
  };
  strip([-lane, -lane / 2, 0, lane / 2, lane].map((v) => [v, v * 0.999]), [0, 0, 1], LOOK.road, colors.road);
  for (const d of [-1, 1]) {
    strip([[d * lane, d * (lane + 0.01)], [d * half, d * half]], [0, 0, 1], LOOK.plain, colors.walk);
    strip([[d * lane, d * lane * 0.999], [d * lane, d * (lane + 0.01)]], [0, -d, 0], LOOK.plain, colors.concrete);
  }

  // Tubo: paredes y techo.
  let prev: number[] | null = null;
  for (const s of rows) {
    if (s < -0.01 || s > length + 0.01) continue;
    const row = profile(bore, s).map((p) => mesh.vertex({ s, side: p.side, h: p.h }, p.n, LOOK.wall, colors.wall));
    if (prev) for (let k = 0; k + 1 < row.length; k++) mesh.face(prev[k], prev[k + 1], row[k + 1], row[k]);
    prev = row;
  }

  /** Baranda de la losa: murete bajo, parantes y dos barras. */
  const railing = (a: Spot, b: Spot): void => {
    const { height } = cfg.parapet;
    const { curb, post } = cfg.slab;
    const across = Math.abs(b.side - a.side) > Math.abs(b.s - a.s);
    const run = across ? Math.abs(b.side - a.side) : Math.abs(b.s - a.s);
    const at = (t: number, h: number): Spot => ({ s: a.s + (b.s - a.s) * t, side: a.side + (b.side - a.side) * t, h: a.h + (b.h - a.h) * t + h });
    const bar = (h: number, half2: number, tall: number, color: string): void => {
      for (const e of [-1, 1]) {
        const shift = (p: Spot): Spot => (across ? { ...p, s: p.s + e * half2 } : { ...p, side: p.side + e * half2 });
        const n: Vec = across ? [e, 0, 0] : [0, e, 0];
        mesh.quad([shift(at(0, h)), shift(at(1, h)), shift(at(1, h + tall)), shift(at(0, h + tall))], n, LOOK.plain, color, true, true);
      }
      const edge = (t: number, e: number): Spot => (across ? { ...at(t, h + tall), s: at(t, 0).s + e * half2 } : { ...at(t, h + tall), side: at(t, 0).side + e * half2 });
      mesh.quad([edge(0, -1), edge(1, -1), edge(1, 1), edge(0, 1)], [0, 0, 1], LOOK.plain, color, true, true);
    };
    bar(0, 0.1, curb, colors.concrete);
    bar(curb + (height - curb) * 0.45, 0.02, 0.04, colors.metal);
    bar(height - 0.06, 0.03, 0.06, colors.metal);
    const n = Math.max(1, Math.round(run / post));
    for (let k = 0; k < n; k++) mesh.box({ ...at((k + 0.5) / n, (curb + height) / 2) }, [0.025, 0.025, (height - curb) / 2], colors.metal, LOOK.plain, true, true);
  };

  // Muros de las rampas y, en el falso túnel, la losa con lo que la une al terreno.
  const world = (s: number, side: number, y: number): Spot => ({ s, side, h: y });
  /** Los muros de la rampa van con su boca: blancos como el collar del arco, celestes los de las flechas. */
  const wing = (s: number): string => {
    const portal = info.portals[s > length / 2 ? 1 : 0];
    return portal === 'arch' ? colors.white : portal === 'arrows' ? colors.sky : colors.concrete;
  };
  /** Sobre un arco crece el césped de la ladera; la losa a la vista es la de las bocas rectas. */
  const lawn = (s: number): boolean => info.portals[s > length / 2 ? 1 : 0] === 'arch' && !info.banks;
  for (let k = 0; k + 1 < rows.length; k++) {
    const [a, b] = [rows[k], rows[k + 1]];
    if (a >= bore.from - 0.01 && b <= bore.to + 0.01) continue;
    const roofed = a > -0.01 && b < length + 0.01;
    for (const d of [-1, 1]) {
      const ground = (s: number): number => {
        const p = line.point(s, d * (wide + bore.flare(s) + 0.05));
        return bore.heightmap.relief(p.x, p.z);
      };
      // Un pelo antes de la boca: en ella ya manda el tubo.
      const ends = [a + 0.001, b - 0.001];
      const tops = ends.map((s) => (roofed ? bore.deck(s, d * wide) : bore.side(s, d * half)));
      const slopes = ends.map((s) => bore.bank(s, d));
      const feet = [a, b].map((s) => ground(s) - 0.6);
      const [fa, fb] = roofed ? [0, 0] : [bore.flare(a), bore.flare(b)];
      if (!roofed) {
        if (fa + fb > 0) {
          // Jardinera: su murete junto a la vereda y la tierra de adentro.
          const at = (s: number): number => bore.floor(s, d * (half + 0.02));
          mesh.quad([world(a, d * half, bore.middle(a)), world(b, d * half, bore.middle(b)), world(b, d * half, at(b)), world(a, d * half, at(a))], [0, -d, 0], LOOK.plain, wing(a), true, true);
          mesh.quad([world(a, d * half, at(a)), world(b, d * half, at(b)), world(b, d * (half + fb), at(b)), world(a, d * (half + fa), at(a))], [0, 0, 1], LOOK.plain, cfg.apron.soil, true, true);
        }
        mesh.quad([world(a, d * (half + fa), bore.middle(a)), world(b, d * (half + fb), bore.middle(b)), world(b, d * (half + fb), tops[1]), world(a, d * (half + fa), tops[0])], [0, -d, 0], LOOK.plain, wing(a), true, true);
        mesh.quad([world(a, d * (half + fa), tops[0]), world(b, d * (half + fb), tops[1]), world(b, d * (wide + fb), tops[1]), world(a, d * (wide + fa), tops[0])], [0, 0, 1], LOOK.plain, wing(a), true, true);
      }
      if (slopes[0] + slopes[1] > 0.02) {
        // Ladera hasta el terreno; si no lo alcanza, su canto baja.
        const spot = (i: number, t: number): Spot => world([a, b][i], d * (wide + slopes[i] * t), bore.bankTop(ends[i], d, slopes[i] * t));
        for (let c = 0; c < 4; c++) mesh.quad([spot(0, c / 4), spot(1, c / 4), spot(1, (c + 1) / 4), spot(0, (c + 1) / 4)], [0, -d * 0.6, 0.8], LOOK.grass, cfg.bank.color, true, true);
        const [p, q] = [spot(0, 1), spot(1, 1)];
        mesh.quad([p, q, { ...q, h: q.h - 3 }, { ...p, h: p.h - 3 }], [0, d, 0], LOOK.grass, cfg.bank.color, true, true);
        continue;
      }
      mesh.quad([world(a, d * (wide + fa), Math.min(feet[0], tops[0])), world(b, d * (wide + fb), Math.min(feet[1], tops[1])), world(b, d * (wide + fb), tops[1]), world(a, d * (wide + fa), tops[0])], [0, d, 0], roofed && lawn(a) ? LOOK.grass : LOOK.plain, roofed && lawn(a) ? cfg.slab.grass : colors.concrete, true, true);
      if (!roofed) continue;
      // Donde el terreno queda más alto que la losa, un muro lo contiene; donde queda más bajo, un antepecho.
      const banks = [ground(a) + 0.05, ground(b) + 0.05];
      if (banks[0] > tops[0] || banks[1] > tops[1]) mesh.quad([world(a, d * wide, tops[0]), world(b, d * wide, tops[1]), world(b, d * wide, Math.max(banks[1], tops[1])), world(a, d * wide, Math.max(banks[0], tops[0]))], [0, -d, 0], LOOK.plain, colors.concrete, true, true);
      if (tops[0] - banks[0] > cfg.parapet.from || tops[1] - banks[1] > cfg.parapet.from) railing({ s: a, side: d * (wide - 0.1), h: tops[0] }, { s: b, side: d * (wide - 0.1), h: tops[1] });
    }
    if (!roofed) continue;
    for (let i = 0; i < 6; i++) {
      const [l, r] = [wide * (i / 3 - 1), wide * ((i + 1) / 3 - 1)];
      mesh.quad([world(a, l, bore.deck(a, l)), world(b, l, bore.deck(b, l)), world(b, r, bore.deck(b, r)), world(a, r, bore.deck(a, r))], [0, 0, 1], lawn(a) ? LOOK.grass : LOOK.slab, lawn(a) ? cfg.slab.grass : cfg.slab.color, true, true);
    }
  }
  // Plantas de las jardineras: matas de hojas largas, rojas y verdes.
  const { apron } = cfg;
  const noise = (k: number): number => {
    const v = Math.sin(k * 127.1) * 43758.5453;
    return v - Math.floor(v);
  };
  /** Mata de hojas largas con el pie en (`cs`, `cr`) a la altura `base` del mundo. */
  const tuft = (cs: number, cr: number, base: number, tall: number, color: string, k: number): void => {
    for (let leaf = 0; leaf < 9; leaf++) {
      const turn = (leaf / 9) * Math.PI * 2 + noise(k + leaf);
      const lean = 0.25 + noise(k * 3 + leaf) * 0.35;
      const [ds, dr] = [Math.cos(turn), Math.sin(turn)];
      const wide2 = 0.055 + noise(leaf + k) * 0.03;
      const spot = (out: number, h: number, w: number): Spot => ({ s: cs + ds * out - dr * w, side: cr + dr * out + ds * w, h: base + h });
      const tip = tall * (0.7 + noise(leaf * 7 + k) * 0.4);
      const corners = [spot(0.02, 0, -wide2 * 0.5), spot(0.02, 0, wide2 * 0.5), spot(lean * 0.55, tip * 0.7, wide2), spot(lean * 0.55, tip * 0.7, -wide2)];
      const ends = [corners[3], corners[2], spot(lean, tip, 0.008), spot(lean, tip, -0.008)];
      for (const side of [-1, 1]) {
        // La luz le llega sobre todo de arriba: las dos caras miran algo al cielo.
        const n: Vec = [ds * side * 0.6, dr * side * 0.6, 0.53];
        mesh.leaf(corners, n, side, color);
        mesh.leaf(ends, n, side, color);
      }
    }
  };
  for (let s = -apron.metres - apron.ease * 0.5, k = 1; bore.apron && s < -1; s += 0.75) {
    for (const d of [-1, 1]) {
      for (let r = 0.45; r < bore.flare(s) - 0.35; r += 0.8, k++) {
        const [cs, cr] = [s + (noise(k) - 0.5) * 0.5, half + r + (noise(k + 0.3) - 0.5) * 0.4];
        const base = bore.floor(s, d * (half + 0.02));
        const tall = apron.plants * (0.55 + noise(k + 0.7) * 0.6);
        const color = apron.leaves[Math.floor(noise(Math.floor(k / 5)) * apron.leaves.length)];
        tuft(cs, d * cr, base, tall, color, k);
      }
    }
  }
  // Delante de cada boca con pórtico: celosía negra a dos aguas con su arco.
  if (info.frame) {
    const { frame } = cfg;
    type Joint = readonly [number, number];
    for (const [end, d] of [[0, -1], [length, 1]] as const) {
      const s = end + d * frame.ahead;
      const beam = ([ax, ay]: Joint, [bx, by]: Joint, t: number): void => {
        const l = Math.hypot(bx - ax, by - ay);
        const [ux, uy] = [((by - ay) / l) * t, (-(bx - ax) / l) * t];
        const at = (x: number, y: number, e: number, f: number): Spot => ({ s: s + e * t, side: x + ux * f, h: y + uy * f });
        for (const e of [-1, 1]) {
          mesh.quad([at(ax, ay, e, -1), at(bx, by, e, -1), at(bx, by, e, 1), at(ax, ay, e, 1)], [e, 0, 0], LOOK.plain, colors.metal, false, true);
          mesh.quad([at(ax, ay, -1, e), at(bx, by, -1, e), at(bx, by, 1, e), at(ax, ay, 1, e)], [0, (ux / t) * e, (uy / t) * e], LOOK.plain, colors.metal, false, true);
        }
      };
      const truss = ([ax, ay]: Joint, [bx, by]: Joint): void => {
        const l = Math.hypot(bx - ax, by - ay);
        const [nx, ny] = [(-(by - ay) / l) * (frame.depth / 2), ((bx - ax) / l) * (frame.depth / 2)];
        const n = Math.max(2, Math.round(l / frame.depth));
        const spot = (k: number, e: number): Joint => [ax + ((bx - ax) * k) / n + nx * e, ay + ((by - ay) * k) / n + ny * e];
        for (const e of [-1, 1]) beam(spot(0, e), spot(n, e), frame.chord);
        for (let k = 0; k < n; k++) beam(spot(k, k % 2 ? 1 : -1), spot(k + 1, k % 2 ? -1 : 1), frame.chord * 0.6);
      };
      const foot = half - frame.depth / 2;
      for (const e of [-1, 1]) {
        truss([e * foot, section.curb], [e * foot, frame.eaves]);
        truss([e * foot, frame.eaves], [0, frame.top]);
      }
      const { half: reach, height, rise } = frame.arc;
      const bow = (k: number): Joint => [reach * (k / 4 - 1), height + rise * (1 - (k / 4 - 1) ** 2)];
      for (let k = 0; k < 8; k++) truss(bow(k), bow(k + 1));
      // A los lados del arco, el ala blanca baja; encima y detrás, la ladera empinada hasta el terreno.
      const { wing, face } = cfg.bank;
      const near = end + d * 0.001;
      const relief = (side: number): number => {
        const p = line.point(end, side);
        return bore.heightmap.relief(p.x, p.z) + 0.05;
      };
      for (const e of [-1, 1]) {
        const w = bore.bank(near, e);
        if (!info.banks || w <= 0) continue;
        const base = bore.middle(end);
        const over = Math.min(w, wing.width);
        const lid = (u: number): number => base + (u < over ? wing.height[0] + ((wing.height[1] - wing.height[0]) * u) / wing.width : 0);
        const front = end + d * face;
        const quad = (corners: Spot[], n: Vec, look: number, color: string): void => mesh.quad(corners, n, look, color, true, true);
        const edges = (u: number): Spot => world(front, e * (wide + u), lid(Math.min(u, over - 0.001)));
        // El ala, de frente, con su canto hacia la calzada.
        quad([world(front, e * wide, base), world(front, e * (wide + over), base), edges(over), edges(0)], [d, 0, 0], LOOK.plain, colors.white);
        quad([world(end, e * wide, base), world(front, e * wide, base), edges(0), { ...edges(0), s: end }], [0, -e, 0], LOOK.plain, colors.white);
        // Del ala (y de la ladera, más afuera) al terreno.
        const n = Math.max(2, Math.ceil(w / 1.2));
        const foot = (q: number): Spot => (q <= over ? edges(q) : world(front, e * (wide + q), Math.min(bore.bankTop(front, e, q), relief(e * (wide + q)))));
        // Los costados de esa cara, para que no se vea por detrás.
        for (const [u, m] of [[0, -e], [w, e]]) {
          const [f, r] = [foot(u), relief(e * (wide + u))];
          quad([f, world(end, f.side, f.h - 4), world(end, f.side, Math.max(r, f.h)), f], [0, m, 0], LOOK.grass, cfg.bank.color);
        }
        for (let k = 0; k < n; k++) {
          const [u, v] = [(w * k) / n, (w * (k + 1)) / n];
          quad([foot(u), foot(v), world(end, e * (wide + v), Math.max(relief(e * (wide + v)), foot(v).h)), world(end, e * (wide + u), Math.max(relief(e * (wide + u)), foot(u).h))], [d * 0.9, 0, 0.43], LOOK.grass, cfg.bank.color);
        }
      }
    }
  }
  // Donde la losa termina contra el cerro (o, si tapa desde la boca, el muro sobre ella).
  for (const [s, n] of [[bore.from, -1], [bore.to, 1]] as const) {
    for (let k = 0; k < 6; k++) {
      const [l, r] = [wide * (k / 3 - 1), wide * ((k + 1) / 3 - 1)];
      const top = (side: number): number => {
        const p = line.point(s, side);
        return bore.heightmap.relief(p.x, p.z) + 0.05;
      };
      const [look, color] = info.banks ? [LOOK.grass, cfg.bank.color] : [LOOK.plain, colors.concrete];
      if (top(l) - bore.deck(s, l) < 0.1 && top(r) - bore.deck(s, r) < 0.1) continue;
      mesh.quad([world(s, l, bore.deck(s, l)), world(s, r, bore.deck(s, r)), world(s, r, top(r)), world(s, l, top(l))], [n, 0, 0], look, color, true, true);
    }
  }

  // Bocas.
  info.portals.forEach((kind, end) => {
    const s = end ? length : 0;
    const d = end ? 1 : -1;
    const roof = bore.clear(s, 0) + section.roof;
    if (kind !== 'arrows' && (end ? bore.to < length - 1 : bore.from > 1)) railing({ s: s - d * 0.12, side: -wide + 0.1, h: bore.deck(s, 0) }, { s: s - d * 0.12, side: wide - 0.1, h: bore.deck(s, 0) });
    // Cara del tubo alrededor del hueco.
    const ring = profile(bore, s).slice(1, -1);
    const [skin, tint] = lawn(s) ? [LOOK.grass, cfg.slab.grass] : [LOOK.plain, info.banks ? colors.white : colors.cream];
    for (let k = 0; k + 1 < ring.length; k++) {
      const [p, q] = [ring[k], ring[k + 1]];
      mesh.quad([{ s, side: p.side, h: p.h }, { s, side: q.side, h: q.h }, { s, side: q.side, h: roof }, { s, side: p.side, h: roof }], [d, 0, 0], skin, tint, false, true);
    }
    for (const e of [-1, 1]) mesh.quad([{ s, side: e * half, h: 0 }, { s, side: e * wide, h: 0 }, { s, side: e * wide, h: roof }, { s, side: e * half, h: roof }], [d, 0, 0], skin, tint, false, true);
    if (!end) for (const e of [-1, 1]) limitSign(mesh, { s: s + 1.6, side: e * (half - 0.45), h: 3.1 }, -1, String(cfg.traffic.speed), colors);
    if (kind !== 'arch') {
      // Murales a los lados del hueco: composición propia, con los colores de los que hay.
      const { width, sides } = info.mural ?? { width: 0, sides: [] };
      sides.forEach((shapes, i) => {
        const from = i ? half : -half - width;
        const foot = section.curb;
        const tall = roof - 0.4 - foot;
        mesh.box({ s: s + d * 0.1, side: from + width / 2, h: foot + tall / 2 }, [0.15, width / 2, tall / 2], colors.cream, LOOK.plain, false, true);
        shapes.forEach(([x, y, w, h, color], k) => {
          const spot = { s: s + d * (0.26 + 0.004 * k), side: from + (x as number) * width, h: foot + (y as number) * tall };
          if (h === 0) mesh.disc(spot, (w as number) * width, d, color as string, true);
          else mesh.plate(spot, (w as number) * width, (h as number) * tall, d, color as string, true);
        });
      });
      // Dintel crema con su faja azul, y las tres flechas verdes.
      mesh.box({ s: s + d * 0.35, side: 0, h: roof - 0.15 }, [0.35, wide + 0.4, 0.4], colors.cream, LOOK.plain, false, true);
      if (kind === 'arrows') mesh.box({ s: s + d * 0.12, side: 0, h: roof + 0.95 }, [0.12, wide + 0.4, 0.7], colors.blue, LOOK.plain, false, true);
      for (let k = 0; k < section.lanes && kind === 'arrows'; k++) {
        const side = (k - (section.lanes - 1) / 2) * section.lane;
        const h = bore.clear(s, side) - 0.45;
        mesh.box({ s: s + d * 0.5, side, h }, [0.08, 0.38, 0.38], colors.metal, LOOK.plain, false, true);
        const f = s + d * 0.6;
        mesh.quad([{ s: f, side: side - 0.06, h: h + 0.26 }, { s: f, side: side + 0.06, h: h + 0.26 }, { s: f, side: side + 0.06, h: h - 0.02 }, { s: f, side: side - 0.06, h: h - 0.02 }], [d, 0, 0], LOOK.glow, colors.green, false, true);
        mesh.quad([{ s: f, side: side - 0.24, h }, { s: f, side, h: h - 0.28 }, { s: f, side: side + 0.24, h }, { s: f, side, h: h - 0.08 }], [d, 0, 0], LOOK.glow, colors.green, false, true);
      }
    } else {
      // Collar de hormigón que sobresale de la ladera.
      const out = 1.4;
      const thick = 0.75;
      const arc = profile(bore, s);
      const rim = arc.map((p) => ({ side: p.side - p.n[1] * thick, h: Math.max(0, p.h - p.n[2] * thick) }));
      for (let k = 0; k + 1 < arc.length; k++) {
        const [p, q, P, Q] = [arc[k], arc[k + 1], rim[k], rim[k + 1]];
        const at = (o: { side: number; h: number }, e: number): Spot => ({ s: s + d * e, side: o.side, h: o.h });
        mesh.quad([at(p, out), at(q, out), at(Q, out), at(P, out)], [d, 0, 0], LOOK.plain, colors.white, false, true);
        mesh.quad([at(p, 0), at(q, 0), at(q, out), at(p, out)], [0, (p.n[1] + q.n[1]) / 2, (p.n[2] + q.n[2]) / 2], LOOK.plain, colors.white, false, true);
        mesh.quad([at(P, 0), at(Q, 0), at(Q, out), at(P, out)], [0, -(p.n[1] + q.n[1]) / 2, -(p.n[2] + q.n[2]) / 2], LOOK.plain, colors.white, false, true);
      }
    }
  });

  // Franjas pintadas en las paredes de cada boca.
  if (info.bands) {
    const { metres, rows: bands, color } = info.bands;
    for (const [low, high] of bands) {
      const heights = Array.from({ length: 5 }, (_, k) => low + ((high - low) * k) / 4);
      for (let k = 0; k + 1 < rows.length; k++) {
        const [a, b] = [rows[k], rows[k + 1]];
        if (a < -0.01 || b > length + 0.01 || (b > metres && a < length - metres)) continue;
        for (const d of [-1, 1]) {
          for (let i = 0; i < 4; i++) {
            const [l, h] = [heights[i], heights[i + 1]];
            const side = (s: number, y: number): number => d * (bore.wallAt(s, y) - 0.015);
            const slope = Math.atan2(bore.wallAt(a, l) - bore.wallAt(a, h), h - l);
            mesh.quad([{ s: a, side: side(a, l), h: l }, { s: b, side: side(b, l), h: l }, { s: b, side: side(b, h), h }, { s: a, side: side(a, h), h }], [0, -d * Math.cos(slope), -Math.sin(slope)], LOOK.plain, color);
          }
        }
      }
    }
  }
  // Puertas cerradas de las galerías entre los dos tubos.
  for (const [s, d] of info.doors ?? []) {
    mesh.box({ s, side: d * (half - 0.06), h: section.curb + 1.35 }, [1.35, 0.06, 1.35], colors.concrete);
    mesh.box({ s, side: d * (half - 0.12), h: section.curb + 1.2 }, [1.1, 0.05, 1.2], colors.paint);
  }

  // Luminarias, tubería, gabinetes, ojos de gato y ventiladores.
  const { entrance } = light;
  for (let s = light.every / 2; s < length; s += light.every / (Math.min(s, length - s) < entrance.metres ? 2 : 1)) {
    for (const side of [-light.side, light.side]) {
      const h = Math.min(bore.clear(s, side) - 0.12, light.height + 0.35);
      mesh.box({ s, side, h: h + 0.05 }, [0.42, 0.17, 0.06], colors.metal);
      mesh.quad([{ s: s - 0.38, side: side - 0.13, h: h - 0.02 }, { s: s + 0.38, side: side - 0.13, h: h - 0.02 }, { s: s + 0.38, side: side + 0.13, h: h - 0.02 }, { s: s - 0.38, side: side + 0.13, h: h - 0.02 }], [0, 0, -1], LOOK.glow, light.color);
      if (bore.clear(s, side) - h > 0.3) mesh.box({ s, side, h: (h + bore.clear(s, side)) / 2 }, [0.03, 0.03, (bore.clear(s, side) - h) / 2], colors.metal);
    }
  }
  for (let k = 0; k + 1 < rows.length; k++) {
    const [a, b] = [rows[k], rows[k + 1]];
    if (a < -0.01 || b > length + 0.01) continue;
    mesh.box({ s: (a + b) / 2, side: -half + 0.22, h: 2.75 }, [(b - a) / 2, 0.08, 0.08], colors.pipe);
    mesh.box({ s: a + 0.1, side: -half + 0.14, h: 2.6 }, [0.04, 0.14, 0.04], colors.metal);
  }
  for (let s = 28; s < length - 10; s += 57) {
    mesh.box({ s, side: half - 0.16, h: 1.55 }, [0.35, 0.16, 0.45], colors.metal);
    mesh.box({ s: s + 24, side: -half + 0.14, h: 1.4 }, [0.3, 0.14, 0.4], colors.metal);
  }
  for (let s = light.every / 2; s < length; s += light.every) for (const d of [-0.5, 0.5]) mesh.box({ s, side: d * section.lane, h: 0.015 }, [0.05, 0.05, 0.015], '#d8a010');
  for (const s of info.fans) for (const side of [-1.5, 1.5]) mesh.box({ s, side, h: bore.clear(s, side) - 0.75 }, [1.6, 0.48, 0.48], colors.paint);
  return mesh.geometry();
}
