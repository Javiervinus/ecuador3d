import { type CellMade, type CellRequest, type FarArrays, PLANT, type PlantArrays, type PlantCell, type PlantJob, type PlantSpeciesMade, type PlantsMade, REACH } from '../../../formats/plants';
import { type Kit, buildSpecies, sizeOf } from './build';
import { hash } from './random';
import { paintSheet } from './sheet';

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
const scope = self as unknown as { onmessage: ((event: MessageEvent<PlantJob | CellRequest>) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void };

/** La versión de lejos de una especie, y hasta dónde llega a tamaño de fábrica: a lo ancho, arriba y abajo. */
interface Far extends PlantArrays {
  count: number;
  wide: number;
  top: number;
  low: number;
}

function farOf(kit: Kit): Far {
  let [wide, top, low] = [0, 0, 0];
  for (let v = 0; v < kit.count; v++) {
    const at = [0, 1, 2].map((k) => kit.position[v * 3 + k] + (kit.offset[v * 4 + k] / 32767) * REACH);
    wide = Math.max(wide, Math.hypot(at[0], at[2]));
    [top, low] = [Math.max(top, at[1]), Math.min(low, at[1])];
  }
  return { ...kit.arrays(), count: kit.count, wide, top, low };
}

/** Mallas de lejos: todas las plantas de un cuadro en una, ya en su sitio. */
class Cell {
  readonly parts: { kit: Far; plant: Float32Array; range: number }[] = [];

  /** Primero lo que se ve de más lejos, y hasta qué índice llega cada distancia: la malla se acorta al alejarse. */
  steps(): PlantCell['steps'] {
    this.parts.sort((a, b) => b.range - a.range);
    const out: PlantCell['steps'] = [];
    let index = 0;
    for (const { kit, range } of this.parts) {
      index += kit.index.length;
      const last = out[out.length - 1];
      if (last?.[0] === range) last[1] = index;
      else out.push([range, index]);
    }
    return out;
  }

  sphere(): PlantCell['sphere'] {
    const [lo, hi] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
    for (const { kit, plant: [x, y, z, , size, extra, , , shift] } of this.parts) {
      const reach = (kit.wide + shift * 2) * size;
      const box = [[x - reach, y + (kit.low - shift) * size, z - reach], [x + reach, y + (kit.top + extra + shift) * size, z + reach]];
      for (let k = 0; k < 3; k++) [lo[k], hi[k]] = [Math.min(lo[k], box[0][k]), Math.max(hi[k], box[1][k])];
    }
    const c = lo.map((a, k) => (a + hi[k]) / 2);
    return [c[0], c[1], c[2], Math.hypot(...lo.map((a, k) => hi[k] - a)) / 2];
  }

  /** El corrimiento y el tono de cada masa salen de las mismas cuentas que en el shader de cerca. */
  bake(clusterTone: number): FarArrays {
    const vertices = this.parts.reduce((n, { kit }) => n + kit.count, 0);
    const indices = this.parts.reduce((n, { kit }) => n + kit.index.length, 0);
    // El radio de la esfera llega al centro de cada pieza más lejana.
    const [cx, cy, cz, span] = this.sphere();
    const near = (metres: number): number => Math.round(Math.min(Math.max(metres / span, -1), 1) * 32767);
    // En la raíz, lo chico queda con más detalle que lo grande.
    const root = (part: number): number => Math.round(Math.sign(part) * Math.sqrt(Math.min(Math.abs(part) / 32767, 1)) * 127);
    const out: FarArrays = {
      span,
      position: new Int16Array(vertices * 4),
      offset: new Int8Array(vertices * 4),
      bytes: new Uint8Array(vertices * 16),
      uv: new Uint16Array(vertices * 2),
      index: vertices < 65536 ? new Uint16Array(indices) : new Uint32Array(indices),
    };
    let [v, i] = [0, 0];
    for (const { kit, plant } of this.parts) {
      const [x, y, z, turn, size, extra, seed, tone, shift] = plant;
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      for (const k of kit.index) out.index[i++] = v + k;
      out.uv.set(kit.uv, v * 2);
      out.bytes.set(kit.bytes, v * 16);
      for (let k = 0; k < kit.count; k++, v++) {
        const free = kit.offset[k * 4 + 3] / 32767;
        const cluster = kit.bytes[k * 16 + 6];
        const move = (salt: number): number => (cluster ? (hash(seed * 64 + cluster + salt * 7919) - 0.5) * 2 * shift : 0);
        const px = (kit.position[k * 3] + move(1)) * size;
        const pz = (kit.position[k * 3 + 2] + move(3)) * size;
        out.position[v * 4] = near(x + px * c + pz * s - cx);
        out.position[v * 4 + 1] = near(y + (kit.position[k * 3 + 1] + move(2) + free * extra) * size - cy);
        out.position[v * 4 + 2] = near(z - px * s + pz * c - cz);
        const [ox, oy, oz] = [0, 1, 2].map((a) => Math.min(Math.max(kit.offset[k * 4 + a] * size, -32767), 32767));
        out.offset[v * 4] = root(ox * c + oz * s);
        out.offset[v * 4 + 1] = root(oy);
        out.offset[v * 4 + 2] = root(oz * c - ox * s);
        const [nx, nz] = [kit.bytes[k * 16] - 127.5, kit.bytes[k * 16 + 2] - 127.5];
        out.bytes[v * 16] = nx * c + nz * s + 127.5;
        out.bytes[v * 16 + 2] = nz * c - nx * s + 127.5;
        const light = Math.sqrt(Math.max(1 + tone + (cluster ? (hash(seed * 64 + cluster + 5 * 7919) - 0.5) * 2 * clusterTone : 0), 0.1));
        for (const a of [8, 9, 10, 12, 13, 14]) out.bytes[v * 16 + a] = Math.min(kit.bytes[k * 16 + a] * light, 255);
      }
    }
    return out;
  }
}

/** Los cuadros, para armar cada uno cuando haga falta. */
let kept: Cell[] = [];
let clusterTone = 0;

const buffersOf = (mesh: PlantArrays | FarArrays): ArrayBuffer[] => [mesh.position, mesh.offset, mesh.bytes, mesh.uv, mesh.index].map((a) => a.buffer);

scope.onmessage = ({ data }) => {
  if ('bake' in data) {
    const made: CellMade = { cell: data.bake, mesh: kept[data.bake].bake(clusterTone) };
    scope.postMessage(made, buffersOf(made.mesh));
    return;
  }
  const { config, plants } = data;
  const { cell, tall } = config.view;
  const cells = new Map<string, Cell>();
  const species: PlantSpeciesMade[] = [];
  for (const [id, kind] of Object.entries(config.species)) {
    const count = Math.max(kind.variants ?? 1, 1);
    const near = Array.from({ length: count }, (_, v) => buildSpecies(config, kind, v, false));
    const far = Array.from({ length: count }, (_, v) => farOf(buildSpecies(config, kind, v, true)));
    const { radius, top } = sizeOf(kind, near[0]);
    const rows = plants[id] ?? new Float32Array(0);
    const made: number[][] = near.map(() => []);
    for (let o = 0; o < rows.length; o += 6) {
      const [x, z, y, turn, width, height] = rows.subarray(o, o + 6);
      const seed = Math.floor(hash(Math.round(x * 10) + Math.round(z * 10) * 65537) * 4096);
      const size = width / (2 * radius);
      // El tallo se estira hasta el alto pedido, sin quedar más corto que un tercio.
      const extra = height ? Math.max(height / size - top, -top * 0.45) : 0;
      const variant = seed % count;
      const plant = [x, y - (kind.sink ?? 0), z, turn, size, extra, seed, (hash(seed + 77) - 0.5) * 2 * (kind.tone ?? 0), kind.shift ?? 0];
      if (plant.length !== PLANT) throw new Error('PLANT');
      made[variant].push(...plant);
      const high = (top + extra) * size > tall;
      const key = `${Math.floor(x / cell)},${Math.floor(z / cell)},${high ? 1 : 0}`;
      let at = cells.get(key);
      if (!at) cells.set(key, (at = new Cell()));
      if (far[variant].count) at.parts.push({ kit: far[variant], plant: new Float32Array(plant), range: kind.range * config.view.range });
    }
    species.push({ id, radius, top, variants: near.map((kit, v) => ({ near: kit.arrays(), plants: new Float32Array(made[v]) })) });
  }
  const full = [...cells].filter(([, at]) => at.parts.length);
  kept = full.map(([, at]) => at);
  clusterTone = config.look.clusterTone;
  const made: PlantsMade = {
    sheet: paintSheet(config.sheet),
    species,
    cells: full.map(([key, at]) => ({ tall: key.endsWith('1'), sphere: at.sphere(), steps: at.steps() })),
  };
  const buffers = new Set<Transferable>();
  for (const level of made.sheet) buffers.add(level.data.buffer);
  for (const { variants } of species) {
    for (const { near, plants: list } of variants) {
      for (const buffer of buffersOf(near)) buffers.add(buffer);
      buffers.add(list.buffer);
    }
  }
  scope.postMessage(made, [...buffers]);
};
