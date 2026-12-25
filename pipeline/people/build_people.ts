/**
 * Arma a los peatones realistas (config/people.json) desde Microsoft Rocketbox, ya convertido a glTF por
 * rocketbox-threejs (los dos MIT):
 *
 *   npm run people            (necesita `ktx` de KTX-Software: KTX=/ruta/a/ktx o en el PATH, y `unzip`)
 *
 * Todas las personas quedan juntas, para dibujar a cualquiera con la misma malla (ver src/world/people.ts):
 * - people-mesh.bin: los vértices de todas (32 bytes cada uno) y, por persona y nivel de detalle, sus triángulos.
 * - people-bones.bin: los huesos en cada cuadro de cada clip, por esqueleto (hueso · inversa del reposo).
 * - people-color.ktx2: tres capas por persona (cuerpo, cabeza y pelo suelto). En el alfa del cuerpo: 0 piel,
 *   0,5 lo que no se toca y 1 la tela que se puede teñir.
 * - people.json: dónde está cada cosa, de quién es y su licencia.
 *
 * Con `--player` arma, en cambio, a quienes se pueden elegir para jugar (`player` en la config): un .glb cada uno.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { type Document, type Node, NodeIO, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import * as THREE from 'three';
import { animate, borrow } from './people_player.ts';

interface ClipSpec { name: string; fps: number; from?: number; seconds?: number; blend?: number; kids?: boolean }
interface CharacterSpec { id: string; skin: string; hair?: string; top: boolean; bottom: boolean; legSkinBelow?: number }
type Part = 'body' | 'head' | 'hair';
/** Caja de color de lo que llevan: centro, tamaño y giro sobre z (m y grados, en el marco de lo que la lleva). */
interface Box { at: number[]; size: number[]; color: string; round?: boolean }

const ROOT = new URL('../../', import.meta.url).pathname;
const CACHE = `${ROOT}pipeline/.cache/people/`;
const run = promisify(execFile);
const config = JSON.parse(await readFile(`${ROOT}config/people.json`, 'utf8')) as {
  source: { name: string; copyright: string; license: string; converter: string; archives: Record<string, { url: string; sha256: string }> };
  files: Record<'manifest' | 'mesh' | 'bones' | 'color', string>;
  textureSize: number;
  levels: { name: string; triangles: Record<Part, number>; error: number }[];
  clips: ClipSpec[];
  characters: CharacterSpec[];
  player: { textureSize: number; textureQuality: number; fps: number; own: Record<string, string>; borrowed: { model: string; clips: string[] }; models: { id: string; file: string; top?: string; bottom?: string }[] };
  props: { phone: { size: number[]; color: string; screen: string }; cart: { boxes: Box[]; umbrella: { at: number[]; radius: number; height: number; colors: string[] } }; backpack: { size: number[]; pocket: number[]; drop: number; strap: { at: number; width: number } }; bag: { size: number[]; taper: number; handle: number } };
};
const PLAYER = process.argv.includes('--player');
const SIZE = PLAYER ? config.player.textureSize : config.textureSize;
const PARTS: Part[] = ['body', 'head', 'hair'];
/** Caja en la que se cuantizan las posiciones (m). */
const BOX = { min: [-1.1, -0.1, -1.6], size: 3.2 };

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
await mkdir(CACHE, { recursive: true });
await mkdir(`${ROOT}public/people`, { recursive: true });

/** Cada archivo comprimido, comprobado y abierto en su propia carpeta. */
for (const [name, { url, sha256 }] of Object.entries(config.source.archives)) {
  const zip = `${CACHE}${name}.zip`;
  if (!(await stat(zip).catch(() => null))) {
    const response = await fetch(url, { headers: { 'user-agent': 'model-fetch/1.0' } });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    await writeFile(zip, Buffer.from(await response.arrayBuffer()));
  }
  const sum = createHash('sha256').update(await readFile(zip)).digest('hex');
  if (sum !== sha256) throw new Error(`${zip} no es el archivo esperado (${sum})`);
  if (!(await stat(`${CACHE}${name}`).catch(() => null))) await run('unzip', ['-q', '-o', zip, '-d', `${CACHE}${name}`]);
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

const FACE = /^Bip01 (Head|[LRM](?![a-z]* )[A-Z]\w+)$/;
/** La cara no se mueve: sus huesos van con la cabeza. */
const boneOf = (name: string): string => (FACE.test(name) ? 'Bip01 Head' : name);

interface Skeleton {
  name: string;
  joints: string[];
  /** Matriz de cada hueso en reposo, en el espacio del modelo. */
  rest: Map<string, THREE.Matrix4>;
  nodes: Node[];
  hip: number;
}

const local = (node: Node): THREE.Matrix4 => new THREE.Matrix4().compose(
  new THREE.Vector3(...node.getTranslation()), new THREE.Quaternion(...node.getRotation()), new THREE.Vector3(...node.getScale()),
);

function descendants(roots: Node[]): Node[] {
  return roots.flatMap((n) => [n, ...descendants(n.listChildren())]);
}

/** Matriz de cada nodo en el espacio del modelo, con las rotaciones y posiciones de `pose`. */
function worlds(roots: Node[], pose?: Map<string, { q?: THREE.Quaternion; p?: THREE.Vector3 }>): Map<string, THREE.Matrix4> {
  const out = new Map<string, THREE.Matrix4>();
  const walk = (node: Node, parent: THREE.Matrix4): void => {
    const at = pose?.get(node.getName());
    const m = at
      ? new THREE.Matrix4().compose(at.p ?? new THREE.Vector3(...node.getTranslation()), at.q ?? new THREE.Quaternion(...node.getRotation()), new THREE.Vector3(...node.getScale()))
      : local(node);
    m.premultiply(parent);
    out.set(node.getName(), m);
    for (const child of node.listChildren()) walk(child, m);
  };
  for (const root of roots) walk(root, new THREE.Matrix4());
  return out;
}

/** Cada esqueleto distinto una vez: los adultos de cada sexo comparten el suyo. */
const skeletons: Skeleton[] = [];
function skeletonOf(doc: Document, id: string): number {
  const skin = doc.getRoot().listSkins()[0];
  const roots = doc.getRoot().getDefaultScene()!.listChildren();
  const rest = worlds(roots);
  const joints = [...new Set(skin.listJoints().map((j) => boneOf(j.getName())))];
  const known = skeletons.findIndex((s) => s.joints.length === joints.length && joints.every((name) => {
    const [a, b] = [s.rest.get(name)?.elements, rest.get(name)!.elements];
    return a && a.every((v, k) => Math.abs(v - b[k]) < 2e-3);
  }));
  if (known >= 0) return known;
  const toe = new THREE.Vector3().setFromMatrixPosition(rest.get('Bip01 L Toe0')!);
  const pelvis = new THREE.Vector3().setFromMatrixPosition(rest.get('Bip01 Pelvis')!);
  skeletons.push({ name: id, joints, rest, nodes: descendants(roots), hip: pelvis.y - toe.y });
  return skeletons.length - 1;
}

const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const srgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
const LINEAR = Float32Array.from({ length: 256 }, (_, k) => lin(k / 255));
const luminance = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** De 0 en `a` a 1 en `b` (que puede ser menor), suave. */
const step = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hex = (color: string): number[] => new THREE.Color(color).toArray();

/** Imagen de un material, al tamaño del arreglo, en luz lineal. */
async function image(primitive: Primitive, alpha: boolean): Promise<Float32Array> {
  const texture = primitive.getMaterial()!.getBaseColorTexture()!;
  const raw = await sharp(Buffer.from(texture.getImage()!)).resize(SIZE, SIZE, { kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer();
  const out = new Float32Array(SIZE * SIZE * 4);
  for (let k = 0; k < SIZE * SIZE; k++) {
    for (let c = 0; c < 3; c++) out[k * 4 + c] = LINEAR[raw[k * 4 + c]];
    out[k * 4 + 3] = alpha ? raw[k * 4 + 3] / 255 : 1;
  }
  return out;
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
const medianColor = (map: Float32Array, texels: number[]): number[] => [0, 1, 2].map((c) => median(texels.map((k) => map[k * 4 + c])));

/** Tono (grados) de un color lineal, visto en sRGB. */
function hue(r: number, g: number, b: number): number {
  const [R, G, B] = [srgb(r), srgb(g), srgb(b)];
  const [hi, lo] = [Math.max(R, G, B), Math.min(R, G, B)];
  if (hi - lo < 1e-3) return 0;
  if (hi === R) return ((((G - B) / (hi - lo)) % 6) + 6) % 6 * 60;
  return hi === G ? ((B - R) / (hi - lo) + 2) * 60 : ((R - G) / (hi - lo) + 4) * 60;
}

/** Promedio en una ventana de `radius` texeles, por canal. */
function blurred(map: Float32Array, channels: number, radius: number): Float32Array {
  let from = map;
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const to = new Float32Array(map.length);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        for (let c = 0; c < channels; c++) {
          let sum = 0;
          for (let r = -radius; r <= radius; r++) {
            const u = Math.min(SIZE - 1, Math.max(0, x + r * dx));
            const v = Math.min(SIZE - 1, Math.max(0, y + r * dy));
            sum += from[(v * SIZE + u) * channels + c];
          }
          to[(y * SIZE + x) * channels + c] = sum / (2 * radius + 1);
        }
      }
    }
    from = to;
  }
  return from;
}

interface Piece {
  part: Part;
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  joints: Uint8Array;
  weights: Uint8Array;
  index: Uint32Array;
  /** Del cuerpo: de qué prenda es el vértice (cada una es una isla del dibujo): 1 arriba, 2 abajo, 3 zapatos. */
  garment: Uint8Array;
}

function readPiece(primitive: Primitive, part: Part, doc: Document, skeleton: Skeleton): Piece {
  // Cada malla tiene su piel: trae dentro la escala con que se comprimieron sus posiciones.
  const skin = doc.getRoot().listNodes().find((n) => n.getMesh()?.listPrimitives().includes(primitive))!.getSkin()!;
  const names = skin.listJoints().map((j) => j.getName());
  const inverse = skin.getInverseBindMatrices()!;
  const world = worlds(doc.getRoot().getDefaultScene()!.listChildren());
  const bind = names.map((name, k) => new THREE.Matrix4().fromArray(inverse.getElement(k, [])).premultiply(world.get(name)!));
  const slot = names.map((name) => skeleton.joints.indexOf(boneOf(name)));
  const [P, N, T, J, W] = ['POSITION', 'NORMAL', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0'].map((s) => primitive.getAttribute(s)!);
  const count = P.getCount();
  const piece: Piece = {
    part,
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    uv: new Float32Array(count * 2),
    joints: new Uint8Array(count * 4),
    weights: new Uint8Array(count * 4),
    index: Uint32Array.from(primitive.getIndices()!.getArray()!),
    garment: new Uint8Array(count),
  };
  const [p, n, v] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const [j, w] = [J.getElement(i, []), W.getElement(i, [])];
    const total = w.reduce((a, b) => a + b, 0);
    const e = new Array<number>(16).fill(0);
    const merged = new Map<number, number>();
    for (let k = 0; k < 4; k++) {
      if (!w[k]) continue;
      bind[j[k]].elements.forEach((value, c) => (e[c] += (value * w[k]) / total));
      merged.set(slot[j[k]], (merged.get(slot[j[k]]) ?? 0) + w[k] / total);
    }
    m.fromArray(e);
    p.fromArray(P.getElement(i, [])).applyMatrix4(m).toArray(piece.position, i * 3);
    v.fromArray(N.getElement(i, []));
    n.copy(v).transformDirection(m).toArray(piece.normal, i * 3);
    piece.uv.set(T.getElement(i, []), i * 2);
    const list = [...merged].sort((a, b) => b[1] - a[1]);
    let left = 255;
    list.forEach(([bone, share], k) => {
      const q = k === list.length - 1 ? left : Math.min(left, Math.round(share * 255));
      left -= q;
      piece.joints[i * 4 + k] = bone;
      piece.weights[i * 4 + k] = q;
    });
  }
  return piece;
}

/** Marca de qué prenda es cada isla del dibujo del cuerpo, por los huesos que más la mueven. */
function markGarments(piece: Piece, skeleton: Skeleton): void {
  const parent = Uint32Array.from(piece.garment, (_, k) => k);
  const find = (k: number): number => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  for (let t = 0; t < piece.index.length; t += 3) {
    parent[find(piece.index[t + 1])] = find(piece.index[t]);
    parent[find(piece.index[t + 2])] = find(piece.index[t]);
  }
  const votes = new Map<number, number[]>();
  const kind = skeleton.joints.map((name) => (/Foot|Toe/.test(name) ? 3 : /Thigh|Calf|Pelvis/.test(name) ? 2 : 1));
  const islands = new Uint8Array(piece.garment.length);
  piece.garment.forEach((_, i) => {
    const vote = votes.get(find(i)) ?? [0, 0, 0, 0];
    vote[kind[piece.joints[i * 4]]]++;
    votes.set(find(i), vote);
  });
  piece.garment.forEach((_, i) => {
    const [, up, down, shoe] = votes.get(find(i))!;
    // Una blusa larga también cubre la cadera: si algo la mueve el torso, es de arriba.
    islands[i] = shoe > up + down ? 3 : up > 0.15 * down ? 1 : 2;
  });
  piece.garment.set(islands);
}

/** Por texel del cuerpo: de qué zona es (0 nada), de qué prenda (1 arriba, 2 abajo, 3 zapatos) y a qué altura queda en reposo. */
function paintZones(piece: Piece, skeleton: Skeleton): { zone: Uint8Array; garment: Uint8Array; height: Float32Array } {
  const garment = new Uint8Array(SIZE * SIZE);
  const zone = new Uint8Array(SIZE * SIZE);
  const height = new Float32Array(SIZE * SIZE);
  const zoneOf = skeleton.joints.map((name) => (/Hand|Finger/.test(name) ? HAND : /Foot|Toe/.test(name) ? FOOT : /Thigh|Calf/.test(name) ? LEG : /Arm|arm/.test(name) ? ARM : TORSO));
  for (let t = 0; t < piece.index.length; t += 3) {
    const v = [0, 1, 2].map((k) => piece.index[t + k]);
    const [a, b, c] = v.map((i) => [piece.uv[i * 2] * SIZE, piece.uv[i * 2 + 1] * SIZE]);
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 1e-6) continue;
    const pad = 1.5;
    const [x0, x1] = [Math.floor(Math.min(a[0], b[0], c[0]) - pad), Math.ceil(Math.max(a[0], b[0], c[0]) + pad)];
    const [y0, y1] = [Math.floor(Math.min(a[1], b[1], c[1]) - pad), Math.ceil(Math.max(a[1], b[1], c[1]) + pad)];
    for (let y = Math.max(0, y0); y <= Math.min(SIZE - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(SIZE - 1, x1); x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const w1 = ((px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1])) / area;
        const w2 = ((b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1])) / area;
        const w = [1 - w1 - w2, w1, w2];
        const inside = Math.min(...w) >= 0;
        const at = y * SIZE + x;
        // El borde de cada isla se rellena, pero sin tapar lo que sí es de otra.
        if (!inside && (Math.min(...w) < -0.6 || zone[at])) continue;
        const near = v[w.indexOf(Math.max(...w))];
        zone[at] = zoneOf[piece.joints[near * 4]] === TORSO && piece.garment[near] === 2 ? HIP : zoneOf[piece.joints[near * 4]];
        garment[at] = piece.garment[near];
        height[at] = v.reduce((sum, i, k) => sum + piece.position[i * 3 + 1] * w[k], 0);
      }
    }
  }
  return { zone, garment, height };
}
const [HAND, FOOT, LEG, ARM, TORSO, HIP] = [1, 2, 3, 4, 5, 6];

interface Dressed { body: Float32Array; head: Float32Array; hair: Float32Array | null; means: { top: number; bottom: number } }

/** Piel al tono pedido, pelo oscuro donde era rubio y, en el alfa del cuerpo, qué es piel y qué es tela. */
function dress(spec: CharacterSpec, body: Float32Array, head: Float32Array, hair: Float32Array | null, piece: Piece, skeleton: Skeleton): Dressed {
  const { zone, garment, height } = paintZones(piece, skeleton);
  const texels = Array.from(zone.keys());
  const target = hex(spec.skin);
  // El tono de la cara, en la nariz y los pómulos (el dibujo de la cabeza es igual en todos).
  const cheeks: number[] = [];
  for (let y = Math.round(SIZE * 0.29); y < SIZE * 0.4; y++) for (let x = Math.round(SIZE * 0.42); x < SIZE * 0.58; x++) cheeks.push(y * SIZE + x);
  const face = medianColor(head, cheeks);
  const chroma = (c: number[]): number[] => {
    const s = c[0] + c[1] + c[2] + 1e-4;
    return [c[0] / s, c[1] / s];
  };
  const far = (map: Float32Array, k: number, ref: number[]): number => {
    const [a, b] = [chroma([map[k * 4], map[k * 4 + 1], map[k * 4 + 2]]), chroma(ref)];
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  const lum = (map: Float32Array, k: number): number => luminance(map[k * 4], map[k * 4 + 1], map[k * 4 + 2]);
  const bare = texels.filter((k) => (zone[k] === HAND || zone[k] === ARM) && far(body, k, face) < 0.06 && lum(body, k) > 0.35 * luminance(...(face as [number, number, number])));
  const skin = bare.length > 200 ? medianColor(body, bare) : face;
  const skinLum = luminance(...(skin as [number, number, number]));

  const cloth = { top: [] as number[], bottom: [] as number[] };
  const smooth = blurred(body, 4, 1);
  const legs = (k: number): boolean => zone[k] === LEG || zone[k] === FOOT || zone[k] === HIP;
  const like = (k: number, limit: number): boolean => {
    if (!zone[k] || far(smooth, k, skin) > limit || lum(smooth, k) < 0.25 * skinLum || lum(smooth, k) > 2.4 * skinLum) return false;
    return !legs(k) || height[k] < (spec.legSkinBelow ?? 0);
  };
  const seen = Float32Array.from(texels, (k) => (like(k, zone[k] === HAND ? 0.1 : 0.06) ? 1 : 0));
  // Lo enrojecido o en sombra de un brazo o una pierna también es piel si toca la que ya se reconoció.
  const open = texels.filter((k) => seen[k]);
  for (let k = open.pop(); k !== undefined; k = open.pop()) {
    for (const n of [k - 1, k + 1, k - SIZE, k + SIZE]) {
      if (seen[n] !== 0 || (zone[n] !== ARM && zone[n] !== LEG) || !like(n, 0.115)) continue;
      seen[n] = 1;
      open.push(n);
    }
  }
  // Sin motas: cada texel es lo que son sus vecinos.
  const bareness = blurred(seen, 1, 3);
  for (const k of texels) {
    const z = zone[k];
    if (!z) continue;
    const share = step(0.35, 0.6, bareness[k]);
    for (let c = 0; c < 3; c++) body[k * 4 + c] = Math.min(1, body[k * 4 + c] * (1 + (target[c] / skin[c] - 1) * share));
    body[k * 4 + 3] = 0.5 * (1 - share);
    if (share > 0.02) continue;
    if (garment[k] === 2 && !(spec.legSkinBelow && height[k] < spec.legSkinBelow - 0.12)) cloth.bottom.push(k);
    else if (garment[k] === 1) cloth.top.push(k);
  }
  const means = { top: 0, bottom: 0 };
  for (const which of ['top', 'bottom'] as const) {
    if (!spec[which] || !cloth[which].length) continue;
    means[which] = cloth[which].reduce((sum, k) => sum + lum(body, k), 0) / cloth[which].length;
    for (const k of cloth[which]) body[k * 4 + 3] = 1;
  }

  const dark = spec.hair ? hex(spec.hair) : null;
  /** Vuelve oscuro un pelo rubio, con sus mechas. */
  const dye = (map: Float32Array, k: number, share: number, mean: number): void => {
    const shine = (lum(map, k) / mean) ** 1.3;
    for (let c = 0; c < 3; c++) map[k * 4 + c] += (dark![c] * shine - map[k * 4 + c]) * share;
  };
  const soft = blurred(head, 4, 4);
  for (const k of texels) {
    const [x, y] = [(k % SIZE) / SIZE, Math.floor(k / SIZE) / SIZE];
    // Los ojos y la boca se dejan como vienen.
    if ((x < 0.2 && y > 0.61) || (x < 0.36 && y > 0.84)) continue;
    // El rubio es más amarillo que la piel, y cuanto más lejos de la cara menos hay que dudar.
    const away = Math.hypot((x - 0.5) / 0.25, (y - 0.31) / 0.23);
    const swatch = y > 0.6 && x > 0.4 && away > 1.6;
    const doubt = swatch ? 25.5 : 28 - 7 * step(0.9, 1.35, away);
    const yellow = step(doubt - 2, doubt + 2, hue(soft[k * 4], soft[k * 4 + 1], soft[k * 4 + 2]));
    const blond = dark ? yellow * (swatch ? 1 : step(0.46, 0.38, y - 0.08 * step(0.3, 0.42, Math.abs(x - 0.5)))) : 0;
    for (let c = 0; c < 3; c++) head[k * 4 + c] = Math.min(1, head[k * 4 + c] * (1 + (target[c] / face[c] - 1) * (1 - blond)));
    if (blond) dye(head, k, blond, 0.4);
  }
  if (hair && dark) for (const k of texels) dye(hair, k, 1, 0.35);
  return { body, head, hair, means };
}

/** Los bordes de las islas se extienden hacia lo vacío: los mips no traen negro. */
function bleed(map: Float32Array, solid: (k: number) => boolean): void {
  let open = new Uint8Array(SIZE * SIZE);
  for (let k = 0; k < open.length; k++) open[k] = solid(k) ? 1 : 0;
  for (let round = 0; round < 24; round++) {
    const next = open.slice();
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const k = y * SIZE + x;
        if (open[k]) continue;
        let n = 0;
        const sum = [0, 0, 0];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const [u, v] = [x + dx, y + dy];
          if (u < 0 || v < 0 || u >= SIZE || v >= SIZE || !open[v * SIZE + u]) continue;
          n++;
          for (let c = 0; c < 3; c++) sum[c] += map[(v * SIZE + u) * 4 + c];
        }
        if (!n) continue;
        for (let c = 0; c < 3; c++) map[k * 4 + c] = sum[c] / n;
        next[k] = 1;
      }
    }
    open = next;
  }
}

async function savePng(map: Float32Array, file: string): Promise<void> {
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let k = 0; k < SIZE * SIZE; k++) {
    for (let c = 0; c < 3; c++) out[k * 4 + c] = Math.round(255 * Math.min(1, srgb(map[k * 4 + c])));
    out[k * 4 + 3] = Math.round(255 * map[k * 4 + 3]);
  }
  await sharp(out, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png({ compressionLevel: 1 }).toFile(file);
}

/** Triángulos de una pieza para un nivel de detalle, sobre los mismos vértices. */
function simplify(piece: Piece, triangles: number, error: number): Uint32Array {
  if (!triangles) return new Uint32Array(0);
  const wanted = triangles * 3;
  if (piece.index.length <= wanted) return piece.index;
  const count = piece.position.length / 3;
  const attributes = new Float32Array(count * 5);
  for (let i = 0; i < count; i++) {
    attributes.set(piece.normal.subarray(i * 3, i * 3 + 3), i * 5);
    attributes.set(piece.uv.subarray(i * 2, i * 2 + 2), i * 5 + 3);
  }
  const weights = [0.25, 0.25, 0.25, 1, 1];
  let [index] = MeshoptSimplifier.simplifyWithAttributes(piece.index, piece.position, 3, attributes, 5, weights, null, wanted, error);
  if (index.length > wanted * 1.1) [index] = MeshoptSimplifier.simplifyWithAttributes(piece.index, piece.position, 3, attributes, 5, weights, null, wanted, 1, ['Permissive', 'Prune']);
  return index;
}

const oct = (x: number, y: number, z: number): [number, number] => {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let [u, v] = [x / s, y / s];
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
  return [Math.round((u * 0.5 + 0.5) * 255), Math.round((v * 0.5 + 0.5) * 255)];
};
const u16 = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 65535);

// ---- Huesos ----
interface Track { times: Float32Array; values: Float32Array; size: number }
const animations = new Map<string, Map<string, { duration: number; tracks: Map<string, { rotation?: Track; translation?: Track }>; pelvis: number }>>();
for (const sex of ['female', 'male']) {
  const doc = await io.read(`${CACHE}animations/rocketbox-anims-${sex}.glb`);
  const rest = worlds(doc.getRoot().getDefaultScene()!.listChildren());
  const hip = new THREE.Vector3().setFromMatrixPosition(rest.get('Bip01 Pelvis')!).y - new THREE.Vector3().setFromMatrixPosition(rest.get('Bip01 L Toe0')!).y;
  animations.set(sex, new Map(doc.getRoot().listAnimations().map((animation) => {
    const tracks = new Map<string, { rotation?: Track; translation?: Track }>();
    let duration = 0;
    for (const channel of animation.listChannels()) {
      const sampler = channel.getSampler()!;
      const [input, output] = [sampler.getInput()!, sampler.getOutput()!];
      const size = output.getElementSize();
      const values = new Float32Array(output.getCount() * size);
      for (let k = 0; k < output.getCount(); k++) values.set(output.getElement(k, []), k * size);
      const track = { times: Float32Array.from(input.getArray()!), values, size };
      duration = Math.max(duration, track.times[track.times.length - 1]);
      const name = channel.getTargetNode()!.getName();
      const path = channel.getTargetPath();
      if (path === 'rotation' || path === 'translation') tracks.set(name, { ...tracks.get(name), [path]: track });
    }
    return [animation.getName(), { duration, tracks, pelvis: hip }];
  })));
}

/** Valor de una pista en un instante. */
function sample({ times, values, size }: Track, t: number): number[] {
  let k = 0;
  while (k < times.length - 2 && times[k + 1] < t) k++;
  const f = times.length > 1 ? Math.min(1, Math.max(0, (t - times[k]) / (times[k + 1] - times[k]))) : 0;
  const [a, b] = [k, Math.min(k + 1, times.length - 1)].map((i) => Array.from(values.subarray(i * size, i * size + size)));
  if (size === 3) return a.map((v, c) => v + (b[c] - v) * f);
  return new THREE.Quaternion(...(a as [number, number, number, number])).slerp(new THREE.Quaternion(...(b as [number, number, number, number])), f).toArray();
}

type Pose = Map<string, { q?: THREE.Quaternion; p?: THREE.Vector3 }>;
const sexOf = (skeleton: Skeleton): string => (/Female/.test(skeleton.name) ? 'female' : 'male');
const isKid = (skeleton: Skeleton): boolean => /Child/.test(skeleton.name);

/** Un clip sobre un esqueleto, sin lo que avanza: lo pone quien camina, a la misma velocidad (los pies no patinan). */
function clipOf(skeleton: Skeleton, name: string, whole = true): { duration: number; stride: number; poseAt: (t: number) => Pose } {
  const clip = animations.get(sexOf(skeleton))!.get(name);
  if (!clip) throw new Error(`No existe el clip ${name}`);
  const scale = skeleton.hip / clip.pelvis;
  const track = clip.tracks.get('Bip01 Pelvis')!.translation!;
  const [p0, p1] = [sample(track, 0), sample(track, clip.duration)];
  const parent = skeleton.nodes.find((n) => n.listChildren().some((c) => c.getName() === 'Bip01 Pelvis'));
  const up = parent ? skeleton.rest.get(parent.getName())! : new THREE.Matrix4();
  const travel = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const walked = travel.clone().transformDirection(up).multiplyScalar(travel.length()).length();
  const moves = whole && walked > 0.2;
  return {
    duration: clip.duration,
    stride: moves ? Number(((walked * scale) / clip.duration).toFixed(4)) : 0,
    poseAt: (t) => {
      const pose: Pose = new Map();
      for (const [bone, { rotation, translation }] of clip.tracks) {
        const at: { q?: THREE.Quaternion; p?: THREE.Vector3 } = {};
        if (rotation) at.q = new THREE.Quaternion(...(sample(rotation, t) as [number, number, number, number]));
        if (translation && bone === 'Bip01 Pelvis') {
          at.p = new THREE.Vector3(...(sample(translation, t) as [number, number, number]));
          if (moves) at.p.addScaledVector(travel, -t / clip.duration);
          at.p.multiplyScalar(scale);
        }
        pose.set(bone, at);
      }
      return pose;
    },
  };
}

/** Uno de los personajes jugables: el modelo con sus colores y todos sus clips, en public/. */
async function savePlayer(player: (typeof config)['player']['models'][number], doc: Document, skeleton: Skeleton, maps: Dressed, garment: Uint8Array, sources: Partial<Record<Part, Primitive>>): Promise<void> {
  const { own, borrowed, fps, textureQuality } = config.player;
  // Su ropa, del color de la ficha: se guarda la luz de cada pliegue y se cambia el tinte.
  for (const [which, id] of [['top', 1], ['bottom', 2]] as const) {
    const color = player[which] && hex(player[which]);
    if (!color || !maps.means[which]) continue;
    for (let k = 0; k < SIZE * SIZE; k++) {
      if (garment[k] !== id || maps.body[k * 4 + 3] < 0.99) continue;
      const light = luminance(maps.body[k * 4], maps.body[k * 4 + 1], maps.body[k * 4 + 2]) / maps.means[which];
      for (let c = 0; c < 3; c++) maps.body[k * 4 + c] = Math.min(1, color[c] * light);
    }
  }
  for (const part of PARTS) {
    const texture = sources[part]?.getMaterial()?.getBaseColorTexture();
    const map = maps[part];
    if (!texture || !map) continue;
    const file = `${CACHE}player-${part}.png`;
    await savePng(map, file);
    const picture = part === 'hair' ? sharp(file) : sharp(file).removeAlpha();
    texture.setImage(new Uint8Array(await picture.webp({ quality: textureQuality }).toBuffer())).setMimeType('image/webp');
    await rm(file);
  }
  const clips = Object.entries(own).map(([name, clip]) => {
    const { duration, stride, poseAt } = clipOf(skeleton, clip);
    if (stride) console.log('  ', name, stride, 'm/s');
    return { name, duration, pose: poseAt };
  });
  const other = await io.read(`${ROOT}public/${borrowed.model}`);
  await animate(doc, [...clips, ...borrow(doc, other, borrowed.clips)], fps);
  // Sin compresión propia: el cargador del personaje no trae ese decodificador.
  for (const extension of doc.getRoot().listExtensionsUsed()) if (extension.extensionName === 'EXT_meshopt_compression') extension.dispose();
  await io.write(`${ROOT}public/${player.file}`, doc);
  console.log(player.file, ((await stat(`${ROOT}public/${player.file}`)).size / 1e6).toFixed(2), 'MB');
}

// ---- Lo que llevan en la mano o al lado ----
interface Prop { position: number[]; normal: number[]; color: number[]; joint: number[]; id: number[]; index: number[] }

/** Un cuadrilátero de color, con sus vértices propios. */
function quad(prop: Prop, corners: THREE.Vector3[], color: string, joint: number, id: number): void {
  const normal = new THREE.Vector3().subVectors(corners[1], corners[0]).cross(new THREE.Vector3().subVectors(corners[2], corners[0])).normalize();
  const base = prop.id.length;
  const rgb = Number.parseInt(color.slice(1), 16);
  for (const corner of corners) {
    prop.position.push(...corner.toArray());
    prop.normal.push(...normal.toArray());
    prop.color.push(((rgb >> 16) & 255) | (rgb & 0xff00) | ((rgb & 255) << 16));
    prop.joint.push(joint);
    prop.id.push(id);
  }
  prop.index.push(base, base + 1, base + 2);
  if (corners.length > 3) prop.index.push(base, base + 2, base + 3);
}

/** Una caja; `frame` la lleva a su sitio. `front`: color de la cara de +z. */
function box(prop: Prop, size: number[], frame: THREE.Matrix4, color: string, joint: number, id: number, front = color): void {
  const at = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3((x * size[0]) / 2, (y * size[1]) / 2, (z * size[2]) / 2).applyMatrix4(frame);
  quad(prop, [at(-1, -1, 1), at(1, -1, 1), at(1, 1, 1), at(-1, 1, 1)], front, joint, id);
  quad(prop, [at(1, -1, -1), at(-1, -1, -1), at(-1, 1, -1), at(1, 1, -1)], color, joint, id);
  quad(prop, [at(1, -1, 1), at(1, -1, -1), at(1, 1, -1), at(1, 1, 1)], color, joint, id);
  quad(prop, [at(-1, -1, -1), at(-1, -1, 1), at(-1, 1, 1), at(-1, 1, -1)], color, joint, id);
  quad(prop, [at(-1, 1, 1), at(1, 1, 1), at(1, 1, -1), at(-1, 1, -1)], color, joint, id);
  quad(prop, [at(-1, -1, -1), at(1, -1, -1), at(1, -1, 1), at(-1, -1, 1)], color, joint, id);
}

/** Un disco grueso acostado sobre z (las ruedas). */
function disc(prop: Prop, [width, height, depth]: number[], [x, y, z]: number[], color: string, joint: number, id: number): void {
  const SIDES = 14;
  const at = (k: number, side: number): THREE.Vector3 => {
    const a = (k / SIDES) * Math.PI * 2;
    return new THREE.Vector3(x + (Math.cos(a) * width) / 2, y + (Math.sin(a) * height) / 2, z + (side * depth) / 2);
  };
  const face = Math.sign(z) || 1;
  const middle = new THREE.Vector3(x, y, z + (face * depth) / 2);
  for (let k = 0; k < SIDES; k++) {
    quad(prop, [at(k, -1), at(k + 1, -1), at(k + 1, 1), at(k, 1)], color, joint, id);
    quad(prop, face > 0 ? [at(k, 1), at(k + 1, 1), middle] : [at(k + 1, -1), at(k, -1), middle], color, joint, id);
  }
}

/** Un bulto de tela: una caja de esquinas muy redondeadas. */
function pillow(prop: Prop, size: number[], frame: THREE.Matrix4, joint: number, id: number, color: string): void {
  const [ROUND, TALL] = [12, 7];
  const bend = (v: number): number => Math.sign(v) * Math.abs(v) ** 0.45;
  const at = (i: number, j: number): THREE.Vector3 => {
    const [a, b] = [(i / ROUND) * Math.PI * 2, (j / TALL - 0.5) * Math.PI];
    return new THREE.Vector3((bend(Math.cos(a)) * bend(Math.cos(b)) * size[0]) / 2, (bend(Math.sin(b)) * size[1]) / 2, (bend(Math.sin(a)) * bend(Math.cos(b)) * size[2]) / 2).applyMatrix4(frame);
  };
  for (let j = 0; j < TALL; j++) for (let i = 0; i < ROUND; i++) quad(prop, j === TALL - 1 ? [at(i, j), at(i, j + 1), at(i + 1, j)] : j ? [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)] : [at(i, j), at(i, j + 1), at(i + 1, j + 1)], color, joint, id);
}

/** Una mochila a la espalda de alguien, con sus tirantes sobre los hombros: sigue el contorno de su cuerpo. */
function wearBackpack(prop: Prop, body: Piece, skeleton: Skeleton): void {
  const { size, pocket, drop, strap } = config.props.backpack;
  const joint = skeleton.joints.indexOf('Bip01 Spine2');
  const at = (bone: string): THREE.Vector3 => new THREE.Vector3().setFromMatrixPosition(skeleton.rest.get(bone)!);
  const scale = skeleton.hip / 0.9;
  const shoulder = (at('Bip01 L UpperArm').y + at('Bip01 L Clavicle').y) / 2;
  // Contorno del torso a cada altura, delante o detrás.
  const surface = (x: number, y: number, side: number): number => {
    let best = -Infinity;
    for (let i = 0; i < body.position.length; i += 3) {
      if (Math.abs(body.position[i] - x) < 0.05 * scale && Math.abs(body.position[i + 1] - y) < 0.045 * scale) best = Math.max(best, body.position[i + 2] * side);
    }
    return best;
  };
  const [w, h, d] = size.map((v) => v * scale);
  const middle = shoulder - drop * scale - h / 2;
  const back = Math.max(surface(0, middle + h * 0.3, -1), surface(0, middle, -1));
  const frame = (z: number, y: number): THREE.Matrix4 => new THREE.Matrix4().setPosition(0, y, z);
  pillow(prop, [w, h, d], frame(-back - d * 0.46, middle), joint, PACK, SHADES[1]);
  pillow(prop, [w * pocket[0], h * pocket[1], d * pocket[2]], frame(-back - d * 0.93, middle - h * 0.2), joint, PACK, SHADES[0]);
  for (const side of [-1, 1]) {
    const x = side * strap.at * scale;
    const line: THREE.Vector3[] = [new THREE.Vector3(x, middle - h * 0.36, -back - 0.02)];
    for (let k = 0; k <= 5; k++) {
      const y = THREE.MathUtils.lerp(middle - h * 0.3, shoulder - 0.05 * scale, k / 5);
      line.push(new THREE.Vector3(x * (1.22 - 0.22 * (k / 5)), y, surface(x, y, 1) + 0.012));
    }
    let top = -Infinity;
    for (let i = 0; i < body.position.length; i += 3) if (Math.abs(body.position[i] - x) < 0.03 * scale && Math.abs(body.position[i + 2] + 0.02) < 0.06) top = Math.max(top, body.position[i + 1]);
    line.push(new THREE.Vector3(x, top + 0.012, 0.03 * scale), new THREE.Vector3(x, top + 0.008, -0.05 * scale), new THREE.Vector3(x, middle + h * 0.4, -back - 0.03));
    const half = (strap.width * scale) / 2;
    const edge = (p: THREE.Vector3, k: number): THREE.Vector3 => new THREE.Vector3(p.x + k * half, p.y, p.z);
    for (let k = 1; k < line.length - 1; k++) quad(prop, [edge(line[k], -1), edge(line[k], 1), edge(line[k + 1], 1), edge(line[k + 1], -1)], SHADES[0], joint, PACK);
  }
}

/** Una funda de compras colgada de la mano: vertical con el brazo como lo lleva al caminar. */
function holdBag(prop: Prop, skeleton: Skeleton): void {
  const { size: [w, h, d], taper, handle } = config.props.bag;
  const roots = skeleton.nodes.filter((n) => !skeleton.nodes.some((o) => o.listChildren().includes(n)));
  const { duration, poseAt } = clipOf(skeleton, 'walk');
  // A media zancada el brazo cuelga: se busca el cuadro con la mano más baja.
  let world = worlds(roots, poseAt(0));
  const hand = 'Bip01 R Hand';
  const reach = (m: Map<string, THREE.Matrix4>): number => m.get(hand)!.elements[13];
  for (let k = 1; k < 24; k++) {
    const next = worlds(roots, poseAt((k / 24) * duration));
    if (reach(next) < reach(world)) world = next;
  }
  const grip = new THREE.Vector3().setFromMatrixPosition(world.get('Bip01 R Finger2')!).add(new THREE.Vector3().setFromMatrixPosition(world.get('Bip01 R Finger21')!)).multiplyScalar(0.5);
  const joint = skeleton.joints.indexOf(hand);
  const to = world.get(hand)!.clone().invert().premultiply(skeleton.rest.get(hand)!);
  // El ancho va a lo largo de la marcha, junto a la pierna.
  const at = (z: number, y: number, x: number): THREE.Vector3 => new THREE.Vector3(grip.x - 0.015 + x, grip.y + y, grip.z + z).applyMatrix4(to);
  const [top, low] = [-handle, -handle - h];
  const ring = (y: number, k: number): THREE.Vector3[] => [at((-w / 2) * k, y, (-d / 2) * k), at((w / 2) * k, y, (-d / 2) * k), at((w / 2) * k, y, (d / 2) * k), at((-w / 2) * k, y, (d / 2) * k)];
  const levels = [ring(top, taper), ring(top - h * 0.45, 1), ring(low + h * 0.12, 1.06), ring(low, 0.8)];
  for (let l = 0; l < 3; l++) for (let k = 0; k < 4; k++) quad(prop, [levels[l][k], levels[l][(k + 1) % 4], levels[l + 1][(k + 1) % 4], levels[l + 1][k]], SHADES[k % 2 ? 1 : 2], joint, BAG);
  quad(prop, [...levels[3]].reverse(), SHADES[1], joint, BAG);
  for (const x of [-d / 4, d / 4]) {
    for (const side of [-1, 1]) quad(prop, [at(side * w * 0.3 * taper, top, x), at(side * w * 0.42 * taper, top, x), at(side * 0.03, 0.01, x * 0.2), at(side * 0.01, 0.01, x * 0.2)], SHADES[2], joint, BAG);
  }
}
/** Lo que se tiñe de un color por persona (en world/people.ts, PROPS): aquí, solo cuánta luz da cada parte. */
const [PACK, BAG] = [4, 5];
const SHADES = ['#bdbdbd', '#d6d6d6', '#f2f2f2'];

const props = new Map<Skeleton, Prop>();
/** El teléfono en la mano de cada clip y el carrito del vendedor, en la pose de reposo de ese esqueleto. */
function propsOf(skeleton: Skeleton): Prop {
  const known = props.get(skeleton);
  if (known) return known;
  const prop: Prop = { position: [], normal: [], color: [], joint: [], id: [], index: [] };
  props.set(skeleton, prop);
  if (isKid(skeleton)) return prop;
  const { phone, cart } = config.props;
  const roots = skeleton.nodes.filter((n) => !skeleton.nodes.some((o) => o.listChildren().includes(n)));
  (['phone_text', 'phone_talk'] as const).forEach((name, k) => {
    const clip = animations.get(sexOf(skeleton))!.get(name)!;
    const spec = config.clips.find((c) => c.name === name)!;
    const t = (spec.from ?? 0) + (spec.seconds ?? clip.duration) / 2;
    const pose: Pose = new Map([...clip.tracks].map(([bone, { rotation, translation }]) => [bone, {
      q: rotation && new THREE.Quaternion(...(sample(rotation, t) as [number, number, number, number])),
      p: translation && bone === 'Bip01 Pelvis' ? new THREE.Vector3(...(sample(translation, t) as [number, number, number])) : undefined,
    }]));
    const world = worlds(roots, pose);
    const place = (bone: string): THREE.Vector3 => new THREE.Vector3().setFromMatrixPosition(world.get(bone)!);
    const side = place('Bip01 R Hand').y > place('Bip01 L Hand').y ? 'R' : 'L';
    const tips = ['1', '2', '3'].map((f) => place(`Bip01 ${side} Finger${f}${k ? '1' : '2'}`));
    const thumb = place(`Bip01 ${side} Finger02`);
    const fingers = tips.reduce((sum, v) => sum.add(v), new THREE.Vector3()).divideScalar(3);
    const at = fingers.clone().lerp(thumb, 0.5);
    const head = place('Bip01 Head').add(new THREE.Vector3(0, 0.08, k ? 0.02 : 0.1));
    const out = head.clone().sub(at).normalize();
    const along = k ? fingers.clone().sub(place(`Bip01 ${side} Hand`)) : new THREE.Vector3(0, 1, 0.6);
    along.addScaledVector(out, -along.dot(out)).normalize();
    const frame = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(along, out), along, out).setPosition(at.addScaledVector(out, k ? 0.012 : 0.004));
    // De la pose del clip a la de reposo, por el hueso de la mano.
    const hand = `Bip01 ${side} Hand`;
    frame.premultiply(world.get(hand)!.clone().invert()).premultiply(skeleton.rest.get(hand)!);
    box(prop, phone.size, frame, phone.color, skeleton.joints.indexOf(hand), k + 1, phone.screen);
    console.log('  teléfono', name, side, at.toArray().map((v) => v.toFixed(2)).join(' '));
  });
  holdBag(prop, skeleton);
  const still = skeleton.joints.length;
  for (const { at, size, color, round } of cart.boxes) {
    if (round) disc(prop, size, at, color, still, 3);
    else box(prop, size, new THREE.Matrix4().setPosition(new THREE.Vector3(...at)), color, still, 3);
  }
  const { at, radius, height, colors } = cart.umbrella;
  const rib = (k: number, r: number, y: number): THREE.Vector3 => new THREE.Vector3(at[0] + Math.sin((k * Math.PI) / 4) * r, at[1] + y, at[2] + Math.cos((k * Math.PI) / 4) * r);
  for (let k = 0; k < 8; k++) {
    quad(prop, [rib(k, radius, 0), rib(k + 1, radius, 0), rib(0, 0, height)], colors[k % colors.length], still, 3);
    quad(prop, [rib(k, radius, -0.12), rib(k + 1, radius, -0.12), rib(k + 1, radius, 0), rib(k, radius, 0)], colors[k % colors.length], still, 3);
  }
  return prop;
}

const vertices: Uint32Array[] = [];
const indices: Uint32Array[] = [];
let vertexCount = 0;
let cornerCount = 0;
const pngs: string[] = [];
const people: object[] = [];

for (const spec of config.characters) {
  const player = config.player.models.find((m) => m.id === spec.id);
  if (PLAYER && !player) continue;
  const doc = await io.read(`${CACHE}mid/${spec.id}.mid.glb`);
  const id = skeletonOf(doc, spec.id);
  const skeleton = skeletons[id];
  const primitives = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
  const primitiveOf = (suffix: string): Primitive | undefined => primitives.find((p) => p.getMaterial()?.getName().endsWith(suffix));
  const sources = { body: primitiveOf('_body'), head: primitiveOf('_head'), hair: primitiveOf('_opacity') };
  if (!sources.body || !sources.head) throw new Error(`${spec.id} no trae cuerpo y cabeza`);
  const pieces = PARTS.flatMap((part) => (sources[part] ? [readPiece(sources[part]!, part, doc, skeleton)] : []));
  const [body] = pieces;
  markGarments(body, skeleton);

  const { zone, garment } = paintZones(body, skeleton);
  const maps = dress(spec, await image(sources.body, false), await image(sources.head, false), sources.hair ? await image(sources.hair, true) : null, body, skeleton);
  bleed(maps.body, (k) => zone[k] !== 0);
  if (maps.hair) bleed(maps.hair, (k) => maps.hair![k * 4 + 3] > 0.5);
  if (PLAYER) {
    await savePlayer(player!, doc, skeleton, maps, garment, sources);
    continue;
  }
  const layer = pngs.length;
  for (const part of PARTS) {
    const map = maps[part];
    if (!map) continue;
    const file = `${CACHE}${spec.id}-${part}.png`;
    await savePng(map, file);
    pngs.push(file);
  }

  const base = vertices.length ? vertexCount : 0;
  const starts: number[] = [];
  let top = 0;
  pieces.forEach((piece, p) => {
    starts.push(vertexCount);
    const count = piece.position.length / 3;
    const data = new Uint32Array(count * 8);
    for (let i = 0; i < count; i++) {
      const [x, y, z] = [0, 1, 2].map((c) => u16((piece.position[i * 3 + c] - BOX.min[c]) / BOX.size));
      top = Math.max(top, piece.position[i * 3 + 1]);
      const [nu, nv] = oct(piece.normal[i * 3], piece.normal[i * 3 + 1], piece.normal[i * 3 + 2]);
      const [u, v] = [u16(piece.uv[i * 2]), u16(piece.uv[i * 2 + 1])];
      const pack = (from: Uint8Array): number => (from[i * 4] | (from[i * 4 + 1] << 8) | (from[i * 4 + 2] << 16) | (from[i * 4 + 3] << 24)) >>> 0;
      data.set([(x | (y << 16)) >>> 0, (z | (nu << 16) | (nv << 24)) >>> 0, (u | (v << 16)) >>> 0, p | (piece.garment[i] === 2 ? 4 : 0), pack(piece.joints), pack(piece.weights), 0, 0], i * 8);
    }
    vertices.push(data);
    vertexCount += count;
  });
  const shared = propsOf(skeleton);
  const extra: Prop = { position: [...shared.position], normal: [...shared.normal], color: [...shared.color], joint: [...shared.joint], id: [...shared.id], index: [...shared.index] };
  wearBackpack(extra, body, skeleton);
  const extraStart = vertexCount;
  if (extra.id.length) {
    const data = new Uint32Array(extra.id.length * 8);
    extra.id.forEach((prop, i) => {
      const [x, y, z] = [0, 1, 2].map((c) => u16((extra.position[i * 3 + c] - BOX.min[c]) / BOX.size));
      const [nu, nv] = oct(extra.normal[i * 3], extra.normal[i * 3 + 1], extra.normal[i * 3 + 2]);
      data.set([(x | (y << 16)) >>> 0, (z | (nu << 16) | (nv << 24)) >>> 0, extra.color[i], 3 | (prop << 3), extra.joint[i], 255, 0, 0], i * 8);
    });
    vertices.push(data);
    vertexCount += extra.id.length;
  }
  const levels = config.levels.map(({ name, triangles, error }) => {
    const start = cornerCount;
    pieces.forEach((piece, p) => {
      const index = simplify(piece, triangles[piece.part], error).map((i) => i + starts[p]);
      indices.push(index);
      cornerCount += index.length;
    });
    if (name !== 'far' && extra.index.length) {
      indices.push(Uint32Array.from(extra.index, (i) => i + extraStart));
      cornerCount += extra.index.length;
    }
    return { start, count: cornerCount - start };
  });
  people.push({ id: spec.id, skeleton: id, layer, height: Number(top.toFixed(3)), means: { top: Number(maps.means.top.toFixed(4)), bottom: Number(maps.means.bottom.toFixed(4)) }, levels });
  console.log(spec.id, 'esqueleto', id, 'vértices', vertexCount - base, 'triángulos', levels.map((l) => l.count / 3).join(' '), 'tela', maps.means.top.toFixed(3), maps.means.bottom.toFixed(3), 'alto', top.toFixed(2));
}

if (PLAYER) process.exit(0);

const frames: { skeleton: number; matrices: THREE.Matrix4[] }[] = [];
const joints = Math.max(...skeletons.map((s) => s.joints.length));
const rigs = skeletons.map((skeleton, s) => {
  const kid = isKid(skeleton);
  const roots = skeleton.nodes.filter((n) => !skeleton.nodes.some((o) => o.listChildren().includes(n)));
  const inverse = skeleton.joints.map((name) => skeleton.rest.get(name)!.clone().invert());
  const clips = config.clips.filter((c) => !kid || c.kids).map((spec) => {
    const { duration: whole, stride, poseAt } = clipOf(skeleton, spec.name, spec.seconds === undefined);
    const from = spec.from ?? 0;
    const duration = spec.seconds ?? whole;
    const count = Math.round(duration * spec.fps);
    const start = frames.length;
    for (let f = 0; f < count; f++) {
      const t = (f * duration) / count;
      const pose = poseAt(from + t);
      // Un trozo de un clip largo cierra solo: el final se funde con lo que venía antes del comienzo.
      const blend = spec.blend ? step(duration - spec.blend, duration, t) : 0;
      if (blend) {
        const before = poseAt(from + t - duration);
        for (const [name, at] of pose) {
          const other = before.get(name)!;
          if (at.q && other.q) at.q.slerp(other.q, blend);
          if (at.p && other.p) at.p.lerp(other.p, blend);
        }
      }
      const world = worlds(roots, pose);
      frames.push({ skeleton: s, matrices: skeleton.joints.map((name, j) => world.get(name)!.clone().multiply(inverse[j])) });
    }
    return { name: spec.name, start, frames: count, duration, stride };
  });
  console.log('esqueleto', s, skeleton.name, skeleton.joints.length, 'huesos', clips.map((c) => `${c.name} ${c.frames}${c.stride ? ` ${c.stride} m/s` : ''}`).join(', '));
  return { name: skeleton.name, clips };
});
// Una columna por cuadro y tres filas por hueso (más un hueso quieto, para lo que no se mueve).
const width = frames.length;
const rows = (joints + 1) * 3;
const half = new Uint16Array(width * rows * 4);
const identity = new THREE.Matrix4();
frames.forEach(({ matrices }, f) => {
  for (let j = 0; j <= joints; j++) {
    const e = (matrices[j] ?? identity).elements;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) half[((j * 3 + r) * width + f) * 4 + c] = THREE.DataUtils.toHalfFloat(e[c * 4 + r]);
  }
});

// ---- Archivos ----
const bytes = (a: Uint32Array | Uint16Array): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const join = (list: Uint32Array[], total: number): Uint32Array => {
  const out = new Uint32Array(total);
  let at = 0;
  for (const part of list) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const packedVertices = MeshoptEncoder.encodeVertexBufferLevel(bytes(join(vertices, vertexCount * 8)), vertexCount, 32, 3);
const packedIndex = MeshoptEncoder.encodeIndexBuffer(bytes(join(indices, cornerCount)), cornerCount, 4);
const packedBones = MeshoptEncoder.encodeVertexBufferLevel(bytes(half), width * rows, 8, 3);
await writeFile(`${ROOT}public/${config.files.mesh}`, Buffer.concat([packedVertices, packedIndex]));
await writeFile(`${ROOT}public/${config.files.bones}`, packedBones);
const manifest = {
  source: config.source.name,
  copyright: config.source.copyright,
  license: config.source.license,
  converter: config.source.converter,
  box: BOX,
  vertices: { count: vertexCount, bytes: packedVertices.byteLength },
  corners: { count: cornerCount, bytes: packedIndex.byteLength },
  bones: { frames: width, rows, joints },
  skeletons: rigs,
  people,
};
await writeFile(`${ROOT}public/${config.files.manifest}`, JSON.stringify(manifest));
await copyFile(`${CACHE}animations/LICENSE-ROCKETBOX.md`, `${ROOT}public/people/LICENSE-ROCKETBOX.md`);
if (!process.argv.includes('--no-textures')) {
  await run(process.env.KTX ?? 'ktx', [
    'create', '--format', 'R8G8B8A8_SRGB', '--assign-tf', 'srgb', '--assign-primaries', 'bt709', '--layers', String(pngs.length), '--generate-mipmap',
    '--encode', 'basis-lz', '--clevel', '3', '--qlevel', '255', ...pngs, `${ROOT}public/${config.files.color}`,
  ], { maxBuffer: 1 << 26 });
}
if (!process.argv.includes('--keep')) await Promise.all(pngs.map((file) => rm(file)));
for (const file of Object.values(config.files)) console.log(file, ((await stat(`${ROOT}public/${file}`)).size / 1e6).toFixed(2), 'MB');
