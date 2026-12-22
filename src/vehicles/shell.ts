import type { Finish, MeshBuilder, Vec3 } from './meshBuilder';

/** Curva por puntos [entrada, salida], suave y sin pasarse de ellos. */
export type Curve = readonly (readonly number[])[];

/**
 * Carrocería de un vehículo: un volumen descrito por sus perfiles (m; x adelante desde el centro, y desde el
 * suelo, z al costado). La cabina se funde con el cuerpo.
 */
export interface BodyShape {
  /** Altura del eje desde el que se ve todo el contorno de cada sección. */
  spine: number;
  floor: number;
  /** Cuánto se retira la trompa y la cola según la altura. */
  nose: Curve;
  tail: Curve;
  /** Línea de arriba sin la cabina: capó, borde de las ventanas, maletero. */
  top: Curve;
  /** Cuánto se mete el costado según la altura y según el largo. */
  side: Curve;
  plan: Curve;
  /** Cuánto cae la línea de arriba hacia los costados. */
  crown: number;
  /** Cuánto se curvan hacia los costados la trompa y la cola. */
  bow: readonly number[];
  /** Redondeo de las esquinas de adelante y de atrás (vistas de arriba) y de los cantos de arriba y de abajo. */
  corner: readonly number[];
  edge: readonly number[];
  /** Cuánto salta el guardafango alrededor de la rueda. */
  flare: number;
  cabin?: {
    /** Parabrisas y luneta: [x, y] abajo y arriba, y cuánto se curvan. */
    screen: Curve;
    back: Curve;
    bow: readonly number[];
    roof: Curve;
    crown: number;
    /** Medio ancho según la altura. */
    side: Curve;
    corner: readonly number[];
    edge: number;
    /** Redondeo donde se une al cuerpo. */
    blend: number;
  };
}

export interface ShellSize {
  length: number;
  width: number;
  height: number;
  /** Ruedas: x de cada eje, su radio, y el del arco. */
  axles: readonly number[];
  wheelRadius: number;
  archRadius: number;
}

/** Cuánto detalle: anillos a lo largo, puntos por media sección, y si se abren los arcos de las ruedas. */
export interface ShellDetail {
  rings: number;
  points: number;
  arches: number;
}

const LUT = 768;

/** La curva en una tabla: se consulta cientos de miles de veces. Interpolación cúbica monótona. */
function table(curve: Curve): (t: number) => number {
  const n = curve.length;
  if (n === 1) return () => curve[0][1];
  const [x0, x1] = [curve[0][0], curve[n - 1][0]];
  const slope = curve.slice(1).map((p, i) => (p[1] - curve[i][1]) / (p[0] - curve[i][0]));
  const m = curve.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const [a, b] = [slope[i - 1], slope[i]];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  const values = new Float32Array(LUT + 1);
  let k = 0;
  for (let i = 0; i <= LUT; i++) {
    const x = x0 + ((x1 - x0) * i) / LUT;
    while (k < n - 2 && x > curve[k + 1][0]) k++;
    const h = curve[k + 1][0] - curve[k][0];
    const t = (x - curve[k][0]) / h;
    values[i] = (1 + 2 * t) * (1 - t) ** 2 * curve[k][1] + t * (1 - t) ** 2 * h * m[k] + t * t * (3 - 2 * t) * curve[k + 1][1] + t * t * (t - 1) * h * m[k + 1];
  }
  const scale = LUT / (x1 - x0);
  return (x) => {
    const f = Math.min(Math.max((x - x0) * scale, 0), LUT - 1e-3);
    const i = f | 0;
    return values[i] + (values[i + 1] - values[i]) * (f - i);
  };
}

const smoothMax = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};

/** Distancia (aproximada) a la carrocería: negativa adentro. */
export type Field = (x: number, y: number, z: number) => number;

export function shellField(shape: BodyShape, size: ShellSize): Field {
  const [L, W] = [size.length / 2, size.width / 2];
  const [nose, tail, top, side, plan] = [shape.nose, shape.tail, shape.top, shape.side, shape.plan].map(table);
  const c = shape.cabin;
  const cabin = c && { ...c, roofAt: table(c.roof), sideAt: table(c.side), front: plane(c.screen, 1), rear: plane(c.back, -1) };
  return (x, y, z) => {
    const w = Math.abs(z);
    const u = (w / W) * (w / W);
    let flare = 0;
    if (shape.flare > 0) {
      for (const axle of size.axles) {
        const d = (Math.hypot(x - axle, y - size.wheelRadius) - size.archRadius) / 0.09;
        if (d < 3) flare += shape.flare * Math.exp(-Math.max(d, 0) * Math.max(d, 0) * 1.4);
      }
    }
    const flank = w - (W - side(y) - plan(x) + flare);
    const ahead = x - (L - nose(y) - shape.bow[0] * u);
    const behind = -x - (L - tail(y) - shape.bow[1] * u);
    const over = y - (top(x) - shape.crown * u);
    const under = shape.floor - y;
    const hull = smoothMax(smoothMax(flank, ahead, shape.corner[0]), behind, shape.corner[1]);
    const body = smoothMax(smoothMax(hull, over, shape.edge[0]), under, shape.edge[1]);
    if (!cabin) return body;
    const wall = w - cabin.sideAt(y);
    let glass = smoothMax(smoothMax(wall, cabin.front(x + cabin.bow[0] * u, y), cabin.corner[0]), cabin.rear(x - cabin.bow[1] * u, y), cabin.corner[1]);
    glass = smoothMax(glass, y - (cabin.roofAt(x) - cabin.crown * u), cabin.edge);
    // La cabina no se sale del contorno del cuerpo: una luneta inclinada asomaría por la cola.
    glass = Math.max(glass, hull, shape.spine - y);
    return -smoothMax(-body, -glass, cabin.blend);
  };
}

/** Distancia a un vidrio inclinado que pasa por dos puntos [x, y]; `facing` 1 = mira adelante. */
function plane(line: Curve, facing: number): (x: number, y: number) => number {
  const [[x0, y0], [x1, y1]] = line;
  const l = Math.hypot(x1 - x0, y1 - y0);
  const [nx, ny] = [((y1 - y0) / l) * facing, (-(x1 - x0) / l) * facing];
  return (x, y) => (x - x0) * nx + (y - y0) * ny;
}

export function fieldNormal(f: Field, [x, y, z]: Vec3): Vec3 {
  const e = 0.006;
  const n = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

/** Hacia el costado (positivo) o hacia la trompa o la cola: la esquina, donde el dibujo cambia de vista, está en 0. */
export const cornerSide = (n: Vec3): number => Math.abs(n[2]) - Math.abs(n[0]) * 1.05;

/** Dónde dobla la carrocería a la altura `y`: x (positivo, hacia `end`) y z de la esquina. */
export function cornerAt(field: Field, size: ShellSize, y: number, end: 1 | -1): [x: number, z: number] {
  const [reach, x0] = [size.length + size.width, (size.length / 2 - size.width * 0.36) * end];
  let at: Vec3 = [x0, y, 0];
  let [lo, hi] = [0, Math.PI / 2];
  for (let i = 0; i < 16; i++) {
    const a = (lo + hi) / 2;
    at = cast(field, [x0, y, 0], [Math.cos(a) * end, 0, Math.sin(a)], reach);
    if (cornerSide(fieldNormal(field, at)) < 0) lo = a;
    else hi = a;
  }
  return [at[0] * end, at[2]];
}

/** Media carrocería muestreada fino: de ahí salen todos los niveles de detalle. */
export interface ShellScan {
  field: Field;
  size: ShellSize;
  floor: number;
  rows: number;
  columns: number;
  points: Float32Array;
}

const ROWS = 132;
const COLUMNS = 72;

/** Dónde corta el contorno un rayo que sale de adentro. */
function cast(f: Field, o: Vec3, d: Vec3, reach: number): Vec3 {
  let [near, far] = [0, reach];
  for (let i = 0; i < 13; i++) {
    const mid = (near + far) / 2;
    if (f(o[0] + d[0] * mid, o[1] + d[1] * mid, o[2] + d[2] * mid) < 0) near = mid;
    else far = mid;
  }
  return [o[0] + d[0] * near, o[1] + d[1] * near, o[2] + d[2] * near];
}

/**
 * Recorre la carrocería como una cápsula: anillos alrededor de su eje y, en las dos puntas, un abanico
 * que se cierra en el centro de la trompa y de la cola.
 */
export function scanShell(shape: BodyShape, size: ShellSize): ShellScan {
  const field = shellField(shape, size);
  const cap = Math.min(size.width * 0.36, size.length * 0.2);
  const reach = Math.hypot(size.width, size.height) + cap;
  const points = new Float32Array((ROWS + 1) * (COLUMNS + 1) * 3);
  const [x0, x1] = [-size.length / 2 + cap, size.length / 2 - cap];
  const fan = 0.22;
  for (let i = 0; i <= ROWS; i++) {
    const t = i / ROWS;
    let [x, phi] = [0, 0];
    if (t < fan) [x, phi] = [x0, (-Math.PI / 2) * (1 - t / fan)];
    else if (t > 1 - fan) [x, phi] = [x1, (Math.PI / 2) * (1 - (1 - t) / fan)];
    else x = x0 + ((x1 - x0) * (t - fan)) / (1 - 2 * fan);
    const [forward, out] = [Math.sin(phi), Math.cos(phi)];
    for (let j = 0; j <= COLUMNS; j++) {
      const a = -Math.PI / 2 + (Math.PI * j) / COLUMNS;
      const p = cast(field, [x, shape.spine, 0], [forward, out * Math.sin(a), Math.abs(out * Math.cos(a)) < 1e-9 ? 0 : out * Math.cos(a)], reach);
      points.set(p, (i * (COLUMNS + 1) + j) * 3);
    }
  }
  return { field, size, floor: shape.floor, rows: ROWS, columns: COLUMNS, points };
}

/** Reparte `count` cortes donde más se dobla la línea: `weight` por tramo → posiciones con decimales. */
function spread(weight: Float32Array, count: number): number[] {
  const total = weight.reduce((a, b) => a + b, 0);
  const out = [0];
  let [k, sum] = [0, 0];
  for (let i = 1; i < count; i++) {
    const goal = (total * i) / count;
    while (k < weight.length - 1 && sum + weight[k] < goal) sum += weight[k++];
    out.push(k + (goal - sum) / Math.max(weight[k], 1e-9));
  }
  out.push(weight.length);
  return out;
}

/** Peso de cada tramo de una línea: su largo y cuánto dobla. */
function weigh(points: Vec3[], bend: number, out: Float32Array, scale: number): void {
  let length = 0;
  const seg = points.slice(1).map((p, i) => [p[0] - points[i][0], p[1] - points[i][1], p[2] - points[i][2]] as const);
  const len = seg.map((s) => Math.hypot(s[0], s[1], s[2]));
  for (const l of len) length += l;
  for (let i = 0; i < seg.length; i++) {
    out[i] += (scale * len[i]) / length;
    if (i === 0 || len[i] < 1e-6 || len[i - 1] < 1e-6) continue;
    const cos = (seg[i][0] * seg[i - 1][0] + seg[i][1] * seg[i - 1][1] + seg[i][2] * seg[i - 1][2]) / (len[i] * len[i - 1]);
    const turn = Math.acos(Math.min(Math.max(cos, -1), 1)) * bend * scale;
    out[i] += turn / 2;
    out[i - 1] += turn / 2;
  }
}

/** Cómo se pinta la carrocería: dónde se lee su dibujo según el punto y hacia dónde mira. */
export interface ShellSkin {
  /** Vista del dibujo que le toca a una cara. */
  chart(n: Vec3, corners: readonly Vec3[]): number;
  texel(chart: number, p: Vec3): readonly [number, number, number];
  finish: Finish;
  dark: Finish;
  /** Forro del balde. */
  liner: Finish;
  /** Balde abierto: [atrás, adelante, medio ancho, piso]. */
  bed?: readonly number[];
}

/** Arma la carrocería con el detalle pedido, con los arcos de las ruedas recortados y su hueco oscuro. */
export function buildShell(b: MeshBuilder, scan: ShellScan, skin: ShellSkin, detail: ShellDetail): void {
  const { points, columns, rows, field, size } = scan;
  const at = (i: number, j: number): Vec3 => {
    const o = (i * (columns + 1) + j) * 3;
    return [points[o], points[o + 1], points[o + 2]];
  };
  // Anillos: donde más cambia el perfil a lo largo, y parejos sobre los arcos de las ruedas.
  const along = new Float32Array(rows);
  for (let j = Math.floor(columns * 0.3); j <= columns; j += 3) weigh(Array.from({ length: rows + 1 }, (_, i) => at(i, j)), detail.arches ? 0.55 : 1.4, along, 1);
  for (let i = 0; i < rows && detail.arches; i++) {
    const x = at(i, columns >> 1)[0];
    if (size.axles.some((axle) => Math.abs(x - axle) < size.archRadius * 1.15)) along[i] *= 1.8;
  }
  const smooth = along.map((v, i) => (along[Math.max(i - 1, 0)] + 2 * v + along[Math.min(i + 1, rows - 1)]) / 4);
  const stations = spread(smooth, detail.rings);

  // Pesos de cada anillo, suavizados con los vecinos para que las filas no zigzagueen.
  const weights = Array.from({ length: rows + 1 }, (_, i) => {
    const w = new Float32Array(columns);
    weigh(Array.from({ length: columns + 1 }, (_, j) => at(i, j)), 0.8, w, 1);
    // Lo de abajo no se ve: basta con cerrarlo.
    for (let j = 0; j < columns; j++) if (at(i, j)[1] < scan.floor + 0.02 && at(i, j + 1)[1] < scan.floor + 0.02) w[j] *= 0.15;
    return w;
  });
  const lerp = (a: Vec3, c: Vec3, t: number): Vec3 => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, a[2] + (c[2] - a[2]) * t];
  const grid: Vec3[][] = stations.map((s) => {
    const i = Math.min(Math.floor(s), rows - 1);
    const t = s - i;
    const w = new Float32Array(columns);
    let total = 0;
    for (let k = -3; k <= 3; k++) {
      const row = weights[Math.min(Math.max(Math.round(s) + k, 1), rows - 1)];
      for (let j = 0; j < columns; j++) w[j] += row[j];
    }
    for (const v of w) total += v;
    for (let j = 0; j < columns; j++) w[j] = (w[j] + (w[Math.max(j - 1, 0)] + w[Math.min(j + 1, columns - 1)]) / 2) / total;
    return spread(w, detail.points).map((c) => {
      const j = Math.min(Math.floor(c), columns - 1);
      return lerp(lerp(at(i, j), at(i + 1, j), t), lerp(at(i, j + 1), at(i + 1, j + 1), t), c - j);
    });
  });
  const normals = grid.map((ring) => ring.map((p) => fieldNormal(field, p)));

  // Lo que se quita: la parte del costado dentro del arco de cada rueda.
  const inner = size.width * 0.27;
  const { bed } = skin;
  const rail = bed ? scan.points.reduce((top, _, k) => (k % 3 === 0 && points[k] > bed[0] && points[k] < bed[1] ? Math.max(top, points[k + 1]) : top), 0) : 0;
  const keep = (p: Vec3): number => {
    let out = Infinity;
    // La boca del balde: la tapa de arriba, entre las paredes.
    if (bed) out = Math.max(rail - 0.1 - p[1], bed[0] - p[0], p[0] - bed[1], Math.abs(p[2]) - bed[2]);
    if (!detail.arches) return out;
    for (const axle of size.axles) out = Math.min(out, Math.max(Math.hypot(p[0] - axle, p[1] - size.wheelRadius) - size.archRadius, inner - Math.abs(p[2])));
    return out;
  };
  interface Corner {
    p: Vec3;
    n: Vec3;
    keep: number;
    id: number;
  }
  const M = detail.points + 1;
  for (const side of [1, -1]) {
    const corner = (i: number, j: number): Corner => {
      const [p, n] = [grid[i][j], normals[i][j]];
      return { p: [p[0], p[1], p[2] * side], n: [n[0], n[1], n[2] * side], keep: keep(p), id: i * M + j };
    };
    const shared = new Map<number, number>();
    const chartOf = (list: Corner[]): number => {
      const n: Vec3 = [0, 1, 2].map((k) => list.reduce((sum, c) => sum + c.n[k], 0) / list.length) as unknown as Vec3;
      return n[1] < -0.75 ? 7 : skin.chart(n, list.map((c) => c.p));
    };
    /** Una cara sobre la esquina se parte justo en ella: el cambio de vista del dibujo no sale a dientes. */
    const emit = (list: Corner[]): void => {
      if (list.length < 3) return;
      const turn = list.map((c) => cornerSide(c.n));
      if (turn.some((t) => t > 0) && turn.some((t) => t < 0)) {
        const halves: [Corner[], Corner[]] = [[], []];
        list.forEach((c, k) => {
          const [next, t, u] = [list[(k + 1) % list.length], turn[k], turn[(k + 1) % list.length]];
          if (t >= 0) halves[0].push(c);
          if (t <= 0) halves[1].push(c);
          if (t * u >= 0) return;
          const cut = t / (t - u);
          const middle: Corner = { p: lerp(c.p, next.p, cut), n: lerp(c.n, next.n, cut), keep: 1, id: -1 };
          for (const half of halves) half.push(middle);
        });
        const charts = halves.map(chartOf);
        if (charts[0] !== charts[1]) return halves.forEach((half, k) => put(half, charts[k]));
      }
      put(list, chartOf(list));
    };
    const put = (list: Corner[], chart: number): void => {
      if (list.length < 3) return;
      const below = chart === 7;
      const ids = list.map((c) => {
        const key = c.id * 8 + chart;
        const known = c.id >= 0 ? shared.get(key) : undefined;
        if (known !== undefined) return known;
        const id = b.vertex(c.p, c.n, below ? skin.dark : skin.finish, below ? undefined : skin.texel(chart, c.p));
        if (c.id >= 0) shared.set(key, id);
        return id;
      });
      for (let k = 1; k < ids.length - 1; k++) {
        if (side > 0) b.triangle(ids[0], ids[k], ids[k + 1]);
        else b.triangle(ids[0], ids[k + 1], ids[k]);
      }
    };
    const clip = (tri: Corner[]): void => {
      const inside = tri.filter((c) => c.keep > 0).length;
      if (inside === 0) return;
      if (inside === 3) return emit(tri);
      const out: Corner[] = [];
      for (let k = 0; k < 3; k++) {
        const [a, c] = [tri[k], tri[(k + 1) % 3]];
        if (a.keep > 0) out.push(a);
        if (a.keep > 0 !== c.keep > 0) {
          // El corte exacto sobre el arco, para que el borde salga redondo.
          let [lo, hi] = a.keep > 0 ? [0, 1] : [1, 0];
          for (let i = 0; i < 12; i++) {
            const mid = (lo + hi) / 2;
            const p = lerp(a.p, c.p, mid);
            if (keep(p) > 0) lo = mid;
            else hi = mid;
          }
          out.push({ p: lerp(a.p, c.p, lo), n: lerp(a.n, c.n, lo), keep: 1, id: -1 });
        }
      }
      emit(out);
    };
    for (let i = 0; i < detail.rings; i++) {
      for (let j = 0; j < detail.points; j++) {
        const [a, c, d, e] = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
        const flat = (p: Corner, q: Corner): boolean => Math.hypot(p.p[0] - q.p[0], p.p[1] - q.p[1], p.p[2] - q.p[2]) < 1e-4;
        if (!flat(a, c)) clip([a, c, d]);
        if (!flat(d, e)) clip([a, d, e]);
      }
    }
    if (bed && side > 0) addBed(b, bed, rail, field, skin.liner, detail.arches);
    // El hueco de cada rueda: media caña y fondo.
    for (const axle of detail.arches ? size.axles : []) {
      const [cy, r] = [size.wheelRadius, size.archRadius];
      const from = Math.asin(Math.min(Math.max((scan.floor - cy) / r, -1), 1));
      const steps = detail.arches;
      const rim = Array.from({ length: steps + 1 }, (_, k) => {
        const t = from + ((Math.PI - 2 * from) * k) / steps;
        const [x, y] = [axle + r * Math.cos(t), cy + r * Math.sin(t)];
        let [lo, hi] = [0, size.width];
        for (let i = 0; i < 14; i++) {
          const mid = (lo + hi) / 2;
          if (field(x, y, mid) < 0) lo = mid;
          else hi = mid;
        }
        return { x, y, z: lo, n: [-Math.cos(t), -Math.sin(t), 0] as Vec3 };
      });
      const deep = rim.map((q) => b.vertex([q.x, q.y, inner * side], q.n, skin.dark));
      const edge = rim.map((q) => b.vertex([q.x, q.y, Math.max(q.z, inner) * side], q.n, skin.dark));
      const wall = rim.map((q) => b.vertex([q.x, q.y, inner * side], [0, 0, side], skin.dark));
      const middle = b.vertex([axle, scan.floor, inner * side], [0, 0, side], skin.dark);
      for (let k = 0; k < steps; k++) {
        if (side > 0) {
          b.quad(edge[k], edge[k + 1], deep[k + 1], deep[k]);
          b.triangle(middle, wall[k], wall[k + 1]);
        } else {
          b.quad(edge[k], deep[k], deep[k + 1], edge[k + 1]);
          b.triangle(middle, wall[k + 1], wall[k]);
        }
      }
    }
  }
}

/** Forro del balde: paredes y piso acanalados, y un reborde que monta sobre el filo de la carrocería. */
function addBed(b: MeshBuilder, [back, front, half, floor]: readonly number[], rail: number, field: Field, finish: Finish, detail: number): void {
  // Alto de la carrocería en (x, z): lo más arriba que sigue adentro.
  const topAt = (x: number, z: number): number => {
    let [lo, hi] = [floor, rail + 0.1];
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (field(x, mid, z) < 0) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const y = topAt((back + front) / 2, half) + 0.004;
  b.face([back, floor, half], [front, floor, half], [front, floor, -half], [back, floor, -half], finish);
  b.face([back, floor, -half], [front, floor, -half], [front, y, -half], [back, y, -half], finish);
  b.face([front, floor, half], [back, floor, half], [back, y, half], [front, y, half], finish);
  b.face([back, floor, half], [back, floor, -half], [back, y, -half], [back, y, half], finish);
  b.face([front, floor, -half], [front, floor, half], [front, y, half], [front, y, -half], finish);
  // De lejos, solo el hueco.
  if (!detail) return;
  const [cx, length] = [(back + front) / 2, front - back];
  const lip = BED.lip;
  for (const side of [1, -1]) b.box([cx, y, side * (half + lip * 0.2)], [length + lip, BED.rise, lip], finish);
  for (const [x, sign] of [[back, -1], [front, 1]] as const) b.box([x + sign * lip * 0.2, topAt(x + sign * lip * 0.4, half * 0.6) + 0.004, 0], [lip, BED.rise, half * 2], finish);
  if (detail < 10) return;
  const ribs = Math.round((half * 2) / BED.pitch);
  for (let k = 0; k < ribs; k++) b.box([cx, floor + 0.006, -half + ((k + 0.5) * half * 2) / ribs], [length - 0.06, 0.012, BED.pitch * 0.45], finish);
  const posts = Math.round(length / BED.posts);
  for (let k = 0; k < posts; k++) for (const side of [1, -1]) b.box([back + ((k + 0.5) * length) / posts, (floor + y) / 2, side * (half - 0.006)], [BED.posts * 0.4, y - floor - 0.08, 0.012], finish);
}

/** Medidas del forro (m): ancho y alto del reborde, y paso de las canales del piso y de las paredes. */
const BED = { lip: 0.07, rise: 0.022, pitch: 0.17, posts: 0.24 };
