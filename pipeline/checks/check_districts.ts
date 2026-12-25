/**
 * Revisa los estilos por barrio (config/districts/) con todos los edificios de public/world:
 *
 *   npm run check:districts -- [medidas.json]
 *
 * Valida la config y las zonas, cuenta edificios por barrio, estilo y base (medido o supuesto), dice
 * cuáles quedaron en el estilo de reserva y compara los colores obtenidos con los medidos: los de la
 * config o, si se da el archivo de medidas, los del archivo. Termina con error si algo no calza.
 */
import { readFile, readdir } from 'node:fs/promises';
import { runnerImport } from 'vite';
import type { DistrictStyle } from '../../src/formats/districts';
import type { Zone } from '../../src/world/relief/districts';

type Districts = typeof import('../../src/world/relief/districts');

const ROOT = new URL('../../', import.meta.url);
const WORLD = new URL('public/world/', ROOT);
/** Diferencia máxima, en puntos, entre un color medido y el obtenido. */
const TOLERANCE = 3;
/** Edificios de menos con que un barrio ya no dice nada de sus colores. */
const MIN_SAMPLE = 500;
/** Y con menos de estos, lo que está mal es su zona. */
const MIN_BUILDINGS = 100;
const FINISHES = ['plaster', 'cement', 'grooves', 'tile', 'block', 'brick', 'stone', 'sheet'];

const json = async <T>(url: URL | string): Promise<T> => JSON.parse(await readFile(url, 'utf8')) as T;
const problems: string[] = [];
const expect = (ok: boolean, problem: string): void => void (ok || problems.push(problem));
const percent = (part: number, total: number): string => `${((100 * part) / Math.max(1, total)).toFixed(1).padStart(5)} %`;
const add = <K>(counts: Map<K, number>, key: K, n = 1): void => void counts.set(key, (counts.get(key) ?? 0) + n);
const ranked = <K>(counts: Map<K, number>): [K, number][] => [...counts].sort((a, b) => b[1] - a[1]);

const { module: districts } = await runnerImport<Districts>(new URL('src/world/relief/districts.ts', ROOT).pathname, {
  configFile: false,
  logLevel: 'error',
});
const { module: files } = await runnerImport<typeof import('../../src/world/districtFiles')>(new URL('src/world/districtFiles.ts', ROOT).pathname, { configFile: false, logLevel: 'error' });
const { districts: config, fronts } = files;
const buildingsConfig = await json<typeof import('../../config/buildings.json')>(new URL('config/buildings.json', ROOT));
const { zones } = await json<{ zones: Zone[] }>(new URL('zones.json', WORLD));
const entries = config.areas;
const setup = districts.districtSetup(config, fronts, zones);

checkZones();
for (const [id, style] of Object.entries(setup.styles)) checkStyle(id, style);
expect(setup.fallback in setup.styles, `el estilo de reserva "${setup.fallback}" no existe`);
const palette = buildingsConfig.zones.find((z) => z.name === 'Las Peñas')?.palette ?? [];
expect(palette.join() === setup.styles.penas.walls.map((w) => w.color).join(), 'los colores de Las Peñas no son los de config/buildings.json → zones');

// Un edificio es [y0, y1, semilla, anillo…]: el worker lo ubica por el promedio de los vértices de su huella.
const buildings: { x: number; z: number; seed: number }[] = [];
for (const file of await readdir(new URL('buildings/', WORLD))) {
  const chunk = await json<{ b: [number, number, number, number[]][] }>(new URL(`buildings/${file}`, WORLD));
  for (const [, , seed, ring] of chunk.b) {
    let x = 0;
    let z = 0;
    for (let k = 0; k < ring.length; k += 2) {
      x += ring[k];
      z += ring[k + 1];
    }
    buildings.push({ x: x / (ring.length / 2), z: z / (ring.length / 2), seed });
  }
}

const find = districts.districtFinder(setup);
const locate = districts.districtFinder({ ...setup, blend: 0 });
const started = performance.now();
const picks = buildings.map((b) => find(b.x, b.z, b.seed));
const micros = ((performance.now() - started) * 1000) / buildings.length;

const basisOf = new Map(entries.map((e) => [e.name, e.basis]));
const styles = new Map<string, number>();
const bases = new Map<string, number>();
const places = new Map<string, number>();
const lost = new Map<string, number>();
const tones = new Map<string, Map<number, number>>();
let moved = 0;
buildings.forEach((b, k) => {
  const pick = picks[k];
  const home = locate(b.x, b.z, b.seed);
  add(styles, pick.id);
  if (home.id !== pick.id) moved++;
  if (home.area < 0) add(lost, `${Math.round(b.x / 1000)}, ${Math.round(b.z / 1000)}`);
  const name = home.area < 0 ? 'sin zona' : setup.areas[home.area].name;
  add(places, name);
  add(bases, basisOf.get(name) ?? 'fallback');
  if (pick.area < 0 || basisOf.get(setup.areas[pick.area].name) !== 'measured') return;
  let counts = tones.get(pick.id);
  if (!counts) tones.set(pick.id, (counts = new Map()));
  add(counts, pick.tone);
});

const total = buildings.length;
console.log(`${total} edificios · ${micros.toFixed(2)} µs cada uno · ${percent(moved, total).trim()} toma el estilo del barrio vecino\n`);
console.log('Por estilo');
for (const [id, n] of ranked(styles)) console.log(`  ${id.padEnd(10)} ${String(n).padStart(7)} ${percent(n, total)}`);
/** Lo que un barrio puede traer y no trae no falla: se dice qué vale ahí. */
const optional: [table: object, instead: string][] = [
  [files.streetLooks, 'calles sin baldosas, cebras ni rombos'],
  [files.clutterShares, 'nada puesto en sus veredas'],
  [files.wires, 'los cables de toda la ciudad'],
  [files.vendors, 'los vendedores de toda la ciudad'],
  [files.posters, 'los afiches de toda la ciudad'],
];
console.log('\nLo que un barrio no dice');
for (const id of Object.keys(config.styles)) {
  const instead = optional.flatMap(([table, text]) => (id in table ? [] : [text]));
  if (instead.length) console.log(`  ${id}: ${instead.join(', ')}`);
}
console.log('\nPor base');
for (const [id, n] of ranked(bases)) console.log(`  ${id.padEnd(10)} ${String(n).padStart(7)} ${percent(n, total)}`);
const without = [...lost.values()].reduce((sum, n) => sum + n, 0);
console.log(`\nSin zona cerca (estilo de reserva): ${without}`);
for (const [cell, n] of ranked(lost).slice(0, 12)) console.log(`  cerca de (${cell}) km: ${n}`);

// Los medidos primero y, dentro de cada base, de más a menos edificios.
console.log('\n| Barrio | Estilo | Base | Por qué | Edificios |\n|---|---|---|---|---:|');
for (const e of [...entries].sort((a, b) => b.basis.localeCompare(a.basis) || (places.get(b.name) ?? 0) - (places.get(a.name) ?? 0))) {
  const n = places.get(e.name) ?? 0;
  expect(n > 0, `ningún edificio en "${e.name}"`);
  const style = config.styles[e.style].name;
  console.log(`| ${e.name} | ${style} | ${e.basis === 'measured' ? 'medido' : 'supuesto'} | ${e.why ?? 'Contado en fotos de la calle.'} | ${n.toLocaleString('es-EC')} |`);
}

interface Measures {
  zonas: Record<string, { color_principal: { familias: { familia: string; prob: number }[] } }>;
}
const measures = process.argv[2] ? await json<Measures>(process.argv[2]) : null;
console.log(`\nColores: medido → obtenido (puntos; ${measures ? process.argv[2] : 'config/districts/'})`);
for (const [id, counts] of tones) {
  const { walls } = setup.styles[id];
  const sample = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const weight = walls.reduce((sum, w) => sum + w.weight, 0);
  // Las Peñas no usa los colores medidos: se compara con su paleta, color por color.
  const family = (k: number): string => walls[k].family ?? walls[k].color;
  const wanted = new Map<string, number>();
  const own = walls.every((w) => w.family !== undefined) ? measures?.zonas[id].color_principal.familias : undefined;
  if (own) for (const f of own) add(wanted, f.familia, 100 * f.prob);
  else walls.forEach((w, k) => add(wanted, family(k), (100 * w.weight) / weight));
  const got = new Map<string, number>();
  for (const [k, n] of counts) add(got, family(k), (100 * n) / sample);
  const worst = Math.max(...[...new Set([...wanted.keys(), ...got.keys()])].map((f) => Math.abs((wanted.get(f) ?? 0) - (got.get(f) ?? 0))));
  console.log(`  ${id} (${sample} edificios, peor diferencia ${worst.toFixed(1)})`);
  console.log(`    ${ranked(wanted).map(([f, w]) => `${f} ${w.toFixed(1)} → ${(got.get(f) ?? 0).toFixed(1)}`).join(' · ')}`);
  expect(sample >= MIN_BUILDINGS, `${id}: casi no tiene edificios (${sample})`);
  expect(sample < MIN_SAMPLE || worst <= TOLERANCE, `${id}: un color se aleja ${worst.toFixed(1)} puntos de lo medido`);
}

if (problems.length) {
  console.error(`\n${problems.length} problemas:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('\nTodo calza.');

/** Cada zona nombrada existe y está en una sola entrada; lo supuesto dice por qué y lo dibujado, su fuente. */
function checkZones(): void {
  const owner = new Map<Zone, string>();
  for (const e of entries) {
    expect(e.style in setup.styles, `"${e.name}" usa el estilo "${e.style}", que no existe`);
    expect(e.basis === 'measured' || Boolean(e.why), `"${e.name}" es supuesto y no dice por qué`);
    for (const p of e.polygons ?? []) {
      expect(p.ring.length >= 6 && p.ring.length % 2 === 0 && Boolean(p.source), `"${e.name}": límite a mano mal hecho o sin fuente`);
    }
    for (const ref of e.zones ?? []) {
      const found = districts.zonesOf(ref, zones);
      expect(found.length > 0, `"${e.name}": zones.json no tiene ${JSON.stringify(ref)}`);
      for (const zone of found) {
        expect(!owner.has(zone), `${zone.kind} ${zone.name} está en "${owner.get(zone)}" y en "${e.name}"`);
        owner.set(zone, e.name);
      }
    }
  }
}

function checkStyle(id: string, s: DistrictStyle): void {
  const at = (field: string, ok: boolean): void => expect(ok, `styles.${id}.${field} está mal`);
  const range = (field: string, r: number[]): void => at(field, r.length === 2 && r[0] >= 0 && r[0] <= r[1]);
  const share = (field: string, p: number): void => at(field, p >= 0 && p <= 1);
  const weights = (field: string, list: Partial<Record<string, number>>, keys: string[]): void => {
    const values = Object.values(list) as number[];
    at(field, Object.keys(list).every((k) => keys.includes(k)) && values.every((w) => w >= 0) && Math.abs(values.reduce((a, b) => a + b, 0) - 1) < 0.02);
  };
  for (const field of ['walls', 'trims', 'plinths'] as const) {
    at(field, s[field].length > 0 && s[field].every((c) => /^#[0-9a-f]{6}$/.test(c.color) && c.weight > 0));
  }
  for (const field of ['trimmed', 'plinth', 'eyebrow', 'ledge', 'ac', 'awning', 'overhang', 'garage'] as const) share(field, s[field]);
  range('storey', s.storey);
  range('wear', s.wear);
  weights('finish', s.finish, FINISHES);
  weights('side', s.side, FINISHES);
  weights('roof', s.roof, ['parapet', 'eave', 'zinc', 'tile']);
  at('balcony', Math.abs(s.balcony.none + s.balcony.out + s.balcony.sunk - 1) < 0.02);
  range('balcony.share', s.balcony.share);
  weights('balcony.rail', s.balcony.rail, ['solid', 'bars', 'balusters', 'glass']);
  for (const field of ['width', 'height', 'share'] as const) range(`window.${field}`, s.window[field]);
  weights('window.kind', s.window.kind, ['sliding', 'fixed', 'louvre', 'wood']);
  share('guards.probability', s.guards.probability);
  weights('guards.where', s.guards.where, ['ground', 'all', 'upper']);
  range('guards.share', s.guards.share);
  share('arcade.probability', s.arcade.probability + s.overhang);
  range('arcade.height', s.arcade.height);
  range('arcade.bay', s.arcade.bay);
  share('front', s.front.wall + s.front.fence + s.front.both + s.front.open);
  range('front.height', s.front.height);
  range('front.setback', s.front.setback);
  weights('blocks', s.blocks, buildingsConfig.relief.styles.map((b) => b.id));
}
