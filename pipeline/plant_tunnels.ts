/**
 * Lo que crece en las laderas de las bocas de los túneles (config/tunnels.json → banks):
 * config/grounds/plants/tuneles.json. Se corre otra vez si cambian el trazado o las laderas:
 *   npx esbuild pipeline/plant_tunnels.ts --bundle --platform=node --format=esm --outfile=/tmp/plant_tunnels.mjs && node /tmp/plant_tunnels.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import config from '../config/tunnels.json';
import { Bore, type TunnelConfig, type TunnelInfo } from '../src/world/tunnels/bore';
import { GroundZone } from '../src/world/grounds/grounds';
import { Heightmap } from '../src/world/heightmap';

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

const { mix, trees, spacing, gap } = config.bank.plants;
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
const taken: number[][] = [];
/** Una mata en (x, z) a la altura `y`, si no queda encima de otra. */
const plant = (x: number, z: number, y: number, from: readonly (readonly (string | number)[])[] = mix, room = gap): void => {
  if (taken.some(([a, b, c, r]) => Math.hypot(a - x, b - z, c - y) < Math.min(r, room))) return;
  let r = random() * from.reduce((sum, [, share]) => sum + (share as number), 0);
  const [name, , w0, w1, h0 = 0, h1 = 0] = from.find(([, share]) => (r -= share as number) <= 0) ?? from[0];
  taken.push([x, z, y, room]);
  const lift = Math.round((y - under(x, z)) * 100);
  (plants[name as string] ??= []).push([+x.toFixed(1), +z.toFixed(1), Math.floor(random() * 360), Math.round(between(w0 as number, w1 as number) * 10), Math.round(between(h0 as number, h1 as number) * 10), ...(Math.abs(lift) > 4 ? [lift] : [])]);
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
    // Las laderas; los árboles, arriba y lejos de la calzada.
    for (let q = face + 0.4; q < bore.info.banks![end ? 1 : 0][2] + ease; q += spacing) {
      const s = end + d * q;
      if (s < line.start || s > line.end) break;
      for (const e of [-1, 1]) {
        const w = bore.bank(s, e);
        for (let u = 0.7; u < w + 0.6; u += spacing) {
          const [cs, cu] = [s + between(-0.4, 0.4), u + between(-0.3, 0.3)];
          const p = line.point(cs, e * (wide + cu));
          plant(p.x, p.z, under(p.x, p.z) - 0.1);
        }
        if (w > trees.from && random() < trees.share) {
          const p = line.point(s, e * (wide + w * between(0.75, 1)));
          plant(p.x, p.z, under(p.x, p.z) - 0.1, trees.mix, trees.room);
        }
      }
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
      for (let y = bore.roof(end) + 0.25; y < hill(side) + 0.2; y += spacing * 0.7) plant(p.x, p.z, y - 0.3);
      for (const back of [0.6, 1.9, 3.2]) {
        const b = line.point(end - d * back, side + between(-0.4, 0.4));
        plant(b.x, b.z, heightmap.relief(b.x, b.z) - 0.1);
      }
    }
  }
}
const names = Object.keys(plants).sort();
writeFileSync('config/grounds/plants/tuneles.json', `{\n  "plants": {\n${names.map((n) => `    "${n}": ${JSON.stringify(plants[n])}`).join(',\n')}\n  }\n}\n`);
console.log(names.map((n) => `${n} ${plants[n].length}`).join(', '));
