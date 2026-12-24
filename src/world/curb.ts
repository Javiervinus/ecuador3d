import type pavement from '../../config/pavement.json';

/**
 * Vereda levantada. El worker de calles guarda, por texel, la distancia al borde de la calzada de los
 * carros y cuánto sube el suelo ahí; con eso se arma la malla de cerca (este archivo, en el worker) y se
 * contesta a qué altura se pisa (`riseIn`, en el hilo principal). El alto parte la celda en los mismos dos
 * triángulos, igual que la malla del terreno, y el borde es el que pinta el shader: la distancia con filtro
 * bilineal, que en una esquina es una curva. Lo que se ve es lo que se pisa.
 */
export type RaiseConfig = (typeof pavement)['raise'];

/** Donde el suelo no sube: lugares modelados (con su propia vereda) y pies de puente. */
export interface FlatAreas {
  circles: { x: number; z: number; radius: number }[];
  polygons: number[][];
  /** Suelos propios a ras de la vereda que los rodea: ella llega levantada hasta su borde y un poco por debajo. */
  flush: number[][];
  /** x0, z0, x1, z1 y medio ancho. */
  spans: number[][];
}

/** El bordillo empieza aquí (m desde el borde de la calzada); el asfalto llega hasta un poco antes (ver shading/roads.ts). */
export const CURB_EDGE = 0.07;

export interface RaiseField {
  /** Distancia con signo al borde de la calzada (mm). */
  edge: Int16Array;
  /** Cuánto sube el suelo si está fuera de la calzada (mm). */
  rise: Uint8Array;
}

export interface CurbRequest {
  id: number;
  /** Celdas por lado de la baldosa, y las de su esquina en el tramo. */
  cells: number;
  field: RaiseField;
  /** Altura del terreno en cada vértice (cells + 1 por lado). */
  ground: Float32Array;
  /** Esquina de la baldosa y lado de una celda. */
  x: number;
  z: number;
  step: number;
  /** Tramo, para las coordenadas de la foto. */
  x0: number;
  z0: number;
  size: number;
}

export interface CurbResult {
  id: number;
  ok: true;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  index: Uint32Array;
}

const EDGE = CURB_EDGE * 1000;
/** Lo que se tuerce la distancia dentro de una celda (mm) desde lo que el borde ya no va recto, y en cuántos trechos va entonces. */
const TWIST = 24;
const BENDS = 6;

/** Un valor en un punto de la celda que empieza en `a`, con sus dos triángulos. */
function faceted(values: ArrayLike<number>, side: number, a: number, fx: number, fz: number): number {
  return fx + fz <= 1
    ? values[a] + fx * (values[a + 1] - values[a]) + fz * (values[a + side] - values[a])
    : values[a + side + 1] + (1 - fx) * (values[a + side] - values[a + side + 1]) + (1 - fz) * (values[a + 1] - values[a + side + 1]);
}

/** El mismo punto, con filtro bilineal: así lee la distancia el shader del suelo. */
function bilinear(values: ArrayLike<number>, side: number, a: number, fx: number, fz: number): number {
  const near = values[a] + fx * (values[a + 1] - values[a]);
  return near + fz * (values[a + side] + fx * (values[a + side + 1] - values[a + side]) - near);
}

/** Cuánto sube el suelo en un punto de una celda (fx, fz de 0 a 1), en m. */
export function riseIn({ edge, rise }: RaiseField, side: number, col: number, row: number, fx: number, fz: number): number {
  const a = row * side + col;
  return bilinear(edge, side, a, fx, fz) < EDGE ? 0 : faceted(rise, side, a, fx, fz) / 1000;
}

/** Malla de una baldosa: el piso de la vereda (y lo que sigue hasta volver al nivel del terreno) y la cara del bordillo. */
export function buildCurbs(req: CurbRequest): CurbResult {
  const { cells, ground, step } = req;
  const { edge, rise } = req.field;
  const side = cells + 1;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const height = (p: number): number => ground[p] + (rise[p] > 0 ? rise[p] / 1000 : -0.03);
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    uvs.push((x - req.x0) / req.size, 1 - (z - req.z0) / req.size);
    return positions.length / 3 - 1;
  };
  const lattice = new Int32Array(side * side).fill(-1);
  const slope = (p: number, q: number, span: number): number => (span > 0 ? (height(q) - height(p)) / (span * step) : 0);
  const vertex = (p: number): number => {
    if (lattice[p] >= 0) return lattice[p];
    const c = p % side;
    const r = (p - c) / side;
    const dx = slope(c > 0 ? p - 1 : p, c < cells ? p + 1 : p, (c > 0 ? 1 : 0) + (c < cells ? 1 : 0));
    const dz = slope(r > 0 ? p - side : p, r < cells ? p + side : p, (r > 0 ? 1 : 0) + (r < cells ? 1 : 0));
    const l = Math.hypot(dx, 1, dz);
    return (lattice[p] = push(req.x + c * step, height(p), req.z + r * step, -dx / l, 1 / l, -dz / l));
  };

  const triangle = (a: number, b: number, c: number): void => {
    const points = [a, b, c];
    const out: number[] = [];
    /** Los dos puntos donde el borde corta el triángulo. */
    const cut: { x: number; y: number; z: number; up: number }[] = [];
    for (let k = 0; k < 3; k++) {
      const p = points[k];
      const q = points[(k + 1) % 3];
      if (edge[p] >= EDGE) out.push(vertex(p));
      if (edge[p] >= EDGE === edge[q] >= EDGE) continue;
      const t = (EDGE - edge[p]) / (edge[q] - edge[p]);
      const mix = (u: number, v: number): number => u + (v - u) * t;
      const x = req.x + mix(p % side, q % side) * step;
      const z = req.z + mix(Math.floor(p / side), Math.floor(q / side)) * step;
      const y = mix(height(p), height(q));
      cut.push({ x, y, z, up: mix(rise[p], rise[q]) / 1000 });
      out.push(push(x, y, z, 0, 1, 0));
    }
    for (let k = 1; k + 1 < out.length; k++) index.push(out[0], out[k], out[k + 1]);
    if (cut.length !== 2 || (cut[0].up < 0.012 && cut[1].up < 0.012)) return;
    // La cara del bordillo mira hacia la calzada: contra el gradiente de la distancia.
    const [p, q] = cut;
    let nx = -(q.z - p.z);
    let nz = q.x - p.x;
    const l = Math.hypot(nx, nz);
    if (l < 1e-4) return;
    const high = points.reduce((m, k) => (edge[k] > edge[m] ? k : m));
    const toward = (req.x + (high % side) * step - p.x) * nx + (req.z + Math.floor(high / side) * step - p.z) * nz;
    const sign = toward > 0 ? -1 : 1;
    nx *= sign / l;
    nz *= sign / l;
    const base = push(p.x, p.y, p.z, nx, 0, nz);
    push(q.x, q.y, q.z, nx, 0, nz);
    push(p.x, p.y - Math.max(p.up, 0) - 0.04, p.z, nx, 0, nz);
    push(q.x, q.y - Math.max(q.up, 0) - 0.04, q.z, nx, 0, nz);
    // (q − p) × (abajo − p) · normal decide el giro.
    if (sign < 0) index.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
    else index.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
  };

  // Alto y subida de una sola celda, en el orden que lee `faceted`.
  const low = [0, 0, 0, 0];
  const up = [0, 0, 0, 0];
  /** Una celda donde el borde da la vuelta: va por la curva que pinta el shader. Falso si no lo cruza una sola vez. */
  const curved = (a: number): boolean => {
    // En el sentido de los triángulos que miran arriba: (0, 0), (0, 1), (1, 1), (1, 0).
    const ring = [a, a + side, a + side + 1, a + 1];
    const corners = [[0, 0], [0, 1], [1, 1], [1, 0]];
    const inside: number[] = [];
    let [enter, leave]: ([number, number] | null)[] = [null, null];
    let start = 0;
    for (let k = 0; k < 4; k++) {
      const [p, q] = [ring[k], ring[(k + 1) % 4]];
      if (edge[p] >= EDGE === edge[q] >= EDGE) continue;
      const t = (EDGE - edge[p]) / (edge[q] - edge[p]);
      const [u, v] = [corners[k], corners[(k + 1) % 4]];
      const cut: [number, number] = [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
      if (edge[q] >= EDGE) {
        if (enter) return false;
        [enter, start] = [cut, k + 1];
      } else leave = cut;
    }
    if (!enter || !leave) return false;
    for (let k = start; edge[ring[k % 4]] >= EDGE && inside.length < 4; k++) inside.push(vertex(ring[k % 4]));

    const [u0, v0] = [a % side, Math.floor(a / side)];
    [a, a + 1, a + side, a + side + 1].forEach((p, k) => ([low[k], up[k]] = [height(p), rise[p]]));
    // De la salida a la entrada: la recta entre las dos, corrida hasta el borde.
    const [ex, ez] = [enter[0] - leave[0], enter[1] - leave[1]];
    const length = Math.hypot(ex, ez);
    if (length < 1e-3) return false;
    const [nx, nz] = [-ez / length, ex / length];
    const tops: number[] = [];
    const feet: number[] = [];
    let raised = false;
    for (let k = 0; k <= BENDS; k++) {
      let [fx, fz] = [leave[0] + (ex * k) / BENDS, leave[1] + (ez * k) / BENDS];
      const twist = edge[a] - edge[a + 1] - edge[a + side] + edge[a + side + 1];
      const gx = (z: number): number => edge[a + 1] - edge[a] + twist * z;
      const gz = (x: number): number => edge[a + side] - edge[a] + twist * x;
      for (let n = 0; k > 0 && k < BENDS && n < 4; n++) {
        const rate = gx(fz) * nx + gz(fx) * nz;
        if (Math.abs(rate) < 1) break;
        const move = (EDGE - bilinear(edge, side, a, fx, fz)) / rate;
        [fx, fz] = [Math.min(1, Math.max(0, fx + nx * move)), Math.min(1, Math.max(0, fz + nz * move))];
      }
      const [x, z] = [req.x + (u0 + fx) * step, req.z + (v0 + fz) * step];
      const y = faceted(low, 2, 0, fx, fz);
      const lift = Math.max(0, faceted(up, 2, 0, fx, fz) / 1000);
      raised ||= lift >= 0.012;
      tops.push(push(x, y, z, 0, 1, 0));
      // La cara mira hacia la calzada: contra el gradiente de la distancia.
      const [tx, tz] = [-gx(fz), -gz(fx)];
      const l = Math.hypot(tx, tz) || 1;
      feet.push(push(x, y, z, tx / l, 0, tz / l));
      push(x, y - lift - 0.04, z, tx / l, 0, tz / l);
    }
    // En abanico desde la esquina que está en la diagonal de la celda: así el alto es el de sus dos triángulos (`faceted`).
    const [first, last] = [inside[0], inside[inside.length - 1]];
    const diagonal = (k: number): boolean => ring[(start + k) % 4] === a + 1 || ring[(start + k) % 4] === a + side;
    const middle = BENDS / 2;
    if (inside.length === 3 && !diagonal(1)) {
      for (let k = 0; k < BENDS; k++) index.push(k < middle ? last : first, tops[k], tops[k + 1]);
      index.push(first, last, tops[middle], first, inside[1], last);
    } else {
      const hub = inside.length === 3 ? inside[1] : inside.length === 2 && diagonal(1) ? last : first;
      for (let k = 0; k < BENDS; k++) index.push(hub, tops[k], tops[k + 1]);
      if (inside.length > 1 && hub !== last) index.push(hub, last, tops[0]);
      if (inside.length > 1 && hub !== first) index.push(hub, tops[BENDS], first);
    }
    if (raised) for (let k = 0; k < BENDS; k++) index.push(feet[k], feet[k] + 1, feet[k + 1], feet[k] + 1, feet[k + 1] + 1, feet[k + 1]);
    return true;
  };

  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const a = r * side + c;
      const [b, d, e] = [a + side, a + 1, a + side + 1];
      if (!rise[a] && !rise[b] && !rise[d] && !rise[e]) continue;
      if (Math.abs(edge[a] + edge[e] - edge[b] - edge[d]) > TWIST && curved(a)) continue;
      if (rise[a] || rise[b] || rise[d]) triangle(a, b, d);
      if (rise[b] || rise[d] || rise[e]) triangle(d, b, e);
    }
  }
  return {
    id: req.id,
    ok: true,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    index: new Uint32Array(index),
  };
}
