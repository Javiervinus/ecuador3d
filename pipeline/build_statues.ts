/**
 * Los bronces del Hemiciclo de La Rotonda, ya hechos y en su lugar: Bolívar y San Martín dándose la mano, cóndores,
 * pebeteros, placas, guirnalda, escudos y coronas.
 *
 *   npx tsx pipeline/build_statues.ts            (o node, que ya entiende TypeScript)
 *
 * El cuerpo es de Microsoft Rocketbox (MIT, los zips de config/people.json, ver build_people.ts); todo lo demás se
 * esculpe acá (figure.ts). La receta, las poses y los tamaños están en config/statues.json. Sale un archivo por monumento.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import sharp from 'sharp';
import { dress, type Dress, type Sculpted } from './figure.ts';
import { posed, type Pose } from './pose.ts';
import { type Mesh, type Sdf, type Vec, Shell, add, box, join, noise, occlusion, polygonize, reduce, thin, unit, visible } from './sculpt.ts';
import { type Ornament, type Spot, brazier, capital, condor, garland, placeVertex, plaque, shell, shield, wreath } from './ornaments.ts';
import { bake, type Unwrapped, unwrap } from './unwrap.ts';

type Kind = 'cloth' | 'head' | 'hand' | 'slab';
type PerKind = Record<Kind, number>;
interface Statues {
  files: { mesh: string; relief: string };
  body: string;
  cells: PerKind;
  triangles: Record<'near' | 'far', PerKind>;
  /** Triángulos del primer recorte y cuánto pesan los pliegues frente a la forma. */
  first: PerKind;
  crease: number;
  /** Dibujo del relieve: puntos por lado, cuánto más le toca a cada pieza y los rayos con los que se mide la sombra. */
  relief: { side: number; scale: PerKind; rays: number; far: number };
  /** Dónde va el grupo en el monumento, y los demás bronces: tamaños, celda, triángulos de cerca y de lejos, cuánto dibujo les toca y sus lugares. */
  statue: Spot;
  ornaments: Record<string, { size?: number[]; stone?: boolean; cell: number; near: number; far: number; scale: number; spots: Spot[] }>;
  /** Bloque de bronce que pisan: medio largo, alto y medio fondo, y lo áspero (m). */
  slab: { half: Vec; center: [number, number]; rough: number };
  figures: (Dress & { at: [number, number]; pose: Pose })[];
}

const config = JSON.parse(readFileSync('config/statues.json', 'utf8')) as Statues;
const draft = Number(process.env.DRAFT ?? 1);
const only = process.env.ONLY;
await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(`${homedir()}/.cache/people-src/mid/${config.body}.mid.glb`);

/** Las piezas de una figura, en el marco del grupo. */
interface Piece { kind: Kind; mesh: Mesh }
const pieces: Piece[] = [];
const place = (s: Sdf, [x0, z0]: [number, number]): Sdf => (x, y, z) => s(x - x0, y, z - z0);
const clock = (label: string, from: number): void => console.log(label.padEnd(24), ((performance.now() - from) / 1000).toFixed(1), 's');

const cache = 'pipeline/.cache';
const kept = process.env.REUSE ?? `${cache}/statues.json`;
if (process.env.REUSE) {
  for (const { kind, position, normal, index } of JSON.parse(readFileSync(kept, 'utf8'))) pieces.push({ kind, mesh: { position: Float32Array.from(position), normal: Float32Array.from(normal), index: Uint32Array.from(index) } });
} else {
  const men = config.figures.filter((f) => !only || f.id === only).map((figure) => {
    const start = performance.now();
    const body = posed(doc, figure.pose);
    const down = (z: number): Pose['arms']['L'] => ({ ...figure.pose.arms.L, to: add(body.at('Pelvis'), [0, 0.02, z]), bend: [-1, 0, 0], point: [0, -1, 0], palm: [0, 0, 1] });
    const calm = posed(doc, { ...figure.pose, arms: { R: down(0.3), L: down(-0.3) } });
    const man = dress(body, calm, figure);
    clock(`${figure.id} pose`, start);
    return { figure, man };
  });
  const around = (c: Vec, r: Vec): [Vec, Vec] => [add(c, r, -1), add(c, r)];
  const add1 = (kind: Piece['kind'], s: Sdf, [min, max]: [Vec, Vec]): void => {
    const start = performance.now();
    const mesh = polygonize(s, min, max, config.cells[kind] * draft, kind === 'cloth' ? 2.6 : 1.6);
    pieces.push({ kind, mesh });
    clock(`${kind} ${mesh.index.length / 3}`, start);
  };
  for (const { figure: { at }, man } of men) {
    add1('cloth', place(man.cloth, at), [[at[0] - 0.62, -0.02, at[1] - 0.6], [at[0] + 0.62, 1.68, at[1] + 0.6]]);
    add1('head', place(man.head, at), around([at[0] + man.at.head[0], man.at.head[1] + 0.07, at[1] + man.at.head[2]], [0.22, 0.19, 0.22]));
  }
  const own = (m: Sculpted, at: [number, number], side: 'R' | 'L'): [Sdf, Vec] => [place(m.hands[side], at), add(m.at[side], [at[0], 0, at[1]])];
  if (men.length === 2) {
    const [[a, pa], [b, pb]] = men.map(({ man, figure }) => own(man, figure.at, 'R'));
    add1('hand', (x, y, z) => Math.min(a(x, y, z), b(x, y, z)), around([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2], [0.16, 0.16, 0.22]));
  }
  for (const { man, figure } of men) if (figure.hat) add1('hand', ...((): [Sdf, [Vec, Vec]] => { const [s, p] = own(man, figure.at, 'L'); return [s, around(p, [0.16, 0.16, 0.16])]; })());
  const { half, center, rough } = config.slab;
  const block = box([center[0], -half[1], center[1]], half, 0.012);
  add1('slab', (x, y, z) => block(x, y, z) + rough * (noise(x * 45, y * 45, z * 45) + 0.6 * noise(x * 90, y * 90, z * 90)), [[center[0] - half[0] - 0.03, -half[1] * 2 + 0.004, center[1] - half[2] - 0.03], [center[0] + half[0] + 0.03, 0.03, center[1] + half[2] + 0.03]]);
  writeFileSync(kept, JSON.stringify(pieces.map(({ kind, mesh }) => ({ kind, position: [...mesh.position], normal: [...mesh.normal], index: [...mesh.index] }))));
}

/** Primero se quita lo que nadie ve (el revés de la capa, el cuerpo debajo del paño) y después se simplifica. */
const whole = new Shell(join(pieces.map((p) => p.mesh)));
let start = performance.now();
const low = pieces.map(({ kind, mesh }) => {
  const rough = reduce(mesh, config.first[kind], config.crease);
  return { kind, mesh: reduce(visible(rough, occlusion(rough, whole, 24, 2)), config.triangles.near[kind], config.crease) };
});
clock(`cerca ${low.reduce((n, p) => n + p.mesh.index.length / 3, 0)}`, start);

/** Los bronces sueltos, cada uno con su malla fina para copiarle el relieve. */
start = performance.now();
const sizes = Object.fromEntries(Object.entries(config.ornaments).map(([name, o]) => [name, o.size ?? []]));
const made: Record<string, Ornament> = {
  condor: condor(), brazier: brazier(), plaque: plaque(sizes.plaque[1], sizes.plaque[0]), wreath: wreath(sizes.wreath[0]), garland: garland(sizes.garland[0], sizes.garland[1]),
  oval: shield(sizes.oval[0], sizes.oval[1], true), arms: shield(sizes.arms[0], sizes.arms[1], false),
  capital: capital(sizes.capital[0], sizes.capital[1], sizes.capital[2]), shell: shell(sizes.shell[0], sizes.shell[1], sizes.shell[2]),
};
const loose = Object.entries(config.ornaments).map(([name, o]) => {
  const { sdf, min, max } = made[name];
  const fine = polygonize(sdf, min, max, o.cell * draft, 2.2);
  const solid = new Shell(fine);
  const rough = reduce(fine, 12000, config.crease);
  const mesh = reduce(visible(rough, occlusion(rough, solid, 24, 2)), o.near, config.crease);
  return { solid, mesh, ...o };
});
clock('ornamentos', start);

/** Un dibujo por capa del arreglo: la ropa de cada uno, y juntas las piezas que piden más detalle con los ornamentos. */
start = performance.now();
const { side, rays, far } = config.relief;
interface Item { mesh: Mesh; stone: boolean; fine: Shell; scale: number; far: number; spots: Spot[] }
const statue = config.statue;
const items = low.map(({ kind, mesh }): Item => ({ mesh, stone: false, fine: whole, scale: config.relief.scale[kind], far: config.triangles.far[kind], spots: [statue] }));
const layers = [
  ...items.filter((_, k) => low[k].kind === 'cloth').map((i) => [i]),
  [...items.filter((_, k) => low[k].kind !== 'cloth'), ...loose.map((o): Item => ({ mesh: o.mesh, stone: !!o.stone, fine: o.solid, scale: o.scale, far: o.far, spots: o.spots }))],
];
const sheets: string[] = [];
const ready: { near: Unwrapped; far: Unwrapped; layer: number; stone: boolean; spots: Spot[] }[] = [];
for (const [layer, list] of layers.entries()) {
  const parts = unwrap(list, side);
  const file = `${cache}/relief-${layer}.png`;
  await sharp(bake(parts.map((mesh, k) => ({ mesh, fine: list[k].fine })), side, rays, far), { raw: { width: side, height: side, channels: 4 } }).png().toFile(file);
  sheets.push(file);
  parts.forEach((near, k) => ready.push({ near, far: thin(near, list[k].far, config.crease), layer, stone: list[k].stone, spots: list[k].spots }));
  clock(`relieve ${layer}`, start);
}

/**
 * Todo junto y en su lugar, en el marco del monumento (m sobre su piso): posición en 16 bits dentro de la caja y, en el
 * cuarto valor, la capa del dibujo (2 bits), si va espejado (1), si es de mármol (1) y su giro (12); normal en 8 bits (por el tamaño
 * de la caja: la matriz de la malla la endereza), lugar en el dibujo en 16.
 */
const placed = (['near', 'far'] as const).map((lod) => ready.flatMap(({ layer, stone, spots, ...mesh }) => spots.map((spot) => {
  const { position, normal, uv, index } = mesh[lod];
  const at: number[] = [];
  const dir: number[] = [];
  const code: number[] = [];
  for (let v = 0; v < position.length; v += 3) {
    const { p, yaw } = placeVertex([position[v], position[v + 1], position[v + 2]], spot);
    const [c, s, nz] = [Math.cos(yaw), Math.sin(yaw), normal[v + 2] * (spot.mirror ? -1 : 1)];
    at.push(...p);
    dir.push(normal[v] * c - nz * s, normal[v + 1], normal[v] * s + nz * c);
    code.push(layer | (spot.mirror ? 4 : 0) | (stone ? 8 : 0) | ((Math.round((yaw / (2 * Math.PI)) * 4096) & 4095) << 4));
  }
  return { at, dir, code, uv, index: spot.mirror ? index.map((_, k) => index[k - (k % 3) + [0, 2, 1][k % 3]]) : index };
})));
const all = placed.flat().flatMap((m) => m.at);
const bounds = [0, 1, 2].map((c) => all.reduce((b, v, k) => (k % 3 === c ? [Math.min(b[0], v), Math.max(b[1], v)] : b), [Infinity, -Infinity]));
const chunks: Buffer[] = [];
let offset = 0;
const push = (data: ArrayBufferView): number => {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const pad = Buffer.alloc((4 - (bytes.length % 4)) % 4);
  chunks.push(bytes, pad);
  offset += bytes.length + pad.length;
  return offset - bytes.length - pad.length;
};
const levels = placed.map((list, k) => {
  const vertices = list.reduce((n, m) => n + m.code.length, 0);
  if (vertices > 65535) throw new Error(`${vertices} vértices no entran en índices de 16 bits`);
  const position = Uint16Array.from({ length: vertices * 4 });
  const normal = new Int8Array(vertices * 4);
  const uv = new Uint16Array(vertices * 2);
  const index: number[] = [];
  let first = 0;
  for (const m of list) {
    m.code.forEach((code, v) => {
      for (let c = 0; c < 3; c++) {
        position[(first + v) * 4 + c] = Math.round(((m.at[v * 3 + c] - bounds[c][0]) / (bounds[c][1] - bounds[c][0])) * 65535);
      }
      const n = unit([0, 1, 2].map((c) => m.dir[v * 3 + c] * (bounds[c][1] - bounds[c][0])) as Vec);
      for (let c = 0; c < 3; c++) normal[(first + v) * 4 + c] = Math.round(n[c] * 127);
      position[(first + v) * 4 + 3] = code;
      for (let c = 0; c < 2; c++) uv[(first + v) * 2 + c] = Math.round(m.uv[v * 2 + c] * 65535);
    });
    for (const v of m.index) index.push(first + v);
    first += m.code.length;
  }
  console.log(k ? 'lejos' : 'cerca', index.length / 3, 'triángulos,', vertices, 'vértices');
  return { vertices, indices: index.length, position: push(position), normal: push(normal), uv: push(uv), index: push(Uint16Array.from(index)) };
});
const head = Buffer.from(JSON.stringify({ min: bounds.map((b) => b[0]), max: bounds.map((b) => b[1]), levels }));
const size = Buffer.alloc(4);
size.writeUInt32LE(Math.ceil(head.length / 4) * 4);
mkdirSync('public/monuments', { recursive: true });
writeFileSync(`public/${config.files.mesh}`, Buffer.concat([size, head, Buffer.alloc(size.readUInt32LE() - head.length, ' '), ...chunks]));
execFileSync(process.env.KTX ?? 'ktx', [
  'create', '--format', 'R8G8B8A8_UNORM', '--assign-tf', 'linear', '--assign-primaries', 'none', '--layers', String(sheets.length), '--generate-mipmap',
  '--encode', 'uastc', '--uastc-quality', '3', '--uastc-rdo', '--uastc-rdo-l', '0.5', '--zstd', '18', ...sheets, `public/${config.files.relief}`,
]);
copyFileSync('public/people/LICENSE-ROCKETBOX.md', 'public/monuments/LICENSE-ROCKETBOX.md');
for (const file of Object.values(config.files)) console.log(file, (statSync(`public/${file}`).size / 1e6).toFixed(2), 'MB');
