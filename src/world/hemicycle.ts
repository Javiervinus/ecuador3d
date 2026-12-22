import * as THREE from 'three/webgpu';
import { type Profile, arc, lathe, sweep } from './classical';
import { Batch, type MonumentBase, PATTERN, type Surface, colorsOf } from './monumentParts';

const UP = new THREE.Vector3(0, 1, 0);
const FLAT = new THREE.Matrix4();
const TAU = Math.PI * 2;

/** Un paño de la bandera: [de, hasta] a lo largo (0 = el asta), [de, hasta] a lo alto (0 = arriba) y su color. */
type Cloth = (number | string)[];
/** Una estrella o un disco (`points` 0) sobre el paño: dónde (como en `Cloth`), radio (del alto) y color. */
interface Emblem {
  at: number[];
  r: number;
  points: number;
  color: string;
}
interface Flag {
  name: string;
  cloth: Cloth[];
  emblems?: Emblem[];
}

/** Un cuerpo que sube cambiando de medida: por altura, medio ancho (z), hasta dónde sale (x) y hasta dónde llega atrás. */
type Loft = number[][];

/**
 * Hemiciclo de La Rotonda (config/game.json → monuments.list, tipo `hemicycle`): columnata de mármol en
 * semicírculo, abierta a la ciudad, con las banderas y sus escudos; una torre con cóndor en cada punta, y Bolívar
 * y San Martín en su pedestal. Marco local: origen en el centro de la columnata, a nivel de la plataforma; +x, a la
 * ciudad; +z, al norte. El piso y las gradas de afuera son del suelo de la zona (config/grounds/zones/malecon.json)
 * y los bronces llegan hechos (config/statues.json). Largos en m.
 */
export interface Hemicycle extends MonumentBase {
  /** Hasta dónde se ve el detalle; tramos de la curva y lados de lo torneado, de cerca y de lejos. */
  detail: { near: number; segments: number[]; sides: number[]; bury: number };
  rails: { roughness: number; metalness: number };
  /** De noche (blanca, no como los reflectores de las demás piezas): color, y cuánto alumbran la columnata, su remate, las torres, el pedestal con las gradas, las plantas y las banderas; y según a dónde mira la cara (arriba, al costado, abajo) y si da al río. */
  lamps: { color: string; colonnade: number; crown: number; towers: number; pedestal: number; garden: number; flags: number; aim: number[]; river: number };
  colors: Record<'marble' | 'shade' | 'bronze' | 'pole' | 'fence' | 'hedge' | 'shrub' | 'trunk' | 'frond', string>;
  flowers: { colors: string[]; size: number; perMetre: number };
  /** Columnas: cuántas, cada cuántos grados, radio de la curva, arranque; fuste estriado y liso (perfiles de torno), estrías y plinto (lado, alto). */
  columns: { count: number; step: number; radius: number; base: number; foot: number[][]; fluted: number[][]; plain: number[][]; flutes: number; groove: number; plinth: number[]; top: number };
  /** Muro curvo y entablamento: medio arco (grados), y su corte (de adentro hacia afuera, respecto del radio de las columnas). */
  wall: { halfArc: number; profile: Profile; far: Profile; top: number; reach: number[]; benches: number[][] };
  entablature: { halfArc: number; base: number; profile: Profile; far: Profile };
  /** Dado detrás de cada escudo: ancho, alto, fondo, radio de su frente y altura. */
  dies: { width: number; height: number; depth: number; front: number; base: number };
  /** Terraza de arriba: alto, radio, y las gradas que suben a ella (cuántas, frente de la primera, huella) entre las torres. */
  terrace: { height: number; radius: number; steps: number; front: number; tread: number; half: number };
  /** Torres: a cuánto del eje, su cuerpo, las juntas del mármol (alturas, alto y hondo) y la base del pebetero (x, medio ancho, alto). */
  towers: { z: number; body: Loft; joints: number[]; joint: number[]; brazier: number[] };
  pedestal: { x: number; body: Loft; plaque: { at: number[]; size: number[]; frame: number; seals: number[]; lines: number[] } };
  /** Lo que ocupan las dos figuras sobre el pedestal: centro, medio fondo, medio ancho y alto. */
  pedestalFigures: number[];
  /** Astas (radio de la curva, grosor, base, punta, lanza) y banderas (alto, largo, caída al empezar y al final en grados, onda: alto, largo, y cuánto cambia de una a otra), de norte a sur. */
  poles: { radius: number; thick: number; base: number; top: number; spear: number[]; sides: number };
  flags: { drop: number; size: number[]; droop: number[]; wave: number[]; vary: number; segments: number; lift: number; list: Flag[] };
  /** Jardineras: contorno (lado +z; el otro es su espejo), altura del piso donde están, y sus palmas (x, z, alto). */
  planters: { outline: number[][]; floor: number; palms: number[][] }[];
  garden: { soil: number; hedge: number[]; fence: number[]; shrub: number[]; leaves: number; leaf: number };
  palm: { trunk: number[]; fronds: number; length: number[]; rise: number[]; droop: number; leaflet: number; leaflets: number };
  /** Árboles de las jardineras de los lados: x, z, alto, radio. */
  trees: { color: string; list: number[][] };
}

/** Lo que el hemiciclo necesita de Monuments (world/monuments.ts); alturas del mundo. */
export interface HemicycleKit {
  root: THREE.Group;
  materials: { stone: THREE.Material; rails: THREE.Material };
  /** Rumbo del viento en el marco local (ángulo en planta). */
  wind: number;
  terrain(x: number, z: number): number;
  box(x: number, z: number, halfU: number, halfV: number, angle: number, top: number, floor: boolean, bottom: number): void;
  circle(x: number, z: number, r: number, top: number, floor: boolean, bottom: number): void;
  ring(inner: number, outer: number, angle: number, halfArc: number, top: number, floor: boolean, bottom: number): void;
  tree(x: number, z: number, y: number, height: number, radius: number, color: THREE.Color): void;
  near(o: THREE.Object3D, distance: number): void;
  far(o: THREE.Object3D, distance: number): void;
}

const rand = (k: number, salt: number): number => {
  const v = Math.sin(k * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
const rad = THREE.MathUtils.degToRad;
const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

export class HemicycleBuilder {
  private readonly col: Record<keyof Hemicycle['colors'], THREE.Color>;
  private stone = new Batch();
  private readonly rails = new Batch();
  /** Lo que devuelve el mármol de la luz de los reflectores. */
  private readonly lamp: THREE.Color;
  private base = 0;

  constructor(
    private readonly h: Hemicycle,
    private readonly kit: HemicycleKit,
  ) {
    this.col = colorsOf(h.colors);
    this.lamp = new THREE.Color(h.lamps.color).multiply(this.col.marble);
  }

  build(): void {
    const { h, kit } = this;
    this.base = kit.root.position.y;
    const top = h.entablature.base + 2;
    const mesh = (batch: Batch, material: THREE.Material, name: string): THREE.Mesh => {
      const m = new THREE.Mesh(batch.build(), material);
      m.name = `${h.id}-${name}`;
      m.castShadow = true;
      m.receiveShadow = true;
      kit.root.add(m);
      return m;
    };
    for (const level of [0, 1]) {
      this.stone = new Batch();
      this.stone.flood.splice(0, 3, 0, this.base, top);
      this.colonnade(level);
      this.towers(level);
      this.pedestal(level);
      this.terrace();
      this.poles(level);
      if (!level) for (const side of [-1, 1]) h.planters.forEach((p, k) => this.planter(p, side, k));
      const m = mesh(this.stone, kit.materials.stone, level ? 'far' : 'near');
      (level ? kit.far : kit.near)(m, h.detail.near);
    }
    const garden = mesh(this.rails, kit.materials.rails, 'garden');
    kit.near(garden, h.detail.near);
    this.flags();
    mesh(this.rails, kit.materials.rails, 'flags');
    this.solid();
  }

  /** Ángulo en planta de la columna `k` (de norte a sur; la mitad, sobre −x). */
  private angle(k: number): number {
    const { count, step } = this.h.columns;
    return Math.PI - rad((((count - 1) / 2) - k) * step);
  }

  private polar(r: number, a: number, y: number): THREE.Vector3 {
    return v3(Math.cos(a) * r, y, Math.sin(a) * r);
  }

  /** Mármol veteado: las vetas son del mundo, y el tono las corre para que no sigan de una pieza a otra. `light`: cuánto lo alumbran de noche. */
  private marble(piece: number, light: number, ao?: Surface['ao']): Surface {
    const { aim: [up, side, down], river, crown } = this.h.lamps;
    const { radius } = this.h.columns;
    const edge = this.h.dies.base;
    const lit = new THREE.Color();
    const lamp = (p: THREE.Vector3, n: THREE.Vector3): THREE.Color => {
      const level = light * (Math.max(n.y, 0) * up + (1 - Math.abs(n.y)) * side + Math.max(-n.y, 0) * down);
      // Los reflectores están adentro: el remate y lo que mira al río quedan casi a oscuras.
      const out = Math.max(0, (p.x * n.x + p.z * n.z) / radius) * (p.x < 0 ? 1 : 0);
      return lit.copy(this.lamp).multiplyScalar(level * (1 - (1 - river) * Math.min(1, out)) * (p.y > edge + 0.05 ? crown : 1));
    };
    return { pattern: PATTERN.marble, tone: rand(piece, 1), ao, lamp };
  }

  private put(g: THREE.BufferGeometry, m: THREE.Matrix4, color: THREE.Color, surface: Surface = {}): void {
    if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    this.stone.geometry(g, m, color, surface);
  }

  private colonnade(level: number): void {
    const { h } = this;
    const C = h.columns;
    const L = h.lamps;
    const segments = h.detail.segments[level];
    const sides = h.detail.sides[level];
    const path = (half: number, y: number): THREE.Vector3[] => arc(0, 0, C.radius, Math.PI + rad(half), Math.PI - rad(half), segments, y);
    // El corte va de adentro (a la ciudad) hacia afuera: el recorrido, de sur a norte, deja el centro a su derecha.
    const under = (y: number): number => THREE.MathUtils.clamp(0.55 + (h.columns.base - y) * -0.1, 0.55, 1);
    this.put(sweep(path(h.wall.halfArc, 0), UP, level ? h.wall.far : h.wall.profile, { smoothDeg: 25 }), FLAT, this.col.marble, this.marble(1, L.colonnade * 0.6, (p) => under(p.y)));
    this.put(sweep(path(h.entablature.halfArc, h.entablature.base), UP, level ? h.entablature.far : h.entablature.profile, { smoothDeg: 25 }), FLAT, this.col.marble, this.marble(2, L.colonnade, (_p, n) => (n.y < -0.3 ? 0.6 : 1)));

    const lift = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.translate(0, C.base, 0);
    const shafts = [lift(lathe(C.foot, sides)), lift(lathe(C.plain, sides))];
    const fluted = level ? lathe(C.fluted, sides) : lathe(C.fluted, C.flutes * 2);
    if (!level) {
      const p = fluted.getAttribute('position');
      const row = C.fluted.length;
      // Estrías: un punto sí y otro no se hunden hacia el eje.
      for (let k = 0; k < p.count; k++) if (Math.floor(k / row) % 2) p.setXYZ(k, p.getX(k) * (1 - C.groove), p.getY(k), p.getZ(k) * (1 - C.groove));
    }
    shafts.push(lift(fluted));
    const [size, thick] = C.plinth;
    for (let k = 0; k < C.count; k++) {
      const a = this.angle(k);
      const at = new THREE.Matrix4().makeRotationY(-a).setPosition(this.polar(C.radius, a, 0));
      for (const g of shafts) this.stone.geometry(g, at, this.col.marble, this.marble(10 + k, L.colonnade));
      this.stone.box(at.clone().multiply(new THREE.Matrix4().makeTranslation(0, C.base + thick / 2, 0)), size, thick, size, this.col.marble, this.marble(10 + k, L.colonnade));
      if (level) {
        const cap = C.top - C.plain[C.plain.length - 1][1];
        this.stone.box(at.clone().multiply(new THREE.Matrix4().makeTranslation(0, C.base + C.top - cap / 2, 0)), size, cap, size, this.col.marble);
      }
      const D = h.dies;
      const die = new THREE.Matrix4().makeRotationY(-a).setPosition(this.polar(D.front + D.depth / 2, a, D.base + D.height / 2));
      this.stone.box(die, D.depth, D.height, D.width, this.col.marble, this.marble(30 + k, L.colonnade));
    }
    for (const g of shafts) g.dispose();
  }

  /** Un cuerpo de planta rectangular que cambia de medida con la altura; `x`, `z`, su centro. */
  private loft(body: Loft, x: number, z: number, piece: number, light: number): void {
    const corners = ([y, w, front, back]: number[]): THREE.Vector3[] => [v3(x + front, y, z + w), v3(x + front, y, z - w), v3(x + back, y, z - w), v3(x + back, y, z + w)];
    const surface = this.marble(piece, light);
    for (let k = 1; k < body.length; k++) {
      const [a, b] = [corners(body[k - 1]), corners(body[k])];
      for (let s = 0; s < 4; s++) this.stone.quad(a[s], a[(s + 1) % 4], b[(s + 1) % 4], b[s], this.col.marble, surface);
    }
    const [n, w, s, e] = corners(body[body.length - 1]);
    this.stone.quad(n, w, s, e, this.col.marble, surface);
  }

  private towers(level: number): void {
    const { towers: T, detail, lamps } = this.h;
    const [half, deep] = T.joint;
    let body: Loft = [[-detail.bury, ...T.body[0].slice(1)], ...T.body];
    if (!level) {
      // Las juntas del mármol: el cuerpo se angosta un pelo en cada una.
      for (const y of T.joints) {
        const k = body.findIndex((r) => r[0] > y);
        const [a, b] = [body[k - 1], body[k]];
        const at = (h: number, inset: number): number[] => {
          const t = (h - a[0]) / (b[0] - a[0]);
          return [h, a[1] + (b[1] - a[1]) * t - inset, a[2] + (b[2] - a[2]) * t - inset, a[3] + (b[3] - a[3]) * t + inset];
        };
        body = [...body.slice(0, k), at(y - half, 0), at(y - half / 2, deep), at(y + half / 2, deep), at(y + half, 0), ...body.slice(k)];
      }
    }
    const [x0, x1, w, high, out] = T.brazier;
    for (const side of [-1, 1]) {
      this.loft(body, 0, side * T.z, 50 + side, lamps.towers);
      const cap = out * 1.5;
      this.loft([[-detail.bury, w, x1, x0], [high - cap - out, w, x1, x0], [high - cap, w + out, x1 + out, x0], [high, w + out, x1 + out, x0]], 0, side * T.z, 53 + side, lamps.towers);
    }
  }

  private pedestal(level: number): void {
    const { pedestal: P, detail, lamps } = this.h;
    this.loft([[-detail.bury, ...P.body[0].slice(1)], ...P.body], P.x, 0, 60, lamps.pedestal);
    if (level) return;
    // La placa: marco, los tres sellos arriba y las líneas del texto (que en las fotos no se alcanza a leer).
    const { at: [x, y], size: [w, high, thick], frame, seals: [r, gap, up], lines: [rows, rowGap, from] } = P.plaque;
    const box = (dy: number, dz: number, wide: number, tall: number, out: number): void => this.stone.box(new THREE.Matrix4().makeTranslation(P.x + x + out / 2, y + dy, dz), out, tall, wide, this.col.bronze);
    box(0, 0, w, high, thick);
    for (const s of [-1, 1]) {
      box((s * (high - frame)) / 2, 0, w, frame, thick * 1.5);
      box(0, (s * (w - frame)) / 2, frame, high, thick * 1.5);
    }
    for (const s of [-1, 0, 1]) this.put(new THREE.CylinderGeometry(r * 0.8, r, thick * 1.8, 12).rotateZ(-Math.PI / 2), new THREE.Matrix4().makeTranslation(P.x + x + thick * 0.9, y + up, s * gap), this.col.bronze);
    for (let k = 0; k < rows; k++) box(from - k * rowGap, 0, (w - frame * 4) * (1 - rand(k, 9) * 0.35), rowGap * 0.4, thick * 1.3);
  }

  /** La terraza de atrás del pedestal, con sus gradas de torre a torre. */
  private terrace(): void {
    const { height, radius, steps, front, tread, half } = this.h.terrace;
    const surface = this.marble(70, this.h.lamps.pedestal, 0.92);
    const rise = height / steps;
    const { marble } = this.col;
    for (let k = 0; k < steps; k++) {
      const [x1, x0, y] = [front - k * tread, k === steps - 1 ? 0 : front - (k + 1) * tread, rise * (k + 1)];
      this.stone.quad(v3(x1, y - rise, half), v3(x1, y - rise, -half), v3(x1, y, -half), v3(x1, y, half), marble, surface);
      this.stone.quad(v3(x0, y, half), v3(x1, y, half), v3(x1, y, -half), v3(x0, y, -half), marble, surface);
    }
    const rim = arc(0, 0, radius, Math.PI / 2, (3 * Math.PI) / 2, 24, height);
    for (let k = 0; k + 1 < rim.length; k++) this.stone.tri(v3(0, height, 0), rim[k + 1], rim[k], marble, surface);
  }

  // ------------------------------------------------------------ astas y banderas

  private poles(level: number): void {
    const { poles: P, columns: C } = this.h;
    const [spear, wide] = P.spear;
    const sides = level ? 3 : P.sides;
    const g = lathe([[P.thick, P.base], [P.thick * 0.8, P.top - spear], [wide, P.top - spear * 0.95], [wide * 0.5, P.top - spear * 0.85], [wide, P.top - spear * 0.6], [0, P.top]], sides);
    for (let k = 0; k < C.count; k++) this.stone.geometry(g, new THREE.Matrix4().setPosition(this.polar(P.radius, this.angle(k), 0)), this.col.pole);
    g.dispose();
  }

  /**
   * Banderas con poco viento: caen más cuanto más lejos del asta y se arrugan en ondas que bajan en diagonal. Cada
   * paño es una rejilla de la misma tela, así que las franjas siguen los pliegues.
   */
  private flags(): void {
    const { flags: F, poles: P, lamps } = this.h;
    const [hoist, fly] = F.size;
    const [waveHigh, waveLong] = F.wave;
    this.rails.flood.splice(0, 3, 0, this.base, 1);
    F.list.forEach((flag, k) => {
      const foot = this.polar(P.radius, this.angle(k), P.top - F.drop);
      const turn = this.kit.wind + (rand(k, 3) - 0.5) * F.vary;
      const [ax, az] = [Math.cos(turn), Math.sin(turn)];
      const [d0, d1] = F.droop.map((d) => rad(d * (1 + (rand(k, 4) - 0.5) * F.vary)));
      const phase = rand(k, 5) * TAU;
      const at = (u: number, v: number): THREE.Vector3 => {
        // La integral de una pendiente que crece pareja, con unos pocos pasos.
        let [out, down] = [0, 0];
        const steps = 6;
        for (let s = 0; s < steps; s++) {
          const a = d0 + (d1 - d0) * ((s + 0.5) / steps) * u;
          out += (Math.cos(a) * u * fly) / steps;
          down += (Math.sin(a) * u * fly) / steps;
        }
        const side = waveHigh * Math.min(1, u * 2.2) * (Math.sin((u * fly * TAU) / waveLong - phase + v * 1.3) + 0.35 * Math.sin((u * fly * TAU * 2.1) / waveLong + v * 3 + phase));
        return v3(foot.x + ax * out - az * side, foot.y - down - v * hoist * (1 - 0.06 * u), foot.z + az * out + ax * side);
      };
      const normal = (u: number, v: number): THREE.Vector3 => {
        const e = 0.01;
        return at(u + e, v).sub(at(u - e, v)).cross(at(u, v + e).sub(at(u, v - e))).normalize().negate();
      };
      const patch = (points: number[][], index: number[], color: string, out: number): void => {
        const g = new THREE.BufferGeometry();
        const n = points.map(([u, v]) => normal(u, v));
        g.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap(([u, v], i) => at(u, v).addScaledVector(n[i], out).toArray()), 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(n.flatMap((q) => q.toArray()), 3));
        g.setIndex(index);
        const paint = new THREE.Color(color);
        this.rails.geometry(g, FLAT, paint, { glow: paint.clone().multiplyScalar(lamps.flags) });
      };
      for (const [u0, u1, v0, v1, color] of flag.cloth as [number, number, number, number, string][]) {
        const nu = Math.max(1, Math.round((u1 - u0) * F.segments));
        const nv = Math.max(1, Math.round((v1 - v0) * 2));
        const points: number[][] = [];
        const index: number[] = [];
        for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) points.push([u0 + ((u1 - u0) * i) / nu, v0 + ((v1 - v0) * j) / nv]);
        for (let i = 0; i < nu; i++) {
          for (let j = 0; j < nv; j++) {
            const a = i * (nv + 1) + j;
            index.push(a, a + 1, a + nv + 1, a + 1, a + nv + 2, a + nv + 1);
          }
        }
        patch(points, index, color, 0);
      }
      for (const { at: [u, v], r, points: tips, color } of flag.emblems ?? []) {
        const n = tips ? tips * 2 : 10;
        const points = [[u, v]];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          const q = tips && i % 2 ? r * 0.4 : r;
          points.push([u + (Math.sin(a) * q * hoist) / fly, v - Math.cos(a) * q]);
        }
        const index = Array.from({ length: n }, (_, i) => [0, ((i + 1) % n) + 1, i + 1]).flat();
        // De los dos lados del paño.
        for (const side of [-1, 1]) patch(points, index, color, side * F.lift);
      }
    });
  }

  // ------------------------------------------------------------ jardineras

  private planter(p: Hemicycle['planters'][number], side: number, salt: number): void {
    const { garden: G, flowers, lamps } = this.h;
    const outline = p.outline.map(([x, z]) => v3(x, p.floor, z * side));
    // Visto desde arriba siempre en el mismo sentido, sea el lado que sea.
    if (side < 0) outline.reverse();
    const n = outline.length;
    const centre = outline.reduce((c, q) => c.add(q), v3(0, 0, 0)).divideScalar(n);
    const inset = (q: THREE.Vector3, d: number, y: number): THREE.Vector3 => {
      const to = centre.clone().sub(q).setY(0);
      return q.clone().addScaledVector(to.normalize(), d).setY(p.floor + y);
    };
    const [high, wide, taper] = G.hedge;
    const [fenceHigh, post, every] = G.fence;
    const lift = (q: THREE.Vector3, y: number): THREE.Vector3 => q.clone().setY(p.floor + y);
    const leafy: Surface = { pattern: PATTERN.stucco, glow: this.col.hedge.clone().multiplyScalar(lamps.garden) };
    const bloom = new THREE.OctahedronGeometry(flowers.size).scale(1, 0.6, 1);
    let along = 0;
    for (let k = 0; k < n; k++) {
      const [a, b] = [outline[k], outline[(k + 1) % n]];
      const length = a.distanceTo(b);
      const [a1, b1, a2, b2] = [inset(a, taper, high), inset(b, taper, high), inset(a, wide, high), inset(b, wide, high)];
      this.stone.quad(b, a, a1, b1, this.col.hedge, { ...leafy, ao: 0.75 });
      this.stone.quad(b1, a1, a2, b2, this.col.hedge, leafy);
      this.stone.tri(b2, a2, lift(centre, G.soil), this.col.shrub, leafy);
      const [fa, fb] = [inset(a, -0.05, 0), inset(b, -0.05, 0)];
      this.rails.quad(fb, fa, lift(fa, fenceHigh), lift(fb, fenceHigh), this.col.fence, { pattern: PATTERN.bars }, [along + length, 0, along, fenceHigh]);
      along += length;
      const rail = fa.clone().lerp(fb, 0.5).setY(p.floor + fenceHigh * 0.86);
      const yaw = Math.atan2(-(fb.z - fa.z), fb.x - fa.x);
      this.stone.box(new THREE.Matrix4().makeRotationY(yaw).setPosition(rail), length, post / 2, post / 2, this.col.fence);
      const posts = Math.max(1, Math.round(length / every));
      for (let i = 0; i < posts; i++) {
        const q = fa.clone().lerp(fb, i / posts);
        this.stone.box(new THREE.Matrix4().setPosition(q.x, p.floor + fenceHigh * 0.54, q.z), post, fenceHigh * 1.08, post, this.col.fence);
      }
      // Matas en flor, adentro del seto.
      const [size, tall] = G.shrub;
      const bushes = Math.max(1, Math.round(length / (size * 1.5)));
      for (let i = 0; i < bushes; i++) {
        const seed = salt * 97 + k * 13 + i;
        const q = inset(a.clone().lerp(b, (i + 0.5) / bushes), wide + size * (0.6 + rand(seed, 1)), 0);
        const [r, h] = [size * (0.7 + 0.5 * rand(seed, 2)), tall * (0.7 + 0.5 * rand(seed, 3))];
        const around = (n: number, low: number): THREE.Vector3 => {
          const turn = rand(n, 5) * TAU;
          const up = low + rand(n, 6) * (1.5 - low);
          return v3(Math.cos(turn) * Math.cos(up) * r, G.soil + Math.sin(up) * h, Math.sin(turn) * Math.cos(up) * r).multiplyScalar(0.75 + 0.3 * rand(n, 7)).add(q);
        };
        for (let j = 0; j < G.leaves; j++) {
          // Hojas sueltas que apuntan hacia afuera, más oscuras abajo.
          const n = seed * 61 + j;
          const o = around(n, 0);
          const out = o.clone().sub(q).normalize();
          const turn = rand(n, 8) * TAU;
          const across = v3(Math.cos(turn), 0.3, Math.sin(turn)).multiplyScalar(G.leaf * 0.5);
          const shade = this.col.shrub.clone().multiplyScalar(0.55 + (0.9 * (o.y - p.floor)) / (G.soil + h) * (0.7 + 0.5 * rand(n, 9)));
          this.rails.tri(o.clone().sub(across), o.clone().add(across), o.clone().addScaledVector(out, G.leaf * 1.5), shade, { glow: shade.clone().multiplyScalar(lamps.garden) });
        }
        const blooms = Math.round(flowers.perMetre * size * 2);
        for (let f = 0; f < blooms; f++) {
          const o = around(seed * 7 + f + 5000, 0.4).add(v3(0, G.leaf, 0));
          this.stone.geometry(bloom, new THREE.Matrix4().setPosition(o), new THREE.Color(flowers.colors[f % flowers.colors.length]));
        }
      }
    }
    p.palms.forEach(([x, z, high2], k) => this.palm(v3(x, p.floor + G.soil, z * side), centre, high2, salt * 10 + k + (side > 0 ? 5 : 0)));
  }

  /** Palma enana (fénix): tronco corto y muchas hojas arqueadas de folíolos finos. */
  private palm(at: THREE.Vector3, from: THREE.Vector3, high: number, seed: number): void {
    const P = this.h.palm;
    const [r0, r1, belly, lean] = P.trunk;
    const out = v3(at.x - from.x, 0, at.z - from.z);
    if (out.lengthSq() > 0.01) out.normalize().multiplyScalar(lean);
    const top = at.clone().add(out).setY(at.y + high);
    const trunk = lathe([[r0, 0], [r1, high * 0.35], [r1, high * 0.7], [belly, high * 0.9], [r1 * 0.6, high * 1.04]], 7);
    const pos = trunk.getAttribute('position');
    for (let k = 0; k < pos.count; k++) {
      const t = pos.getY(k) / high;
      pos.setXYZ(k, pos.getX(k) + out.x * t * t, pos.getY(k), pos.getZ(k) + out.z * t * t);
    }
    this.stone.geometry(trunk, new THREE.Matrix4().setPosition(at), this.col.trunk, { ao: 0.8 });
    trunk.dispose();
    for (let f = 0; f < P.fronds; f++) {
      const s = seed * 53 + f;
      const a = (f / P.fronds) * TAU * 2.62;
      const rise = P.rise[0] + (P.rise[1] - P.rise[0]) * rand(s, 1);
      const L = P.length[0] + (P.length[1] - P.length[0]) * rand(s, 2);
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const spine = (t: number): THREE.Vector3 => {
        const q = t * L;
        return v3(top.x + cx * q * (1 - 0.25 * t), top.y + rise * q - (P.droop * q * q) / L, top.z + cz * q * (1 - 0.25 * t));
      };
      const shade = this.col.frond.clone().multiplyScalar(0.75 + 0.45 * rand(s, 3));
      const lit: Surface = { ao: 0.9, glow: shade.clone().multiplyScalar(this.h.lamps.garden) };
      const width = (t: number): number => P.leaflet * Math.min(1, 0.4 + t * 3) * (t > 0.6 ? 1.6 - t : 1);
      for (let j = 0; j < P.leaflets; j++) {
        const [t0, t1] = [j / P.leaflets, (j + 1) / P.leaflets];
        const [p0, p1] = [spine(t0), spine(t0 + (t1 - t0) * 0.6)];
        for (const side of [-1, 1]) {
          // Los folíolos salen inclinados hacia la punta y cuelgan un poco.
          const w = width(t0) * (0.85 + 0.3 * rand(s * 31 + j, side));
          const tip = v3(p1.x - cz * w * side + cx * w * 0.55, p1.y - w * (0.25 + 0.4 * rand(s * 17 + j, side)), p1.z + cx * w * side + cz * w * 0.55);
          if (side > 0) this.rails.tri(p0, p1, tip, shade, lit);
          else this.rails.tri(p1, p0, tip, shade, lit);
        }
      }
    }
  }

  // ------------------------------------------------------------ física

  private solid(): void {
    const { h, kit, base } = this;
    const { terrace: S, columns: C, wall: W, entablature: E, towers: T, pedestal: P } = h;
    const under = base - h.detail.bury;
    const back = Math.PI;
    for (let k = 0; k < S.steps; k++) {
      const x1 = S.front - k * S.tread;
      kit.box(x1 / 2, 0, x1 / 2, S.half, 0, base + (S.height / S.steps) * (k + 1), true, under);
    }
    kit.ring(0, S.radius, back, Math.PI / 2, base + S.height, true, under);
    for (const [inner, outer, top] of W.benches) kit.ring(inner, outer, back, rad(W.halfArc), base + top, true, under);
    kit.ring(W.reach[0], W.reach[1], back, rad(W.halfArc), base + W.top, true, under);
    for (let k = 0; k < C.count; k++) {
      const a = this.angle(k);
      kit.circle(Math.cos(a) * C.radius, Math.sin(a) * C.radius, C.fluted[0][0], base + E.base, false, base + W.top);
    }
    const last = E.profile.reduce((m, p) => Math.max(m, p[1]), 0);
    kit.ring(W.reach[0], W.reach[1], back, rad(E.halfArc), base + E.base + last, true, base + E.base);
    const solid = (body: Loft, x: number, z: number, from: number, to: number): void => {
      const rows = body.filter(([y]) => y >= from && y <= to);
      const [w, front, rear] = [Math.max(...rows.map((r) => r[1])), Math.max(...rows.map((r) => r[2])), Math.min(...rows.map((r) => r[3]))];
      kit.box(x + (front + rear) / 2, z, (front - rear) / 2, w, 0, base + rows[rows.length - 1][0], true, from ? base + from : under);
    };
    const [x0, x1, w, high] = T.brazier;
    for (const side of [-1, 1]) {
      const z = side * T.z;
      solid(T.body, 0, z, 0, T.body[T.body.length - 1][0]);
      kit.box((x0 + x1) / 2, z, (x1 - x0) / 2, w, 0, base + high, true, under);
      kit.circle(T.brazier[5], z, T.brazier[6], base + high + T.brazier[7], false, under);
    }
    solid(P.body, P.x, 0, 0, P.body[P.body.length - 1][0]);
    const [ox, oz, half, halfZ, tall] = h.pedestalFigures;
    kit.box(ox, oz, half, halfZ, 0, base + P.body[P.body.length - 1][0] + tall, false, under);
    for (const { outline, floor } of h.planters) {
      for (const side of [-1, 1]) {
        // El contorno, en tiras a lo ancho: la reja no se cruza caminando.
        const xs = outline.map((q) => q[0]);
        const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
        const strips = 5;
        for (let k = 0; k < strips; k++) {
          const x = lo + ((hi - lo) * (k + 0.5)) / strips;
          const cross: number[] = [];
          outline.forEach(([ax, az], i) => {
            const [bx, bz] = outline[(i + 1) % outline.length];
            if (ax > x !== bx > x) cross.push(az + ((bz - az) * (x - ax)) / (bx - ax));
          });
          const [z0, z1] = [Math.min(...cross), Math.max(...cross)];
          kit.box(x, (side * (z0 + z1)) / 2, (hi - lo) / strips / 2, (z1 - z0) / 2, 0, base + floor + h.garden.fence[0], false, under);
        }
      }
    }
    const green = new THREE.Color(h.trees.color);
    for (const [x, z, height, radius] of h.trees.list) kit.tree(x, z, kit.terrain(x, z), height, radius, green);
  }
}
