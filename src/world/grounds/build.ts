import * as THREE from 'three/webgpu';
import { measure } from '../../render/bounds';
import { pavingIndex } from '../../render/pavingMaterial';
import { pondIndex } from '../../render/pondMaterial';
import { area } from './clip';
import type { Floor, Piece } from './floor';
import type { Point } from './format';
import type { GroundZone } from './grounds';

/** Lado de los pedazos en que se parte una zona, para no dibujar lo que queda fuera de la vista (m). */
const TILE = 160;
/** Cada cuánto se mira qué hay al otro lado de un borde, y largo de los paños de un muro sobre un suelo que sube (m). */
const PROBE = 0.5;
const SPAN = 2;
/** Cuánto se entierra el pie de un muro que baja al relieve (m). */
const BURY = 0.4;

class Mesh {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly uv: number[] = [];
  readonly surface: number[] = [];
  readonly index: number[] = [];

  vertex(x: number, y: number, z: number, n: readonly number[], u: number, v: number, s: number): number {
    this.position.push(x, y, z);
    this.normal.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    this.surface.push(s);
    return this.surface.length - 1;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.normal), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(this.surface), 1));
    g.setIndex(this.surface.length < 65536 ? new THREE.BufferAttribute(new Uint16Array(this.index), 1) : new THREE.BufferAttribute(new Uint32Array(this.index), 1));
    measure(g);
    return g;
  }
}

export interface GroundTile {
  x: number;
  z: number;
  radius: number;
  floors: Floor[];
}

/** Los pisos de una zona repartidos en cuadros, cada uno con el centro y el radio de lo suyo. */
export function tilesOf(zone: GroundZone): GroundTile[] {
  const tiles = new Map<string, Floor[]>();
  for (const f of zone.floors) {
    const { polygon } = f.level;
    const key = [0, 1].map((k) => Math.floor(polygon.reduce((sum, p) => sum + p[k] / polygon.length, 0) / TILE)).join();
    const tile = tiles.get(key);
    if (tile) tile.push(f);
    else tiles.set(key, [f]);
  }
  return [...tiles.values()].map((floors) => {
    const points = floors.flatMap((f) => f.level.polygon);
    const [x, z] = [0, 1].map((k) => points.reduce((sum, p) => sum + p[k] / points.length, 0));
    return { floors, x, z, radius: Math.max(...points.map((p) => Math.hypot(p[0] - x, p[1] - z))) };
  });
}

/** Arma los pisos, muros y bordes de un cuadro, de a un piso por paso; `relief` = la malla del mundo, para los bordes de afuera. */
export function* buildTile(zone: GroundZone, floors: readonly Floor[], relief: (x: number, z: number) => number): Generator<void, { floor: THREE.BufferGeometry; water: THREE.BufferGeometry | null }> {
  const mesh = new Mesh();
  const water = new Mesh();
  const turned = (heading: number, [cx, cz]: Point = [0, 0]) => {
    const [cos, sin] = [Math.cos(heading), Math.sin(heading)];
    return (x: number, z: number): Point => [(x - cx) * cos + (z - cz) * sin, (z - cz) * cos - (x - cx) * sin];
  };
  const usual = turned(zone.heading);
  /** Altura al otro lado de un borde, y si ahí manda el relieve. */
  const beyond = (x: number, z: number): [number, boolean] => {
    const floor = zone.at(x, z);
    return floor ? [floor.y(x, z), false] : [relief(x, z), true];
  };

  for (const f of floors) {
    const { level } = f;
    const along = level.heading === undefined && !level.center ? usual : turned(level.heading ?? zone.heading, level.center);
    const floor = pavingIndex(level.surface);
    const wall = pavingIndex(level.wall ?? 'concreteWall');
    if (level.rugged) rugged(mesh, f, zone, along, floor);
    for (const piece of f.pieces()) {
      if (!level.rugged) cover(mesh, piece.rings, piece.y, along, floor);
      for (const [k, ring] of piece.rings.entries()) edges(mesh, ring, k > 0, piece, wall, beyond);
    }
    if (level.rim) rim(mesh, f, along);
    if (level.water !== undefined) cover(water, f.rings, () => level.water!, along, pondIndex(level.surface));
    yield;
  }
  return { floor: mesh.geometry(), water: water.index.length ? water.geometry() : null };
}

/** Cara de arriba de un piso, con su normal de la pendiente. */
function cover(mesh: Mesh, rings: readonly Point[][], y: (x: number, z: number) => number, along: (x: number, z: number) => Point, surface: number): void {
  const loops = rings.map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, z)));
  const faces = THREE.ShapeUtils.triangulateShape(loops[0], loops.slice(1));
  const points = loops.flat();
  const [x0, z0] = [0, 1].map((k) => rings[0].reduce((sum, p) => sum + p[k] / rings[0].length, 0));
  const d = 0.05;
  const n = new THREE.Vector3(y(x0 - d, z0) - y(x0 + d, z0), 2 * d, y(x0, z0 - d) - y(x0, z0 + d)).normalize().toArray();
  const first = mesh.surface.length;
  for (const p of points) mesh.vertex(p.x, y(p.x, p.y), p.y, n, ...along(p.x, p.y), surface);
  for (const [a, b, c] of faces) {
    // Cara hacia arriba: en (x, z) eso es girar de z hacia x.
    const up = (points[b].x - points[a].x) * (points[c].y - points[a].y) - (points[b].y - points[a].y) * (points[c].x - points[a].x) < 0;
    mesh.index.push(first + a, first + (up ? b : c), first + (up ? c : b));
  }
}

/** Lado de las caras de una ladera quebrada, y a qué distancia de su borde está entera (m). */
const FACET = 1.7;
const EASE = 3.5;
/** Dos pisos que se separan menos que esto (m) son el mismo: entre ellos no va un muro, que se vería como una raya. */
const LEVEL = 0.04;

const lattice = (x: number, z: number): number => {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Ruido suave de −1 a 1, de celda 1. */
function noise(x: number, z: number): number {
  const [i, j] = [Math.floor(x), Math.floor(z)];
  const ease = (t: number): number => t * t * (3 - 2 * t);
  const [u, v] = [ease(x - i), ease(z - j)];
  const row = (k: number): number => lattice(i, k) * (1 - u) + lattice(i + 1, k) * u;
  return (row(j) * (1 - v) + row(j + 1) * v) * 2 - 1;
}

/**
 * Ladera de roca: sus triángulos partidos en caras chicas que entran y salen, quietas en el contorno. Donde sigue
 * otra ladera de roca no hay contorno: la forma sale de la posición y las dos coinciden.
 */
function rugged(mesh: Mesh, floor: Floor, zone: GroundZone, along: (x: number, z: number) => Point, surface: number): void {
  const { rings, points, faces, heights } = floor;
  const amount = floor.level.rugged!;
  const rims = rings.flatMap((ring) =>
    ring.flatMap((a, i): [Point, Point][] => {
      const b = ring[(i + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [mx, mz, nx, nz] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ((b[1] - a[1]) / len) * 0.1, ((a[0] - b[0]) / len) * 0.1];
      const beside = [zone.at(mx + nx, mz + nz), zone.at(mx - nx, mz - nz)].find((f) => f !== floor);
      return beside?.level.rugged ? [] : [[a, b]];
    }),
  );
  const away = (x: number, z: number): number => {
    let d = Infinity;
    for (const [a, b] of rims) {
      const [ux, uz] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.min(1, Math.max(0, ((x - a[0]) * ux + (z - a[1]) * uz) / (ux * ux + uz * uz || 1)));
      d = Math.min(d, Math.hypot(x - a[0] - ux * t, z - a[1] - uz * t));
    }
    return d;
  };
  type Corner = [number, number, number];
  // En capas: bultos largos y bajos, cornisas finas y grietas de arriba a abajo.
  const push = ([x, y, z]: Corner): Corner => {
    const hold = amount * Math.min(1, away(x, z) / EASE);
    if (hold < 1e-3) return [x, y, z];
    const s = x * 0.6 + z * 0.8;
    const t = x * 0.8 - z * 0.6;
    const bulge = noise(s / 11 + t / 23, y / 7);
    const ledge = noise(s / 5 + 40, y / 1.6 + t / 9);
    const crack = -Math.max(0, 1 - Math.abs(noise(s / 6.5 + 80, y / 26)) * 5);
    const n = bulge * 0.6 + ledge * 0.35 + crack * 0.5;
    const m = noise(t / 9 + 120, y / 5);
    return [x + n * hold * 0.8, y + (ledge * 0.35 + m * 0.25) * hold, z + (n * 0.5 + m * 0.5) * hold * 0.8];
  };
  const long = (a: Corner, b: Corner): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const middle = (a: Corner, b: Corner): Corner => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const triangles: [string, string, string, number[]][] = [];
  const corners = new Map<string, { at: Corner; normal: number[] }>();
  const corner = (c: Corner): string => {
    const key = c.map((v) => Math.round(v * 100)).join();
    if (!corners.has(key)) corners.set(key, { at: push(c), normal: [0, 0, 0] });
    return key;
  };
  const split = (a: Corner, b: Corner, c: Corner): void => {
    const [ab, bc, ca] = [long(a, b), long(b, c), long(c, a)];
    const most = Math.max(ab, bc, ca);
    if (most > FACET) {
      if (most === ab) return split(a, middle(a, b), c), split(middle(a, b), b, c);
      if (most === bc) return split(b, middle(b, c), a), split(middle(b, c), c, a);
      return split(c, middle(c, a), b), split(middle(c, a), a, b);
    }
    const keys = [corner(a), corner(b), corner(c)] as const;
    const [p, q, r] = keys.map((k) => corners.get(k)!.at);
    const [e, f] = [q.map((v, k) => v - p[k]), r.map((v, k) => v - p[k])];
    let n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    // De qué lado mira, por el triángulo sin deformar: una cornisa puede quedar boca abajo.
    if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) < 0) {
      n = n.map((v) => -v);
      triangles.push([keys[0], keys[2], keys[1], n]);
    } else triangles.push([...keys, n]);
    for (const k of keys) corners.get(k)!.normal = corners.get(k)!.normal.map((v, i) => v + n[i]);
  };
  for (const face of faces) split(...(face.map((k): Corner => [points[k][0], heights[k], points[k][1]]) as [Corner, Corner, Corner]));
  // Cada cara guarda algo de su propio plano: aristas de roca, no de loma.
  const unit = ([x, y, z]: readonly number[]): number[] => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  for (const [a, b, c, flat] of triangles) {
    const own = unit(flat);
    const at = [a, b, c].map((key) => {
      const { at: [x, y, z], normal } = corners.get(key)!;
      const [u, v] = along(x, z);
      return mesh.vertex(x, y, z, unit(unit(normal).map((value, k) => value + own[k] * 0.55)), u, y + v * 0.4, surface);
    });
    mesh.index.push(at[0], at[1], at[2]);
  }
}

/** Muros de un contorno: donde el otro lado queda más bajo, y donde el relieve de afuera queda más alto. */
function edges(mesh: Mesh, ring: readonly Point[], hole: boolean, piece: Piece, surface: number, beyond: (x: number, z: number) => [number, boolean]): void {
  const turn = area(ring) > 0 !== hole ? 1 : -1;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.01) continue;
    const [ux, uz] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // Hacia afuera del piso.
    const [nx, nz] = [uz * turn, -ux * turn];
    const count = Math.max(1, Math.round(len / PROBE));
    const probe = (t: number): [number, number, boolean] => {
      const s = Math.min(len - 0.02, Math.max(0.02, t));
      const [x, z] = [a[0] + ux * s, a[1] + uz * s];
      return [piece.y(x - nx * 0.02, z - nz * 0.02), ...beyond(x + nx * 0.03, z + nz * 0.03)];
    };
    let start = 0;
    let last = probe(len / count / 2);
    const flush = (end: number): void => {
      const [from, to] = [probe(start + 0.03), probe(end - 0.03)];
      const outside = last[2];
      const top = [from[0], to[0]];
      const low = [from[1], to[1]];
      if (Math.max(top[0] - low[0], top[1] - low[1]) > LEVEL) face(mesh, a, [ux, uz], [nx, nz], start, end, outside ? [low[0] - BURY, low[1] - BURY] : low, top, surface);
      else if (outside && Math.max(low[0] - top[0], low[1] - top[1]) > LEVEL) face(mesh, a, [ux, uz], [-nx, -nz], start, end, top, low, surface);
    };
    for (let k = 1; k < count; k++) {
      const t = ((k + 0.5) * len) / count;
      const here = probe(t);
      const cut = (k * len) / count;
      const sloped = Math.abs(here[1] - last[1]) > 0.005 || Math.abs(here[0] - last[0]) > 0.005;
      // Un salto (otro vecino) o, sobre una pendiente, cada SPAN metros.
      if (here[2] !== last[2] || Math.abs(here[1] - last[1]) > 0.12 || Math.abs(here[0] - last[0]) > 0.12 || (sloped && cut - start >= SPAN)) {
        flush(cut);
        start = cut;
      }
      last = here;
    }
    flush(len);
  }
}

/** Un paño vertical del borde, entre dos distancias a lo largo de él. */
function face(mesh: Mesh, a: Point, u: Point, n: Point, s0: number, s1: number, low: number[], top: number[], surface: number): void {
  const normal = [n[0], 0, n[1]];
  const at = (s: number, y: number): number => mesh.vertex(a[0] + u[0] * s, y, a[1] + u[1] * s, normal, s, y, surface);
  const [p, q, r, t] = [at(s0, low[0]), at(s1, low[1]), at(s1, top[1]), at(s0, top[0])];
  // Vista desde afuera, antihoraria.
  if (u[0] * n[1] - u[1] * n[0] < 0) mesh.index.push(p, r, q, p, t, r);
  else mesh.index.push(p, q, r, p, r, t);
}

/** Bordillo por dentro del contorno, algo más alto que el piso. */
function rim(mesh: Mesh, floor: Floor, along: (x: number, z: number) => Point): void {
  const { width, height, surface } = floor.level.rim!;
  const s = pavingIndex(surface);
  const ring = floor.rings[0];
  const inner = inset(ring, width);
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    const [a, b, c, d] = [ring[i], ring[j], inner[j], inner[i]];
    const top = (p: Point): number => floor.y(p[0], p[1]) + height;
    const first = mesh.surface.length;
    for (const p of [a, b, c, d]) mesh.vertex(p[0], top(p), p[1], [0, 1, 0], ...along(p[0], p[1]), s);
    const up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0;
    mesh.index.push(...(up ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => first + k));
    for (const [p, q, out] of [[a, b, 1], [d, c, -1]] as const) {
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < 0.01) continue;
      const u: Point = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
      const side = area(ring) > 0 ? out : -out;
      face(mesh, p, u, [u[1] * side, -u[0] * side], 0, len, [top(p) - height, top(q) - height], [top(p), top(q)], s);
    }
  }
}

/** El anillo metido `d` m hacia adentro (esquinas a inglete, sin pasarse en las muy agudas). */
export function inset(ring: readonly Point[], d: number): Point[] {
  const turn = area(ring) > 0 ? 1 : -1;
  return ring.map((p, i) => {
    const [a, b] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
    const unit = (q: Point, r: Point): Point => {
      const l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1;
      return [(r[0] - q[0]) / l, (r[1] - q[1]) / l];
    };
    const [u, v] = [unit(a, p), unit(p, b)];
    const [nx, nz] = [-(u[1] + v[1]) * turn, (u[0] + v[0]) * turn];
    const l = Math.hypot(nx, nz) || 1;
    const cos = Math.max(0.35, (-u[1] * turn * nx + u[0] * turn * nz) / l);
    return [p[0] + (nx / l) * (d / cos), p[1] + (nz / l) * (d / cos)];
  });
}
