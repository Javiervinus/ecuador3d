/**
 * Lo que crece en las laderas de las bocas de los túneles (config/tunnels.json → banks):
 * config/grounds/plants/tuneles.json. Se corre otra vez si cambian el trazado o las laderas:
 *   npx esbuild pipeline/plans/plant_tunnels.ts --bundle --platform=node --format=esm --outfile=/tmp/plant_tunnels.mjs && node /tmp/plant_tunnels.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import config from '../../config/tunnels.json';
import species from '../../config/plants.json';
import { buildSpecies, sizeOf } from '../../src/world/grounds/plants/build';
import { type PlantsConfig, REACH } from '../../src/world/grounds/plants/format';
import { Bore, type TunnelConfig, type TunnelInfo } from '../../src/world/tunnels/bore';
import { GroundZone } from '../../src/world/grounds/grounds';
import { Heightmap } from '../../src/world/heightmap';

const WORLD = 'public/world/';
const { heightmap: m } = JSON.parse(readFileSync(`${WORLD}manifest.json`, 'utf8'));
const raw = gunzipSync(readFileSync(WORLD + m.url));
const rows = new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
// Cada fila guarda diferencias.
for (let r = 0; r < m.height; r++) for (let c = 1; c < m.width; c++) rows[r * m.width + c] += rows[r * m.width + c - 1];
const heightmap = new Heightmap(m, rows, m.scale, m.offset);

let seed = 7;
const random = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const between = (a: number, b: number): number => a + (b - a) * random();

const { mix, fill, trees, spacing, gap } = config.bank.plants;
const plants: Record<string, number[][]> = {};
const bores = (config.list as unknown as TunnelInfo[]).filter((it) => it.banks).map((it) => new Bore(it, config as unknown as TunnelConfig, heightmap));
const zones = bores.map((bore) => new GroundZone(bore.info.id, bore.zone(), true));
/** El piso sobre el que el juego apoya la planta. */
const under = (x: number, z: number): number => {
  for (const zone of zones) {
    const floor = zone.at(x, z);
    if (floor) return floor.y(x, z);
  }
  return heightmap.relief(x, z);
};
/** Las hojas de verdad de cada especie, para saber hasta dónde llega una mata. */
const kits = new Map<string, { tips: number[][][]; radius: number; top: number; sink: number }>();
const kitOf = (name: string) => {
  let kit = kits.get(name);
  if (!kit) {
    const all = species as unknown as PlantsConfig;
    const kind = all.species[name];
    const built = Array.from({ length: Math.max(kind.variants ?? 1, 1) }, (_, v) => buildSpecies(all, kind, v, false));
    const tips = built.map((b) => Array.from({ length: b.count }, (_, v) => [0, 1, 2].map((k) => b.position[v * 3 + k] + (b.offset[v * 4 + k] / 32767) * REACH)));
    kits.set(name, (kit = { tips, ...sizeOf(kind, built[0]), sink: kind.sink ?? 0 }));
  }
  return kit;
};
/** Si alguna hoja entra en el paso: el hueco del arco con su marco, y la calzada y la vereda de la rampa. */
const blocks = (name: string, x: number, z: number, y: number, degrees: number, width: number): boolean => {
  const { tips, radius, sink } = kitOf(name);
  const size = width / 10 / (2 * radius);
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return tips.some((list) =>
    list.some(([px, py, pz]) => {
      const [ax, ay, az] = [x + (px * cos + pz * sin) * size, y - sink + py * size, z + (pz * cos - px * sin) * size];
      return bores.some((bore) => {
        const { line, length } = bore;
        const { half } = bore.cfg.section;
        if (!line.project(ax, az)) return false;
        const { s, side } = line.at;
        const end = Math.min(length, Math.max(0, s));
        const h = ay - bore.middle(s);
        if (s < line.start || s > line.end || h < 0 || Math.abs(side) > half) return false;
        // Junto al arco cuenta su curva; en la rampa, todo lo que queda sobre la vereda.
        return Math.abs(s - end) < 1.5 ? h < bore.clear(end, side) + 0.15 : Math.abs(side) < half - 0.2 && h < bore.roof(end) - bore.middle(end);
      });
    }),
  );
};
const taken: number[][] = [];
let skipped = 0;
/** Una mata en (x, z) a la altura `y`, si no queda encima de otra ni estorba el paso: prueba con otras y, si puede (`climb`), más arriba. */
const plant = (px: number, pz: number, y: number, from: readonly (readonly (string | number)[])[] = mix, room = gap, climb = 0): void => {
  const [x, z] = [+px.toFixed(1), +pz.toFixed(1)];
  if (taken.some(([a, b, c, r]) => Math.hypot(a - x, b - z, c - y) < Math.min(r, room))) return;
  for (let k = 0; k < 8; k++) {
    let r = random() * from.reduce((sum, [, share]) => sum + (share as number), 0);
    const [name, , w0, w1, h0 = 0, h1 = 0] = from.find(([, share]) => (r -= share as number) <= 0) ?? from[0];
    const lift = Math.round((y + (climb * k) / 8 - under(x, z)) * 100);
    const up = under(x, z) + (Math.abs(lift) > 4 ? lift / 100 : 0);
    const [degrees, width] = [Math.floor(random() * 360), Math.round(between(w0 as number, w1 as number) * 10)];
    if (blocks(name as string, x, z, up, degrees, width)) continue;
    taken.push([x, z, up, room]);
    (plants[name as string] ??= []).push([x, z, degrees, width, Math.round(between(h0 as number, h1 as number) * 10), ...(Math.abs(lift) > 4 ? [lift] : [])]);
    return;
  }
  skipped++;
};

for (const bore of bores) {
  const { line, length, wide } = bore;
  const { face, wing, ease } = config.bank;
  for (const [end, d] of [[0, -1], [length, 1]] as const) {
    const base = bore.middle(end);
    const hill = (side: number): number => {
      const p = line.point(end, side);
      return heightmap.relief(p.x, p.z);
    };
    // Las laderas: primero los árboles, arriba y lejos de la calzada; después las matas, y hierba en los claros.
    const reach = bore.info.banks![end ? 1 : 0][2] + ease;
    const slope = (every: number, visit: (s: number, e: number, w: number) => void): void => {
      for (let q = face + 0.4; q < reach; q += every) {
        const s = end + d * q;
        if (s < line.start || s > line.end) break;
        for (const e of [-1, 1]) visit(s, e, bore.bank(s, e));
      }
    };
    slope(spacing, (s, e, w) => {
      if (w <= trees.from || random() >= trees.share) return;
      const p = line.point(s, e * (wide + w * between(0.75, 1)));
      plant(p.x, p.z, under(p.x, p.z) - 0.1, trees.mix, trees.room);
    });
    for (const [every, from, room, lift] of [[spacing, mix, gap, -0.1], [fill.spacing, fill.mix, fill.gap, fill.lift]] as const) {
      slope(every, (s, e, w) => {
        // Medido sobre la ladera, un paso en planta es bastante más largo.
        for (let u = 0.4; u < w + 0.6; u += every / Math.hypot(1, config.bank.slope)) {
          const p = line.point(s + between(-0.4, 0.4), e * (wide + Math.max(0.3, u + between(-0.3, 0.3))));
          plant(p.x, p.z, under(p.x, p.z) + lift, from, room);
        }
      });
    }
    // La cara empinada a los lados del arco, y la de encima si ahí llega el cerro.
    const near = end + d * 0.001;
    for (const e of [-1, 1]) {
      const w = bore.bank(near, e);
      for (let u = 0.2; u < w; u += spacing * 0.8) {
        const foot = u < wing.width ? base + wing.height[0] + ((wing.height[1] - wing.height[0]) * u) / wing.width : bore.bankTop(end + d * face, e, u);
        const top = hill(e * (wide + u));
        for (let y = foot + 0.1; y < top; y += spacing * 0.8) {
          const p = line.point(end + d * (face * (1 - (y - foot) / (top - foot)) + 0.1), e * (wide + u));
          plant(p.x, p.z, y - 0.3);
        }
      }
    }
    if (end ? bore.to < length - 1 : bore.from > 1) continue;
    for (let side = -wide; side <= wide; side += spacing * 0.8) {
      const p = line.point(end + d * 0.25, side);
      for (let y = bore.roof(end) + 0.25; y < hill(side) + 0.2; y += spacing * 0.7) plant(p.x, p.z, y - 0.3, mix, gap, 1.2);
      for (const back of [0.6, 1.9, 3.2]) {
        const b = line.point(end - d * back, side + between(-0.4, 0.4));
        plant(b.x, b.z, heightmap.relief(b.x, b.z) - 0.1);
      }
    }
  }
}
/**
 * En la ladera, el lado de abajo de una mata queda en el aire: cada una baja hasta que su pie toca el suelo por todos
 * lados, sin enterrar más de `seat.bury` de su alto. El pasto alto (`seat.swap`), que por abajo es un corte recto, solo
 * se queda donde así no se le ve; en lo demás va una mata que cuelga, como las de la foto.
 */
const { seat } = config.bank.plants;
/** Cuánto hay de aire (m) bajo el punto más levantado del pie. */
const hover = (name: string, x: number, z: number, y: number, degrees: number, width: number): number => {
  const { tips, radius, top, sink } = kitOf(name);
  const size = width / 10 / (2 * radius);
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  let air = -Infinity;
  for (const list of tips)
    for (const [px, py, pz] of list) {
      if (py > top * seat.foot) continue;
      const [ax, az] = [x + (px * cos + pz * sin) * size, z + (pz * cos - px * sin) * size];
      // Lo que asoma sobre el muro de la rampa cuelga de él.
      if (bores.some((bore) => bore.line.project(ax, az) && Math.abs(bore.line.at.side) < bore.wide)) continue;
      air = Math.max(air, y - sink + py * size - under(ax, az));
    }
  return air;
};
const seated = { lowered: 0, swapped: 0, gone: 0 };
const settle = (name: string, row: number[]): { row: number[]; hangs: boolean } => {
  const [x, z, degrees, width, height, lift = 0] = row;
  const { radius, top } = kitOf(name);
  const air = hover(name, x, z, under(x, z) + lift / 100, degrees, width) - seat.air;
  if (air <= 0) return { row, hangs: false };
  const most = (seat.bury * top * width) / 10 / (2 * radius);
  seated.lowered++;
  return { row: [x, z, degrees, width, height, Math.round(lift - Math.min(air, most) * 100)], hangs: air > most };
};
const swaps = seat.swap as Record<string, (string | number)[][]>;
for (const name of Object.keys(plants).sort((a, b) => +!!swaps[a] - +!!swaps[b])) {
  if (trees.mix.some(([tree]) => tree === name)) continue;
  plants[name] = plants[name].flatMap((row, k) => {
    // Las de la cara empinada junto al arco no se apoyan en el suelo de su sitio.
    if (Math.abs(row[5] ?? 0) > seat.face * 100) return [row];
    const placed = settle(name, row);
    if (!placed.hangs || !swaps[name]) return [placed.row];
    const [other, w0, w1] = swaps[name][k % swaps[name].length] as [string, number, number];
    const [x, z, degrees] = row;
    const leafy = settle(other, [x, z, degrees, Math.round((w0 + ((w1 - w0) * (degrees % 10)) / 9) * 10), 0, row[5] ?? 0]).row;
    if (blocks(other, x, z, under(x, z) + (leafy[5] ?? 0) / 100, degrees, leafy[3])) return (seated.gone++, []);
    seated.swapped++;
    (plants[other] ??= []).push(leafy);
    return [];
  });
}
const names = Object.keys(plants).sort();
const wrong = names.flatMap((n) => plants[n].filter(([x, z, degrees, width, , lift = 0]) => blocks(n, x, z, under(x, z) + lift / 100, degrees, width)));
writeFileSync('config/grounds/plants/tuneles.json', `{\n  "plants": {\n${names.map((n) => `    "${n}": ${JSON.stringify(plants[n])}`).join(',\n')}\n  }\n}\n`);
console.log(names.map((n) => `${n} ${plants[n].length}`).join(', '), `; sin sitio ${skipped}; en el paso ${wrong.length}; hundidas ${seated.lowered}, cambiadas ${seated.swapped}, quitadas ${seated.gone}`);
