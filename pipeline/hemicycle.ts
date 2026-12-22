/**
 * El Hemiciclo de La Rotonda menos los bronces: columnata, torres, pedestal, astas con sus banderas y jardineras. Todo
 * con sus medidas en config/rotonda.json → `body`. Marco local: origen en el centro de la columnata, a nivel de la
 * plataforma; +x, a la ciudad; +z, al norte. Lo arma pipeline/build_rotonda.ts, que lo guarda ya hecho. Largos en m.
 */
import * as THREE from 'three/webgpu';
import { type Profile, arc, lathe, sweep } from '../src/world/classical.ts';

const UP = new THREE.Vector3(0, 1, 0);
const TAU = Math.PI * 2;

/** Un paño de la bandera: [de, hasta] a lo largo (0 = el asta), [de, hasta] a lo alto (0 = arriba) y su color. */
type Cloth = [number, number, number, number, string];
/** Una estrella o un disco (`points` 0) sobre el paño: dónde (como en `Cloth`), radio (del alto) y color. */
interface Emblem {
  at: [number, number];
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

/** Donde hay dos números por nivel de detalle, el primero es el de cerca y el segundo el de lejos. */
export interface Body {
  /** Tramos de la curva, lados de lo torneado y cuánto se entierra. */
  detail: { segments: number[]; sides: number[]; bury: number };
  /** Cuánto bajan las torres y los pebeteros, que tapan el canto de la plataforma. */
  skirt: number;
  colors: Record<'marble' | 'plaque' | 'pole' | 'fence' | 'hedge' | 'shrub' | 'trunk' | 'frond', string>;
  /** De noche: cuánto alumbran la columnata, su remate, las torres, el pedestal con las gradas, las plantas y las banderas; y según a dónde mira la cara (arriba, al costado, abajo) y si da al río. */
  lamps: { colonnade: number; crown: number; towers: number; pedestal: number; garden: number; flags: number; aim: number[]; river: number };
  /** Columnas: cuántas, cada cuántos grados, radio de la curva, arranque; basa, fuste estriado y liso (perfiles de torno), estrías y plinto (lado, alto). */
  columns: { count: number; step: number; radius: number; base: number; foot: number[][]; fluted: number[][]; plain: number[][]; flutes: number; groove: number; plinth: number[]; top: number };
  /** Muro curvo y entablamento: medio arco (grados), y su corte (de adentro hacia afuera, respecto del radio de las columnas). */
  wall: { halfArc: number; profile: Profile; far: Profile };
  entablature: { halfArc: number; base: number; profile: Profile; far: Profile };
  /** Dado detrás de cada escudo: ancho, alto, fondo, radio de su frente y altura. */
  dies: { width: number; height: number; depth: number; front: number; base: number };
  /** Terraza de arriba: alto, radio, y las gradas que suben a ella (cuántas, frente de la primera, huella) entre las torres. */
  terrace: { height: number; radius: number; steps: number; front: number; tread: number; half: number };
  /** Torres: a cuánto del eje, su cuerpo, las juntas del mármol (alturas, medio alto y hondo) y la base del pebetero (atrás, frente, medio ancho, alto, moldura). */
  towers: { z: number; body: Loft; joints: number[]; joint: number[]; brazier: number[] };
  pedestal: { x: number; body: Loft; plaque: { at: number[]; size: number[]; frame: number; seals: number[]; lines: number[] } };
  /** Astas: radio de la curva, grosor, base, punta y lanza (alto, radio). */
  poles: { radius: number; thick: number; base: number; top: number; spear: number[]; sides: number[] };
  /**
   * Banderas, de norte a sur: cuánto bajan de la punta, tamaño (alto, largo), hacia dónde las lleva el viento (grados en
   * planta desde +x), caída al empezar y al final (grados), onda (alto, largo) y cuánto cambia todo de una a otra.
   */
  flags: { drop: number; size: number[]; windDeg: number; droop: number[]; wave: number[]; vary: number; segments: number[]; lift: number; list: Flag[] };
  /** Jardineras: contorno (lado +z; el otro es su espejo), altura del piso donde están, y sus palmas (x, z, alto). */
  planters: { outline: number[][]; floor: number; palms: number[][] }[];
  /** Tierra, seto (alto, ancho, talud), reja (alto, poste, separación, barrotes: grosor y separación), matas (ancho, alto), hojas por mata y su largo. */
  garden: { soil: number; hedge: number[]; fence: number[]; shrub: number[]; leaves: number[]; leaf: number[] };
  flowers: { colors: string[]; size: number; perMetre: number };
  /** Palma enana: tronco (radio abajo, arriba, panza, cuánto se inclina), hojas, largo, cuánto suben, cuánto caen, folíolos (largo, por hoja). */
  palm: { trunk: number[]; fronds: number[]; length: number[]; rise: number[]; droop: number; leaflet: number[]; leaflets: number[] };
}

/** Lo de color liso: por vértice, su lugar, normal, color (en `palette`), tono (0…1) y luz de noche (0…1). */
export interface Plain {
  position: number[];
  normal: number[];
  color: number[];
  shade: number[];
  light: number[];
  /** Triángulos de lo macizo, y los de lo que se ve de los dos lados. */
  solid: number[];
  thin: number[];
}

interface Look {
  color: string;
  /** Tono (0,5 = el de la paleta); en el mármol corre sus vetas. */
  shade?: number;
  light?: number | ((p: THREE.Vector3, n: THREE.Vector3) => number);
}

const rand = (k: number, salt: number): number => {
  const v = Math.sin(k * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
const rad = THREE.MathUtils.degToRad;
const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const FLAT = new THREE.Matrix4();
const { clamp } = THREE.MathUtils;

/** Arma un nivel (0 cerca, 1 lejos). Los colores se agregan a `palette`. */
export function hemicycle(h: Body, level: 0 | 1, palette: string[]): Plain {
  const out: Plain = { position: [], normal: [], color: [], shade: [], light: [], solid: [], thin: [] };
  const known = new Map<string, number>();
  const col = h.colors;

  const paint = (hex: string): number => {
    const k = palette.indexOf(hex);
    return k < 0 ? palette.push(hex) - 1 : k;
  };
  /** Los vértices repetidos se comparten. */
  const vertex = (p: THREE.Vector3, n: THREE.Vector3, { color, shade = 0.5, light = 0 }: Look): number => {
    const lit = typeof light === 'number' ? light : light(p, n);
    const key = [p.x * 1000, p.y * 1000, p.z * 1000, n.x * 60, n.y * 60, n.z * 60, paint(color), shade * 60, lit * 60].map(Math.round).join();
    let v = known.get(key);
    if (v === undefined) {
      known.set(key, (v = out.color.length));
      out.position.push(p.x, p.y, p.z);
      out.normal.push(n.x, n.y, n.z);
      out.color.push(paint(color));
      out.shade.push(shade);
      out.light.push(lit);
    }
    return v;
  };
  const face = (into: number[], points: THREE.Vector3[], look: Look, normal?: THREE.Vector3): void => {
    const n = normal ?? points[1].clone().sub(points[0]).cross(points[2].clone().sub(points[0]));
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    const v = points.map((p) => vertex(p, n, look));
    for (let k = 2; k < v.length; k++) into.push(v[0], v[k - 1], v[k]);
  };
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, look: Look, into = out.solid): void => face(into, [a, b, c, d], look);
  const put = (g: THREE.BufferGeometry, m: THREE.Matrix4, look: Look, into = out.solid): void => {
    const [p, n, index] = [g.getAttribute('position'), g.getAttribute('normal'), g.index];
    const turn = new THREE.Matrix3().getNormalMatrix(m);
    const at = Array.from({ length: p.count }, (_, k) => vertex(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m), new THREE.Vector3().fromBufferAttribute(n, k).applyMatrix3(turn).normalize(), look));
    for (let t = 0; t < (index?.count ?? p.count); t += 3) {
      const v = [0, 1, 2].map((c) => at[index ? index.getX(t + c) : t + c]);
      if (v[0] !== v[1] && v[1] !== v[2] && v[0] !== v[2]) into.push(...v);
    }
  };
  const box = (m: THREE.Matrix4, w: number, high: number, d: number, look: Look): void => put(new THREE.BoxGeometry(w, high, d), m, look);
  const at = (x: number, y: number, z: number, turn = 0): THREE.Matrix4 => new THREE.Matrix4().makeRotationY(turn).setPosition(x, y, z);

  /** Ángulo en planta de la columna `k` (de norte a sur; la mitad, sobre −x). */
  const angle = (k: number): number => Math.PI - rad((((h.columns.count - 1) / 2) - k) * h.columns.step);
  const polar = (r: number, a: number, y: number): THREE.Vector3 => v3(Math.cos(a) * r, y, Math.sin(a) * r);

  /** Mármol: `piece` corre las vetas para que no sigan de una pieza a otra; `light`, cuánto lo alumbran de noche. */
  const marble = (piece: number, light: number): Look => {
    const { aim: [up, side, down], river, crown } = h.lamps;
    return {
      color: col.marble,
      shade: rand(piece, 1),
      light: (p, n) => {
        // Los reflectores están adentro: el remate y lo que mira al río quedan casi a oscuras.
        const away = p.x < 0 ? clamp((p.x * n.x + p.z * n.z) / h.columns.radius, 0, 1) : 0;
        return light * (Math.max(n.y, 0) * up + (1 - Math.abs(n.y)) * side + Math.max(-n.y, 0) * down) * (1 - (1 - river) * away) * (p.y > h.dies.base + 0.05 ? crown : 1);
      },
    };
  };

  function colonnade(): void {
    const C = h.columns;
    const L = h.lamps;
    const sides = h.detail.sides[level];
    const path = (half: number, y: number): THREE.Vector3[] => arc(0, 0, C.radius, Math.PI + rad(half), Math.PI - rad(half), h.detail.segments[level], y);
    // El corte va de adentro (a la ciudad) hacia afuera: el recorrido, de sur a norte, deja el centro a su derecha.
    put(sweep(path(h.wall.halfArc, 0), UP, level ? h.wall.far : h.wall.profile, { smoothDeg: 25 }), FLAT, marble(1, L.colonnade * 0.6));
    put(sweep(path(h.entablature.halfArc, h.entablature.base), UP, level ? h.entablature.far : h.entablature.profile, { smoothDeg: 25 }), FLAT, marble(2, L.colonnade));
    const fluted = level ? lathe(C.fluted, sides) : lathe(C.fluted, C.flutes * 2);
    if (!level) {
      const p = fluted.getAttribute('position');
      // Estrías: un punto sí y otro no se hunden hacia el eje.
      for (let k = 0; k < p.count; k++) if (Math.floor(k / C.fluted.length) % 2) p.setXYZ(k, p.getX(k) * (1 - C.groove), p.getY(k), p.getZ(k) * (1 - C.groove));
      fluted.computeVertexNormals();
    }
    const plain = level ? [C.plain[0], C.plain[C.plain.length - 1]] : C.plain;
    const shafts = [lathe(level ? [C.foot[0], C.foot[C.foot.length - 1]] : C.foot, sides), lathe(plain, sides), fluted];
    const [size, thick] = C.plinth;
    for (let k = 0; k < C.count; k++) {
      const a = angle(k);
      const foot = polar(C.radius, a, C.base);
      const look = marble(10 + k, L.colonnade);
      for (const g of shafts) put(g, at(foot.x, foot.y, foot.z, -a), look);
      box(at(foot.x, foot.y + thick / 2, foot.z, -a), size, thick, size, look);
      const D = h.dies;
      const die = polar(D.front + D.depth / 2, a, D.base + D.height / 2);
      box(at(die.x, die.y, die.z, -a), D.depth, D.height, D.width, marble(30 + k, L.colonnade));
    }
  }

  /** Un cuerpo de planta rectangular que cambia de medida con la altura; `x`, `z`, su centro. */
  function loft(body: Loft, x: number, z: number, look: Look): void {
    const corners = ([y, w, front, back]: number[]): THREE.Vector3[] => [v3(x + front, y, z + w), v3(x + front, y, z - w), v3(x + back, y, z - w), v3(x + back, y, z + w)];
    for (let k = 1; k < body.length; k++) {
      const [a, b] = [corners(body[k - 1]), corners(body[k])];
      for (let s = 0; s < 4; s++) quad(a[s], a[(s + 1) % 4], b[(s + 1) % 4], b[s], look);
    }
    const [n, w, s, e] = corners(body[body.length - 1]);
    quad(n, w, s, e, look);
  }
  const buried = (body: Loft, down = h.detail.bury): Loft => [[-down, ...body[0].slice(1)], ...body];

  function towers(): void {
    const { towers: T, lamps } = h;
    const [half, deep] = T.joint;
    let body = buried(T.body, h.skirt);
    if (!level) {
      // Las juntas del mármol: el cuerpo se angosta un pelo en cada una.
      for (const y of T.joints) {
        const k = body.findIndex((r) => r[0] > y);
        const [a, b] = [body[k - 1], body[k]];
        const row = (high: number, inset: number): number[] => {
          const t = (high - a[0]) / (b[0] - a[0]);
          return [high, a[1] + (b[1] - a[1]) * t - inset, a[2] + (b[2] - a[2]) * t - inset, a[3] + (b[3] - a[3]) * t + inset];
        };
        body = [...body.slice(0, k), row(y - half, 0), row(y - half / 2, deep), row(y + half / 2, deep), row(y + half, 0), ...body.slice(k)];
      }
    }
    const [x0, x1, w, high, lip] = T.brazier;
    for (const side of [-1, 1]) {
      loft(body, 0, side * T.z, marble(50 + side, lamps.towers));
      const cap = lip * 1.5;
      loft([[-h.skirt, w, x1, x0], [high - cap - lip, w, x1, x0], [high - cap, w + lip, x1 + lip, x0], [high, w + lip, x1 + lip, x0]], 0, side * T.z, marble(53 + side, lamps.towers));
    }
  }

  function pedestal(): void {
    const { pedestal: P, lamps } = h;
    loft(buried(P.body), P.x, 0, marble(60, lamps.pedestal));
    // La placa: marco, los tres sellos arriba y las líneas del texto (que en las fotos no se alcanza a leer).
    const { at: [x, y], size: [w, high, thick], frame, seals: [r, gap, up], lines: [rows, rowGap, from] } = P.plaque;
    const look: Look = { color: col.plaque, light: lamps.pedestal };
    const plate = (dy: number, dz: number, wide: number, tall: number, deep: number): void => box(at(P.x + x + deep / 2, y + dy, dz), deep, tall, wide, look);
    plate(0, 0, w, high, thick);
    if (level) return;
    for (const s of [-1, 1]) {
      plate((s * (high - frame)) / 2, 0, w, frame, thick * 1.5);
      plate(0, (s * (w - frame)) / 2, frame, high, thick * 1.5);
    }
    for (const s of [-1, 0, 1]) put(new THREE.CylinderGeometry(r * 0.8, r, thick * 1.8, 12).rotateZ(-Math.PI / 2), at(P.x + x + thick * 0.9, y + up, s * gap), look);
    for (let k = 0; k < rows; k++) plate(from - k * rowGap, 0, (w - frame * 4) * (1 - rand(k, 9) * 0.35), rowGap * 0.4, thick * 1.3);
  }

  /** La terraza de atrás del pedestal, con sus gradas de torre a torre. */
  function terrace(): void {
    const { height, radius, steps, front, tread, half } = h.terrace;
    const look = marble(70, h.lamps.pedestal);
    const rise = height / steps;
    for (let k = 0; k < steps; k++) {
      const [x1, x0, y] = [front - k * tread, k === steps - 1 ? 0 : front - (k + 1) * tread, rise * (k + 1)];
      quad(v3(x1, y - rise, half), v3(x1, y - rise, -half), v3(x1, y, -half), v3(x1, y, half), look);
      quad(v3(x0, y, half), v3(x1, y, half), v3(x1, y, -half), v3(x0, y, -half), look);
    }
    const rim = arc(0, 0, radius, Math.PI / 2, (3 * Math.PI) / 2, level ? 10 : 24, height);
    for (let k = 0; k + 1 < rim.length; k++) face(out.solid, [v3(0, height, 0), rim[k + 1], rim[k]], look);
  }

  function poles(): void {
    const { poles: P, columns: C } = h;
    const [spear, wide] = P.spear;
    const g = level
      ? lathe([[P.thick, P.base], [P.thick, P.top]], P.sides[1])
      : lathe([[P.thick, P.base], [P.thick * 0.8, P.top - spear], [wide, P.top - spear * 0.95], [wide * 0.5, P.top - spear * 0.85], [wide, P.top - spear * 0.6], [0, P.top]], P.sides[0]);
    for (let k = 0; k < C.count; k++) put(g, new THREE.Matrix4().setPosition(polar(P.radius, angle(k), 0)), { color: col.pole });
  }

  /**
   * Banderas con poco viento: caen más cuanto más lejos del asta y se arrugan en ondas que bajan en diagonal. Cada
   * paño es una rejilla de la misma tela, así que las franjas siguen los pliegues.
   */
  function flags(): void {
    const { flags: F, poles: P, lamps } = h;
    const [hoist, fly] = F.size;
    const [waveHigh, waveLong] = F.wave;
    F.list.forEach((flag, k) => {
      const foot = polar(P.radius, angle(k), P.top - F.drop);
      const turn = rad(F.windDeg) + (rand(k, 3) - 0.5) * F.vary;
      const [ax, az] = [Math.cos(turn), Math.sin(turn)];
      const [d0, d1] = F.droop.map((d) => rad(d * (1 + (rand(k, 4) - 0.5) * F.vary)));
      const phase = rand(k, 5) * TAU;
      const spot = (u: number, v: number): THREE.Vector3 => {
        // La integral de una pendiente que crece pareja, con unos pocos pasos.
        let [ahead, down] = [0, 0];
        const steps = 6;
        for (let s = 0; s < steps; s++) {
          const a = d0 + (d1 - d0) * ((s + 0.5) / steps) * u;
          ahead += (Math.cos(a) * u * fly) / steps;
          down += (Math.sin(a) * u * fly) / steps;
        }
        const side = waveHigh * Math.min(1, u * 2.2) * (Math.sin((u * fly * TAU) / waveLong - phase + v * 1.3) + 0.35 * Math.sin((u * fly * TAU * 2.1) / waveLong + v * 3 + phase));
        return v3(foot.x + ax * ahead - az * side, foot.y - down - v * hoist * (1 - 0.06 * u), foot.z + az * ahead + ax * side);
      };
      const normal = (u: number, v: number): THREE.Vector3 => {
        const e = 0.01;
        return spot(u + e, v).sub(spot(u - e, v)).cross(spot(u, v + e).sub(spot(u, v - e))).normalize().negate();
      };
      const patch = (points: number[][], index: number[], color: string, off: number): void => {
        const at2 = points.map(([u, v]) => {
          const n = normal(u, v);
          return vertex(spot(u, v).addScaledVector(n, off), n, { color, light: lamps.flags });
        });
        out.thin.push(...index.map((i) => at2[i]));
      };
      for (const [u0, u1, v0, v1, color] of flag.cloth) {
        const nu = Math.max(1, Math.round((u1 - u0) * F.segments[level]));
        const nv = level ? 1 : Math.max(1, Math.round((v1 - v0) * 2));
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
      if (level) return;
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

  function planter(p: Body['planters'][number], side: number, salt: number): void {
    const { garden: G, flowers, lamps } = h;
    const light = lamps.garden;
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
    const [fenceHigh, post, every, bar, gap] = G.fence;
    const lift = (q: THREE.Vector3, y: number): THREE.Vector3 => q.clone().setY(p.floor + y);
    const hedge = (k: number): Look => ({ color: col.hedge, shade: 0.35 + 0.35 * rand(k + salt * 31, 2), light });
    for (let k = 0; k < n; k++) {
      const [a, b] = [outline[k], outline[(k + 1) % n]];
      const length = a.distanceTo(b);
      const [a1, b1, a2, b2] = [inset(a, taper, high), inset(b, taper, high), inset(a, wide, high), inset(b, wide, high)];
      quad(b, a, a1, b1, hedge(k));
      quad(b1, a1, a2, b2, hedge(k + 7));
      face(out.solid, [b2, a2, lift(centre, G.soil)], { color: col.shrub, shade: 0.2, light });
      const [fa, fb] = [inset(a, -0.05, 0), inset(b, -0.05, 0)];
      const yaw = Math.atan2(-(fb.z - fa.z), fb.x - fa.x);
      const rail = fa.clone().lerp(fb, 0.5);
      const iron: Look = { color: col.fence, light: light * 0.3 };
      box(at(rail.x, p.floor + fenceHigh * 0.86, rail.z, yaw), length, post / 2, post / 2, iron);
      const posts = Math.max(1, Math.round(length / every));
      for (let i = 0; i < posts; i++) {
        const q = fa.clone().lerp(fb, i / posts);
        box(at(q.x, p.floor + fenceHigh * 0.54, q.z, yaw), post, fenceHigh * 1.08, post, iron);
      }
      if (!level) {
        // Barrotes: una tira cada uno.
        const bars = Math.round(length / gap);
        const along = fb.clone().sub(fa).normalize().multiplyScalar(bar / 2);
        for (let i = 0; i < bars; i++) {
          const q = fa.clone().lerp(fb, (i + 0.5) / bars);
          face(out.thin, [q.clone().sub(along), q.clone().add(along), lift(q.clone().add(along), fenceHigh), lift(q.clone().sub(along), fenceHigh)], iron);
        }
      }
      // Matas en flor, adentro del seto: hojas sueltas que apuntan hacia afuera, más oscuras abajo.
      const [size, tall] = G.shrub;
      const bushes = Math.max(1, Math.round(length / (size * 1.5)));
      for (let i = 0; i < bushes; i++) {
        const seed = salt * 97 + k * 13 + i;
        const q = inset(a.clone().lerp(b, (i + 0.5) / bushes), wide + size * (0.6 + rand(seed, 1)), 0);
        const [r, bush] = [size * (0.7 + 0.5 * rand(seed, 2)), tall * (0.7 + 0.5 * rand(seed, 3))];
        const around = (m: number, low: number): THREE.Vector3 => {
          const turn = rand(m, 5) * TAU;
          const up = low + rand(m, 6) * (1.5 - low);
          return v3(Math.cos(turn) * Math.cos(up) * r, G.soil + Math.sin(up) * bush, Math.sin(turn) * Math.cos(up) * r).multiplyScalar(0.75 + 0.3 * rand(m, 7)).add(q);
        };
        const leaf = G.leaf[level];
        for (let j = 0; j < G.leaves[level]; j++) {
          const m = seed * 61 + j;
          const o = around(m, 0);
          const away = o.clone().sub(q).normalize();
          const turn = rand(m, 8) * TAU;
          const across = v3(Math.cos(turn), 0.3, Math.sin(turn)).multiplyScalar(leaf * 0.5);
          const shade = clamp(0.1 + ((0.65 * (o.y - p.floor)) / (G.soil + bush)) * (0.7 + 0.5 * rand(m, 9)), 0, 1);
          face(out.thin, [o.clone().sub(across), o.clone().add(across), o.clone().addScaledVector(away, leaf * 1.5)], { color: col.shrub, shade, light }, away.add(UP));
        }
        if (level) continue;
        for (let f = 0; f < Math.round(flowers.perMetre * size * 2); f++) {
          const o = around(seed * 7 + f + 5000, 0.4).add(v3(0, leaf, 0));
          const away = o.clone().sub(q).setY(flowers.size * 4).normalize();
          const [u, w] = [v3(0, 1, 0).cross(away).normalize().multiplyScalar(flowers.size), v3(0, 0, 0)];
          w.crossVectors(away, u);
          face(out.thin, [o.clone().sub(u), o.clone().sub(w), o.clone().add(u), o.clone().add(w)], { color: flowers.colors[f % flowers.colors.length], light }, away);
        }
      }
    }
    p.palms.forEach(([x, z, tall], k) => palm(v3(x, p.floor + G.soil, z * side), centre, tall, salt * 10 + k + (side > 0 ? 5 : 0)));
  }

  /** Palma enana (fénix): tronco corto y muchas hojas arqueadas de folíolos finos. */
  function palm(foot: THREE.Vector3, from: THREE.Vector3, high: number, seed: number): void {
    const P = h.palm;
    const light = h.lamps.garden;
    const [r0, r1, belly, lean] = P.trunk;
    const away = v3(foot.x - from.x, 0, foot.z - from.z);
    if (away.lengthSq() > 0.01) away.normalize().multiplyScalar(lean);
    const top = foot.clone().add(away).setY(foot.y + high);
    const trunk = lathe([[r0, 0], [r1, high * 0.35], [r1, high * 0.7], [belly, high * 0.9], [r1 * 0.6, high * 1.04]], level ? 4 : 7);
    const pos = trunk.getAttribute('position');
    for (let k = 0; k < pos.count; k++) {
      const t = pos.getY(k) / high;
      pos.setXYZ(k, pos.getX(k) + away.x * t * t, pos.getY(k), pos.getZ(k) + away.z * t * t);
    }
    put(trunk, new THREE.Matrix4().setPosition(foot), { color: col.trunk, light: light * 0.6 });
    const [fronds, leaflets, reach] = [P.fronds[level], P.leaflets[level], P.leaflet[level]];
    for (let f = 0; f < fronds; f++) {
      const s = seed * 53 + f;
      const a = (f / fronds) * TAU * 2.62;
      const rise = P.rise[0] + (P.rise[1] - P.rise[0]) * rand(s, 1);
      const L = P.length[0] + (P.length[1] - P.length[0]) * rand(s, 2);
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const spine = (t: number): THREE.Vector3 => {
        const q = t * L;
        return v3(top.x + cx * q * (1 - 0.25 * t), top.y + rise * q - (P.droop * q * q) / L, top.z + cz * q * (1 - 0.25 * t));
      };
      const look: Look = { color: col.frond, shade: 0.3 + 0.4 * rand(s, 3), light };
      // Una normal por hoja: los folíolos comparten el nervio.
      const up = v3(cx * 0.45, 1, cz * 0.45);
      const width = (t: number): number => reach * Math.min(1, 0.4 + t * 3) * (t > 0.6 ? 1.6 - t : 1);
      for (let j = 0; j < leaflets; j++) {
        const [t0, t1] = [j / leaflets, (j + 1) / leaflets];
        const [p0, p1] = [spine(t0), spine(t0 + (t1 - t0) * (level ? 1 : 0.42))];
        for (const side of [-1, 1]) {
          // Los folíolos salen inclinados hacia la punta y cuelgan un poco.
          const w = width(t0) * (0.85 + 0.3 * rand(s * 31 + j, side));
          const tip = v3(p1.x - cz * w * side + cx * w * 0.55, p1.y - w * (0.25 + 0.4 * rand(s * 17 + j, side)), p1.z + cx * w * side + cz * w * 0.55);
          face(out.thin, [p0, p1, tip], look, up.clone());
        }
      }
    }
  }

  colonnade();
  towers();
  pedestal();
  terrace();
  poles();
  flags();
  for (const side of [-1, 1]) h.planters.forEach((p, k) => planter(p, side, k));
  return out;
}
