/**
 * Los bronces chicos de Puerto Santa Ana: el músico del pie en la banca, el hombre de pie con su barco y un busto neutro.
 *
 *   node pipeline/sculpture/build_psa_bronzes.ts            (OBJ=<carpeta> además los guarda sueltos para mirarlos)
 *
 * Cada uno es un cuerpo de traje de Microsoft Rocketbox (MIT, los zips de config/people.json) puesto en pose, con más
 * pliegues y simplificado, con la sombra que se hace a sí mismo por vértice. Las poses están en
 * config/sites/puerto-santa-ana/bronces.json y dónde va cada uno, en `bronzes` de config/sites/psa-*.json.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posed, type Body, type Pose } from './pose.ts';
import { type Mesh, type Sdf, type Vec, Shell, add, box, cross, ellipsoid, frame, join, noise, occlusion, polygonize, reduce, refine, rope, smin, unit, within } from './sculpt.ts';

interface Figure {
  id: string;
  body: string;
  triangles: number;
  pose: Pose;
  guitar?: { at: Vec; neck: Vec; up: Vec; triangles: number };
  ship?: { triangles: number };
  bust?: { center: Vec; radius: Vec; scale: number };
}
interface Recipe {
  file: string;
  /** Pliegues de la ropa: tamaño por eje (1/m), hondura de los grandes y los chicos (m) y desde qué alto no hay (el cuello). */
  folds: { size: Vec; depth: number; fine: number; neck: number };
  shade: { rays: number; far: number };
  figures: Figure[];
}

const recipe = JSON.parse(readFileSync('config/sites/puerto-santa-ana/bronces.json', 'utf8')) as Recipe;
await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

/** Guitarra en su marco: x hacia el clavijero, y a lo ancho, z hacia adelante. */
const guitar: Sdf = (() => {
  const lower: Vec = [-0.13, 0, 0];
  const neck = box([0.42, 0, 0.018], [0.26, 0.027, 0.014], 0.008);
  const head = box([0.74, 0, 0.008], [0.08, 0.038, 0.011], 0.006);
  const bridge = box([-0.17, 0, 0.056], [0.014, 0.07, 0.006], 0.003);
  const strings = box([0.25, 0, 0.058], [0.42, 0.018, 0.002], 0.001);
  const rest = [neck, head, bridge, strings];
  return (x, y, z) => {
    const plan = smin(Math.hypot(x - lower[0], y) - 0.185, Math.hypot(x - 0.12, y) - 0.137, 0.07);
    const deep = Math.abs(z) - 0.047;
    const body = Math.min(Math.max(plan, deep), 0) + Math.hypot(Math.max(plan, 0), Math.max(deep, 0));
    const hole = Math.max(Math.hypot(x - 0.03, y) - 0.044, 0.03 - z);
    return Math.min(Math.max(body, -hole), ...rest.map((s) => s(x, y, z)));
  };
})();

/** La maqueta de proa curva que sostiene el otro: un casco delgado que se abre arriba. */
const ship = (at: Vec): Sdf => {
  const hull = rope([add(at, [0.03, -0.17, 0.05]), add(at, [0.02, -0.06, 0.01]), at, add(at, [0, 0.1, 0]), add(at, [0.02, 0.2, 0.03])], 0.016, 0.022);
  const lip = ellipsoid(add(at, [0.03, 0.205, 0.045]), [0.02, 0.008, 0.045]);
  return (x, y, z) => smin(hull(x, y, z), lip(x, y, z), 0.02);
};

/** Normales de la forma ya movida: el promedio de sus triángulos. */
function normals({ position: P, index: I }: Mesh): Float32Array {
  const N = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const n = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[v + k] += n[k];
  }
  for (let v = 0; v < N.length; v += 3) N.set(unit([N[v], N[v + 1], N[v + 2]]), v);
  return N;
}

/** El cuerpo con la ropa plegada: cada punto se corre a lo largo de su normal. */
function clothed(body: Body): Mesh {
  const { folds } = recipe;
  const [a, b, c] = folds.size;
  const suit = body.skin;
  const hands = (['R', 'L'] as const).map((side) => body.at(`${side} Hand`));
  const position = suit.position.slice();
  for (let v = 0; v < position.length; v += 3) {
    const [x, y, z] = suit.position.subarray(v, v + 3);
    const near = Math.min(...hands.map((h) => Math.hypot(x - h[0], y - h[1], z - h[2])));
    const fade = Math.min(1, Math.max(0, (folds.neck - y) / 0.12)) * Math.min(1, Math.max(0, (near - 0.13) / 0.06)) * Math.min(1, Math.max(0, (y - 0.12) / 0.06));
    const d = fade * (folds.depth * noise(x * a + 7, y * b, z * c) + folds.fine * noise(x * a * 2.6, y * b * 3, z * c * 2.6));
    for (let k = 0; k < 3; k++) position[v + k] += suit.normal[v + k] * d;
  }
  const mesh = { ...suit, position };
  return join([{ ...mesh, normal: normals(mesh) }, refine(body.head, 1)]);
}

/** Un busto: todo lo que se sale del elipsoide queda sobre él, así cierra por abajo y a los costados. */
function bust(mesh: Mesh, center: Vec, radius: Vec): Mesh {
  const position = mesh.position.slice();
  for (let v = 0; v < position.length; v += 3) {
    const d = [0, 1, 2].map((k) => (position[v + k] - center[k]) / radius[k]);
    const r = Math.hypot(...d);
    if (r > 1 && position[v + 1] < center[1] + radius[1] * 0.5) for (let k = 0; k < 3; k++) position[v + k] = center[k] + (d[k] / r) * radius[k];
  }
  return { ...mesh, position, normal: normals({ ...mesh, position }) };
}

const made = [];
for (const f of recipe.figures) {
  const start = performance.now();
  const doc = await io.read(`${homedir()}/.cache/people-src/mid/${f.body}.mid.glb`);
  const body = posed(doc, f.pose);
  const parts: Mesh[] = [];
  const man = clothed(body);
  if (f.bust) {
    const { center, radius, scale } = f.bust;
    const cut = reduce(bust(man, center, radius), f.triangles);
    const low = center[1] - radius[1];
    parts.push({ ...cut, position: cut.position.map((v, k) => (k % 3 === 1 ? v - low : v) * scale) });
  } else {
    parts.push(reduce(man, f.triangles));
  }
  if (f.guitar) {
    const { at, neck, up, triangles } = f.guitar;
    parts.push(reduce(polygonize(within(frame(at, neck, up), guitar), add(at, [-0.5, -0.45, -0.95]), add(at, [0.5, 0.45, 0.45]), 0.007), triangles));
  }
  if (f.ship) {
    const hand = add(body.at('L Hand'), unit(f.pose.arms.L.point), 0.085);
    parts.push(reduce(polygonize(ship(hand), add(hand, [-0.12, -0.25, -0.12]), add(hand, [0.12, 0.28, 0.16]), 0.006), f.ship.triangles));
  }
  const mesh = join(parts);
  const shade = occlusion(mesh, new Shell(mesh), recipe.shade.rays, recipe.shade.far);
  made.push({ id: f.id, mesh, shade });
  console.log(f.id.padEnd(12), mesh.index.length / 3, 'triángulos,', mesh.position.length / 3, 'vértices,', ((performance.now() - start) / 1000).toFixed(1), 's');
  if (process.env.OBJ) {
    const p = mesh.position;
    const lines = Array.from({ length: p.length / 3 }, (_, v) => `v ${p[v * 3]} ${p[v * 3 + 1]} ${p[v * 3 + 2]}`);
    for (let i = 0; i < mesh.index.length; i += 3) lines.push(`f ${mesh.index[i] + 1} ${mesh.index[i + 1] + 1} ${mesh.index[i + 2] + 1}`);
    writeFileSync(`${process.env.OBJ}/${f.id}.obj`, lines.join('\n'));
  }
}

/** Un archivo: largo del encabezado, encabezado JSON y, por figura, posición (16 bits en su caja) con su sombra, normal e índices. */
const chunks: Buffer[] = [];
let offset = 0;
const push = (data: ArrayBufferView): number => {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const pad = Buffer.alloc((4 - (bytes.length % 4)) % 4);
  chunks.push(bytes, pad);
  offset += bytes.length + pad.length;
  return offset - bytes.length - pad.length;
};
const figures = made.map(({ id, mesh: { position, normal, index }, shade }) => {
  const n = position.length / 3;
  const min = [0, 1, 2].map((c) => position.reduce((b, v, k) => (k % 3 === c ? Math.min(b, v) : b), Infinity));
  const max = [0, 1, 2].map((c) => position.reduce((b, v, k) => (k % 3 === c ? Math.max(b, v) : b), -Infinity));
  const p = new Uint16Array(n * 4);
  const q = new Int8Array(n * 4);
  for (let v = 0; v < n; v++) {
    for (let c = 0; c < 3; c++) {
      p[v * 4 + c] = Math.round(((position[v * 3 + c] - min[c]) / (max[c] - min[c])) * 65535);
      q[v * 4 + c] = Math.round(normal[v * 3 + c] * 127);
    }
    p[v * 4 + 3] = Math.round(shade[v] * 65535);
  }
  return { id, min, max, vertices: n, position: push(p), normal: push(q), index: push(Uint16Array.from(index)), count: index.length };
});
const head = Buffer.from(JSON.stringify({ figures }));
const size = Buffer.alloc(4);
size.writeUInt32LE(Math.ceil(head.length / 4) * 4);
mkdirSync('public/monuments', { recursive: true });
const out = Buffer.concat([size, head, Buffer.alloc(size.readUInt32LE() - head.length, ' '), ...chunks]);
writeFileSync(`public/${recipe.file}`, out);
console.log(recipe.file, (out.length / 1e3).toFixed(0), 'kB');
