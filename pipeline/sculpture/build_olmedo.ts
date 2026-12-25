/**
 * Los bronces del monumento a Olmedo (Malecón 2000): el poeta sentado, las dos figuras de los costados y el relieve.
 *
 *   node pipeline/sculpture/build_olmedo.ts
 *
 * Se esculpen acá mirando la foto de Commons citada en config/sites/malecon-olmedo.json (Freddy eduardo, CC BY-SA
 * 4.0, 2-feb-2024) y salen en config/sites/figures/*.json; las pone world/pavilion.ts. Van en metros de una persona:
 * el tamaño del monumento es la escala de su config.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { type Mesh, type Sdf, type Vec, box, ellipsoid, noise, polygonize, reduce, smax, smin, tube } from './sculpt.ts';

await MeshoptSimplifier.ready;

/** Lo más cercano de varias piezas, fundidas `k` metros. */
const blend = (k: number, ...list: Sdf[]): Sdf => (x, y, z) => {
  let d = list[0](x, y, z);
  for (let i = 1; i < list.length; i++) d = k ? smin(d, list[i](x, y, z), k) : Math.min(d, list[i](x, y, z));
  return d;
};
/** Caja girada alrededor de x (rad) y de y. */
const tilted = (c: Vec, h: Vec, rx: number, ry = 0, r = 0.008): Sdf => {
  const s = box([0, 0, 0], h, r);
  const [cx, sx, cy, sy] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry)];
  return (x, y, z) => {
    const [a, b, d] = [x - c[0], y - c[1], z - c[2]];
    const [u, w] = [a * cy - d * sy, a * sy + d * cy];
    return s(u, b * cx + w * sx, -b * sx + w * cx);
  };
};
const rough = (s: Sdf, depth: number, size: number): Sdf => (x, y, z) => s(x, y, z) + (noise(x / size, y / size, z / size) - 0.5) * depth;

/** Cabeza con pelo revuelto, mirando a +z, con el mentón algo bajo. */
function head(c: Vec, hair: number): Sdf {
  const at = (dx: number, dy: number, dz: number): Vec => [c[0] + dx, c[1] + dy, c[2] + dz];
  const face = blend(0.025, ellipsoid(at(0, 0.02, -0.005), [0.078, 0.112, 0.092]), ellipsoid(at(0, -0.055, 0.04), [0.048, 0.05, 0.05]), tube(at(0, 0.03, 0.09), at(0, -0.012, 0.108), 0.008, 0.015), tube(at(-0.045, 0.042, 0.075), at(0.045, 0.042, 0.075), 0.012));
  const eyes = blend(0, ellipsoid(at(-0.032, 0.022, 0.092), [0.017, 0.011, 0.014]), ellipsoid(at(0.032, 0.022, 0.092), [0.017, 0.011, 0.014]));
  const mouth = ellipsoid(at(0, -0.048, 0.092), [0.025, 0.004, 0.012]);
  const carved: Sdf = (x, y, z) => smax(smax(face(x, y, z), -eyes(x, y, z), 0.008), -mouth(x, y, z), 0.005);
  const cap = rough(blend(0.03, ellipsoid(at(0, 0.055, -0.03), [0.092 + hair, 0.1 + hair, 0.1 + hair]), ellipsoid(at(-0.078, 0.02, 0.012), [0.022, 0.05, 0.03]), ellipsoid(at(0.078, 0.02, 0.012), [0.022, 0.05, 0.03])), 0.055, 0.035);
  const front = box(at(0, -0.02, 0.12), [0.066, 0.085, 0.1], 0.02);
  return blend(0.006, carved, (x, y, z) => smax(cap(x, y, z), -front(x, y, z), 0.02));
}

/** Olmedo: sentado, lee; el brazo derecho en el apoyo de la silla con unas hojas, el libro abierto en la izquierda. */
function olmedo(): Sdf {
  const body = blend(0.05,
    ellipsoid([0, 0.6, -0.06], [0.2, 0.15, 0.19]), tube([0, 0.62, -0.08], [0, 1.0, -0.12], 0.17, 0.185), tube([-0.17, 1.08, -0.12], [0.17, 1.08, -0.12], 0.085));
  const legs = blend(0.03,
    tube([-0.11, 0.57, 0], [-0.14, 0.56, 0.42], 0.1, 0.078), tube([-0.14, 0.55, 0.43], [-0.15, 0.12, 0.4], 0.075, 0.052),
    tube([0.11, 0.57, 0], [0.14, 0.56, 0.44], 0.1, 0.078), tube([0.14, 0.55, 0.45], [0.16, 0.12, 0.5], 0.075, 0.052));
  const shoes = blend(0.02, ellipsoid([-0.155, 0.085, 0.46], [0.05, 0.045, 0.14]), ellipsoid([0.17, 0.085, 0.56], [0.05, 0.045, 0.14]));
  const arms = blend(0.03,
    tube([-0.22, 1.07, -0.12], [-0.335, 0.8, -0.02], 0.082, 0.066), tube([-0.335, 0.79, -0.02], [-0.35, 0.72, 0.27], 0.066, 0.048),
    tube([0.22, 1.07, -0.12], [0.33, 0.82, 0.02], 0.082, 0.066), tube([0.33, 0.81, 0.02], [0.1, 0.9, 0.22], 0.066, 0.046));
  const hands = blend(0.02, ellipsoid([-0.35, 0.7, 0.33], [0.036, 0.024, 0.055]), ellipsoid([0.07, 0.91, 0.25], [0.045, 0.04, 0.03]));
  const coat = blend(0.04, tube([-0.17, 0.62, 0.02], [-0.24, 0.2, 0.06], 0.075, 0.05), tube([0.17, 0.62, 0.02], [0.24, 0.2, 0.06], 0.075, 0.05), tube([-0.09, 1.08, 0.02], [-0.07, 0.66, 0.1], 0.035, 0.045), tube([0.09, 1.08, 0.02], [0.07, 0.66, 0.1], 0.035, 0.045));
  const collar = blend(0.02, tube([-0.09, 1.17, -0.09], [-0.1, 1.05, 0.05], 0.03), tube([0.09, 1.17, -0.09], [0.1, 1.05, 0.05], 0.03), ellipsoid([0, 1.13, 0.025], [0.05, 0.045, 0.03]), tube([0, 1.08, -0.1], [0, 1.24, -0.075], 0.062, 0.055));
  const man = rough(blend(0.022, body, legs, arms, coat, collar), 0.02, 0.07);
  const book = blend(0, tilted([-0.035, 0.94, 0.27], [0.075, 0.105, 0.008], 0.5, 0.35), tilted([0.105, 0.94, 0.27], [0.075, 0.105, 0.008], 0.5, -0.35), tilted([-0.38, 0.66, 0.42], [0.07, 0.012, 0.1], 0.25, 0.2));
  const chair = blend(0.01,
    box([0, 0.43, -0.03], [0.3, 0.05, 0.3], 0.02), box([0, 0.27, -0.03], [0.27, 0.1, 0.26], 0.01), box([0, 0.86, -0.35], [0.27, 0.36, 0.035], 0.03), tube([-0.25, 1.2, -0.35], [0.25, 1.2, -0.35], 0.045),
    tube([-0.33, 0.68, -0.33], [-0.34, 0.68, 0.2], 0.032), tube([0.33, 0.68, -0.33], [0.34, 0.68, 0.2], 0.032), tube([-0.34, 0.66, 0.2], [-0.31, 0.42, 0.24], 0.026), tube([0.34, 0.66, 0.2], [0.31, 0.42, 0.24], 0.026),
    tube([-0.27, 0.4, 0.23], [-0.27, 0.05, 0.25], 0.036, 0.026), tube([0.27, 0.4, 0.23], [0.27, 0.05, 0.25], 0.036, 0.026), tube([-0.27, 0.4, -0.32], [-0.29, 0.05, -0.37], 0.036, 0.028), tube([0.27, 0.4, -0.32], [0.29, 0.05, -0.37], 0.036, 0.028));
  const slab = box([0, 0.02, 0.08], [0.42, 0.03, 0.52], 0.01);
  return blend(0.006, man, shoes, hands, head([0, 1.36, -0.04], 0.004), book, chair, slab);
}

/** Una alegoría envuelta en su manto, de pie en una roca: el manto cae en pliegues desde el hombro. */
function draped(side: 1 | -1, raised: boolean): Sdf {
  const robe: Sdf = (x, y, z) => {
    const t = Math.max(0, Math.min(1, (y - 0.12) / 1.0));
    const cx = 0.05 * side * Math.sin(t * 2.6);
    const r = 0.27 - 0.15 * t + 0.05 * t * t;
    const a = Math.atan2(z, x - cx);
    const fold = 0.02 * (1 - t * 0.6) * Math.sin(a * 9 + y * 3.2 * side + 1.4 * Math.sin(a * 2 + y * 2));
    const flat = Math.hypot((x - cx) / 1.05, z / 0.86) - r - fold;
    return Math.max(flat * 0.7, y - 1.14, 0.1 - y);
  };
  const s = side;
  const top = blend(0.05, ellipsoid([0.03 * s, 1.14, 0], [0.15, 0.16, 0.115]), tube([-0.14, 1.34, -0.01], [0.16, 1.34, -0.01], 0.062), tube([0.02 * s, 1.36, 0], [0.02 * s, 1.5, 0.015], 0.05, 0.045));
  const arms = raised
    ? blend(0.025, tube([0.17 * s, 1.36, 0], [0.33 * s, 1.55, 0.05], 0.052, 0.043), tube([0.33 * s, 1.56, 0.05], [0.1 * s, 1.74, 0.02], 0.042, 0.032), tube([-0.17 * s, 1.35, 0], [-0.24 * s, 1.08, 0.09], 0.052, 0.043), tube([-0.24 * s, 1.08, 0.09], [-0.04 * s, 1.0, 0.18], 0.042, 0.032))
    : blend(0.025, tube([0.17 * s, 1.36, 0], [0.26 * s, 1.1, 0.12], 0.056, 0.046), tube([0.26 * s, 1.1, 0.12], [0.05 * s, 1.24, 0.24], 0.044, 0.034), tube([-0.17 * s, 1.35, 0], [-0.27 * s, 1.08, -0.02], 0.056, 0.046), tube([-0.27 * s, 1.08, -0.02], [-0.22 * s, 0.82, 0.12], 0.044, 0.034));
  const veil: Sdf = (x, y, z) => {
    const v = tube([0.04 * s, 1.7, -0.06], [0.15 * s, 0.7, -0.17], 0.12, 0.17)(x, y, z);
    return (v + 0.016 * Math.sin(x * 46 + y * 7)) * 0.75;
  };
  const rock = rough(blend(0.06, ellipsoid([0, 0.06, 0], [0.4, 0.17, 0.3]), ellipsoid([0.14 * s, 0.2, 0.1], [0.2, 0.16, 0.18])), 0.07, 0.11);
  const cloak = tube([-0.16 * s, 1.36, 0.06], [0.16 * s, 0.86, 0.17], 0.045, 0.07);
  return blend(0.02, robe, top, arms, rough(cloak, 0.03, 0.05), raised ? veil : rough(tube([0.1 * s, 1.3, -0.1], [0.06 * s, 0.5, -0.2], 0.09, 0.13), 0.04, 0.06), rock, head([0.02 * s, 1.6, 0.02], raised ? 0 : 0.008));
}

/** El relieve del frente: una fila de figuras de medio bulto, unas sentadas y otras de pie, en un marco. */
function relief(): Sdf {
  const parts: Sdf[] = [];
  const rows: [number, number, number][] = [[-0.86, 0, 0.5], [-0.7, 0.05, 0.56], [-0.55, 0, 0.42], [-0.4, 0.02, 0.55], [-0.26, 0, 0.5], [-0.09, 0.08, 0.6], [0.06, 0, 0.44], [0.2, 0.03, 0.56], [0.36, 0, 0.5], [0.5, 0.05, 0.57], [0.66, 0, 0.42], [0.82, 0.02, 0.54]];
  rows.forEach(([x, foot, tall], k) => {
    const lean = 0.05 * Math.sin(k * 2.3);
    const [y0, y1] = [0.13 + foot, 0.13 + foot + tall];
    parts.push(blend(0.02, tube([x - 0.03, y0, 0.01], [x + lean * 0.4, y0 + tall * 0.5, 0.03], 0.03, 0.045), tube([x + 0.035, y0, 0.02], [x + lean * 0.4, y0 + tall * 0.5, 0.03], 0.03, 0.04), tube([x + lean * 0.4, y0 + tall * 0.5, 0.03], [x + lean, y1 - 0.1, 0.03], 0.05, 0.055), ellipsoid([x + lean, y1 - 0.02, 0.04], [0.032, 0.042, 0.035]),
      tube([x + lean, y1 - 0.11, 0.045], [x + lean + 0.11 * Math.cos(k * 1.7), y1 - 0.17 + 0.12 * Math.sin(k * 2.9), 0.06], 0.022, 0.015)));
  });
  const ground = rough(box([0, 0.08, 0.02], [0.95, 0.06, 0.03], 0.02), 0.03, 0.08);
  const back = rough(box([0, 0.45, -0.03], [0.95, 0.44, 0.035], 0.005), 0.018, 0.09);
  const bars = [box([0, 0.015, 0.01], [0.98, 0.025, 0.05], 0.008), box([0, 0.885, 0.01], [0.98, 0.025, 0.05], 0.008), box([-0.965, 0.45, 0.01], [0.025, 0.45, 0.05], 0.008), box([0.965, 0.45, 0.01], [0.025, 0.45, 0.05], 0.008)];
  return blend(0.008, back, ground, ...parts, ...bars);
}

function save(name: string, mesh: Mesh): void {
  const { position: P, normal: N, index: I } = mesh;
  const min = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.min(m, v) : m), Infinity));
  const size = [0, 1, 2].map((c) => P.reduce((m, v, k) => (k % 3 === c ? Math.max(m, v) : m), -Infinity) - min[c]);
  const text = (a: Uint16Array | Int8Array): string => Buffer.from(a.buffer).toString('base64');
  const file = `config/sites/figures/${name}.json`;
  mkdirSync('config/sites/figures', { recursive: true });
  writeFileSync(file, `${JSON.stringify({
    min: min.map((v) => +v.toFixed(5)), size: size.map((v) => +v.toFixed(5)),
    position: text(Uint16Array.from(P, (v, k) => Math.round(((v - min[k % 3]) / size[k % 3]) * 65535))),
    normal: text(Int8Array.from(N, (v) => Math.round(v * 127))),
    index: text(Uint16Array.from(I)),
  })}\n`);
  console.log(file, P.length / 3, 'vértices', I.length / 3, 'triángulos');
}

const make = (name: string, sdf: Sdf, min: Vec, max: Vec, cell: number, triangles: number): void => save(name, reduce(polygonize(sdf, min, max, cell), triangles, 0.12));
make('olmedo', olmedo(), [-0.6, -0.05, -0.6], [0.6, 1.65, 0.85], 0.011, 7600);
make('olmedo-alegoria-a', draped(1, true), [-0.6, -0.15, -0.5], [0.6, 1.95, 0.5], 0.014, 3600);
make('olmedo-alegoria-b', draped(-1, false), [-0.6, -0.15, -0.5], [0.6, 1.95, 0.5], 0.014, 3600);
make('olmedo-relieve', relief(), [-1.05, -0.05, -0.1], [1.05, 0.95, 0.15], 0.012, 3400);
