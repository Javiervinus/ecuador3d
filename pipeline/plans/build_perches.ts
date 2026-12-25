/**
 * Ramas bajas del Parque Seminario donde cabe una iguana: pipeline/plans/planting/seminario-ramas.json.
 *
 *   npx esbuild pipeline/plans/build_perches.ts --bundle --platform=node --format=esm | node --input-type=module -
 *
 * Arma cada árbol como lo hace el juego (world/grounds/plants/) y busca tramos casi acostados, gruesos y a la vista.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildSpecies, sizeOf } from '../../src/world/grounds/plants/build';
import { REACH, WOOD, type PlantsConfig } from '../../src/world/grounds/plants/format';
import { hash } from '../../src/world/grounds/plants/random';

const config = JSON.parse(readFileSync('config/plants.json', 'utf8')) as PlantsConfig;
const { plants } = JSON.parse(readFileSync('config/grounds/plants/seminario.json', 'utf8')) as { plants: Record<string, number[][]> };
/** Cuántas, y a qué altura del suelo se ven bien (m). */
const COUNT = 12;
const [LOW, HIGH] = [2.4, 5.6];
/** Alto del jardín sobre el terreno (m). */
const GARDEN = 0.2;

const found: { at: number[]; score: number }[] = [];
for (const id of ['saman', 'ficus', 'almendro', 'ceibo']) {
  const kind = config.species[id];
  const kits = Array.from({ length: Math.max(kind.variants ?? 1, 1) }, (_, v) => buildSpecies(config, kind, v, false));
  const { radius, top } = sizeOf(kind, kits[0]);
  for (const [x, z, degrees, width, height] of plants[id] ?? []) {
    const seed = Math.floor(hash(Math.round(x * 10) + Math.round(z * 10) * 65537) * 4096);
    const size = width / 10 / (2 * radius);
    const extra = height ? Math.max(height / 10 / size - top, -top * 0.45) : 0;
    const kit = kits[seed % kits.length];
    const turn = (degrees * Math.PI) / 180;
    const point = (v: number): number[] => {
      const [px, py, pz] = [0, 1, 2].map((k) => kit.position[v * 3 + k] * size);
      return [x + px * Math.cos(turn) + pz * Math.sin(turn), GARDEN - (kind.sink ?? 0) + py + (kit.offset[v * 4 + 3] / 32767) * extra * size, z - px * Math.sin(turn) + pz * Math.cos(turn)];
    };
    const thick = (v: number): number => (Math.hypot(...[0, 1, 2].map((k) => kit.offset[v * 4 + k])) / 32767) * REACH * size;
    for (let k = 0; k < kit.index.length; k += 6) {
      const [low, high] = [kit.index[k], kit.index[k + 1]];
      if (kit.bytes[low * 16 + 7] !== WOOD || kit.bytes[low * 16 + 6] || kit.bytes[high * 16 + 6]) continue;
      const [a, b] = [point(low), point(high)];
      const flat = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const slope = Math.atan2(b[1] - a[1], flat);
      const r = (thick(low) + thick(high)) / 2;
      const y = (a[1] + b[1]) / 2;
      if (flat < 0.6 || Math.abs(slope) > 0.75 || r < 0.07 || y < LOW || y > HIGH) continue;
      found.push({ at: [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2, y + r * Math.cos(slope), (Math.atan2(b[2] - a[2], b[0] - a[0]) * 180) / Math.PI, (slope * 180) / Math.PI], score: y + Math.abs(slope) * 2 - r * 3 });
    }
  }
}
found.sort((a, b) => a.score - b.score);
const kept: number[][] = [];
for (const { at } of found) if (kept.length < COUNT && kept.every((k) => Math.hypot(k[0] - at[0], k[1] - at[1]) > 6)) kept.push(at);
const rows = kept.map(([x, z, y, turn, pitch]) => `    ${JSON.stringify([+x.toFixed(2), +z.toFixed(2), +y.toFixed(2), Math.round(turn), Math.round(pitch)])}`);
writeFileSync('pipeline/plans/planting/seminario-ramas.json', `{\n  "note": "Ramas bajas donde cabe una iguana: x, z, alto sobre el terreno, giro y cuánto sube la rama (grados). Las encuentra build_perches.ts.",\n  "at": [\n${rows.join(',\n')}\n  ]\n}\n`);
console.log(found.length, 'tramos |', kept.length, 'ramas');
