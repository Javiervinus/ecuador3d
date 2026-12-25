import type config from '../../config/blocks.json';
import type { GeoFrame } from '../core/geo';
import { SHOP_FIELDS, SHOP_NAMED_FIELDS } from '../formats/buildings';
import type { FindDistrict } from './relief/districts';
import { edgeDistance, insideRing, lerp, rand, signedArea } from './rings';

/** Cómo se parte una manzana. */
export interface LotStyle {
  /** Frente de un lote a la calle (m), de menos a más. */
  front: number[];
  /** Con más fondo que esto (m) lleva dos hileras de lotes, de espaldas. */
  deep: number;
  /** Ningún lote queda con menos (m²). */
  minArea: number;
  /** Cuánto cambia el alto de un lote a otro (m). */
  step: number;
}

/**
 * Manzanas que los datos traen como una sola planta enorme: por el tamaño salían como galpones. Cada una se miró
 * en la foto aérea (config/blocks.json): las que son muchos edificios (`downtown`) o muchas casas (`homes`) juntas se
 * parten en lotes; las que son un solo edificio (`whole`: un colegio, una clínica) se quedan enteras.
 */
export interface CityBlocks {
  /** Un punto adentro de cada una (marco local) y cómo se parte (null: se queda entera). */
  places: { x: number; z: number; lots: LotStyle | null }[];
  /**
   * Las medianas son miles y no van en la lista: en los barrios de casas pegadas, un contorno bajo con muchas puntas
   * y rodeado de casas chicas (`near`) son varias casas. Las que en la foto aérea tienen un solo techo van en `whole`.
   */
  jagged: Omit<(typeof config)['jagged'], 'whole'>;
  homes: LotStyle;
  /** Un punto adentro de los galpones que miden menos que uno: en la foto aérea son un solo techo de zinc. */
  sheds: { x: number; z: number }[];
}

export function cityBlocks({ downtown, homes, whole, jagged, sheds }: typeof config, geo: GeoFrame): CityBlocks {
  const style = ({ front, deep, minArea, step }: LotStyle): LotStyle => ({ front, deep, minArea, step });
  const at = (list: number[][], lots: LotStyle | null): CityBlocks['places'] => list.map(([lat, lon]) => ({ ...geo.toLocal(lat, lon), lots }));
  const places = [...at(downtown.at, style(downtown)), ...at(homes.at, style(homes)), ...at([...whole.at, ...jagged.whole], null)];
  return { places, jagged, homes: style(homes), sheds: at(sheds.at, null) };
}

/** Suelo, alto, azar, contorno y patios: como llega cada edificio del tramo. */
type Building = [number, number, number, number[], ...number[][]];

const SALT = { back: 85, height: 86, cut: 300 } as const;
/** Ningún tramo llega más lejos (m) de su primer edificio. */
const REACH = 1000;

/** Un anillo partido por la recta n·p = at: los pedazos de antes y los de después, o null si no la cruza. */
function cut(ring: number[], nx: number, nz: number, at: number): [number[][], number[][]] | null {
  const path: number[][] = [];
  /** Cruces con la recta: lugar en `path`, posición a lo largo de ella y si va hacia adelante. */
  const crossings: { k: number; along: number; ahead: boolean }[] = [];
  for (let k = 0; k < ring.length; k += 2) {
    const m = (k + 2) % ring.length;
    const a = ring[k] * nx + ring[k + 1] * nz - at;
    const b = ring[m] * nx + ring[m + 1] * nz - at;
    path.push([ring[k], ring[k + 1]]);
    if (a < 0 === b < 0) continue;
    const [x, z] = [lerp(ring[k], ring[m], a / (a - b)), lerp(ring[k + 1], ring[m + 1], a / (a - b))];
    crossings.push({ k: path.length, along: x * nz - z * nx, ahead: a < 0 });
    path.push([x, z]);
  }
  if (!crossings.length) return null;
  // A lo largo de la recta, de a dos: entre uno y el siguiente está el edificio.
  const order = [...crossings].sort((a, b) => a.along - b.along);
  const next = new Map(order.map((c, i) => [c, order[i ^ 1]]));
  const atPath = new Map(crossings.map((c) => [c.k, c]));
  const parts: [number[][], number[][]] = [[], []];
  const done = new Set<(typeof crossings)[number]>();
  for (const first of crossings) {
    if (done.has(first)) continue;
    const part: number[] = [];
    let c = first;
    do {
      done.add(c);
      part.push(...path[c.k]);
      let k = (c.k + 1) % path.length;
      for (; !atPath.has(k); k = (k + 1) % path.length) part.push(...path[k]);
      part.push(...path[k]);
      c = next.get(atPath.get(k)!)!;
    } while (c !== first && !done.has(c));
    // Un contorno que se cruza a sí mismo no se puede partir así.
    if (c !== first) return null;
    parts[first.ahead ? 1 : 0].push(part);
  }
  return parts;
}

/** Lo que ocupa un anillo a lo largo de (nx, nz). */
function span(ring: number[], nx: number, nz: number): [number, number] {
  let [lo, hi] = [Infinity, -Infinity];
  for (let k = 0; k < ring.length; k += 2) {
    const at = ring[k] * nx + ring[k + 1] * nz;
    [lo, hi] = [Math.min(lo, at), Math.max(hi, at)];
  }
  return [lo, hi];
}

/** El promedio de las puntas de un anillo. */
function middle(ring: number[]): [number, number] {
  let [x, z] = [0, 0];
  for (let k = 0; k < ring.length; k += 2) [x, z] = [x + ring[k], z + ring[k + 1]];
  return [(2 * x) / ring.length, (2 * z) / ring.length];
}

/** Hacia dónde va una manzana: por donde van sus lados largos, y de las dos direcciones en escuadra, la más larga. */
function axisOf(ring: number[]): [number, number] {
  let [re, im] = [0, 0];
  for (let k = 0; k < ring.length; k += 2) {
    const m = (k + 2) % ring.length;
    const [dx, dz] = [ring[m] - ring[k], ring[m + 1] - ring[k + 1]];
    // Con el ángulo por cuatro, los lados en escuadra suman en vez de anularse.
    const angle = 4 * Math.atan2(dz, dx);
    const weight = dx * dx + dz * dz;
    re += weight * Math.cos(angle);
    im += weight * Math.sin(angle);
  }
  const angle = Math.atan2(im, re) / 4;
  const [tx, tz] = [Math.cos(angle), Math.sin(angle)];
  const [[a, b], [c, d]] = [span(ring, tx, tz), span(ring, -tz, tx)];
  return b - a >= d - c ? [tx, tz] : [-tz, tx];
}

/** Los lotes de una manzana. */
function lotsOf(ring: number[], seed: number, { front, deep, minArea }: LotStyle): number[][] {
  const [tx, tz] = axisOf(ring);
  const large = (parts: number[][]): boolean => parts.every((part) => Math.abs(signedArea(part)) >= minArea);
  const [near, far] = span(ring, -tz, tx);
  const rows = far - near > deep ? cut(ring, -tz, tx, lerp(near, far, 0.44 + rand(seed, SALT.back) * 0.12)) : null;
  return (rows && large(rows.flat()) ? rows.flat() : [ring]).flatMap((row, r) => {
    const lots: number[][] = [];
    const [from, to] = span(row, tx, tz);
    let rest = [row];
    let at = from;
    for (let k = 0; ; k++) {
      at += lerp(front[0], front[1], rand(seed, SALT.cut + r * 60 + k));
      if (at > to - front[0]) break;
      rest = rest.flatMap((part) => {
        const parts = cut(part, tx, tz, at);
        if (!parts || !large(parts.flat())) return [part];
        lots.push(...parts[0]);
        return parts[1];
      });
    }
    return [...lots, ...rest];
  });
}

/**
 * Parte en lotes las manzanas de este tramo. El primer lote queda en el lugar de la manzana y los demás van al
 * final de `raw`, así los índices de las otras listas siguen valiendo. Los negocios con letrero (`shops`) pasan
 * al lote más cercano. Anota en `taken` los lotes y devuelve la lista de negocios.
 */
export function splitBlocks(raw: Building[], shops: number[][], blocks: CityBlocks, taken: Set<number>, find: FindDistrict): number[][] {
  const out = shops.slice();
  const split = (b: number, style: LotStyle): void => {
    const [y0, y1, seed, ring] = raw[b];
    const lots = lotsOf(ring, seed, style);
    const ids = lots.map((lot, k) => {
      const own = k ? (seed + k * 7919) % 1000003 : seed;
      const building: Building = [y0, y1 + (rand(own, SALT.height) - 0.5) * style.step, own, lot];
      const id = k ? raw.push(building) - 1 : b;
      raw[id] = building;
      taken.add(id);
      return id;
    });
    const at = out.findIndex((entry) => entry[0] === b);
    if (at < 0) return;
    const entry = out[at];
    const entries = ids.map((id) => [id, ...entry.slice(1, SHOP_FIELDS)]);
    for (let k = SHOP_FIELDS; k < entry.length; k += SHOP_NAMED_FIELDS) {
      const away = lots.map((lot) => edgeDistance(lot, entry[k], entry[k + 1]));
      entries[away.indexOf(Math.min(...away))].push(...entry.slice(k, k + SHOP_NAMED_FIELDS));
    }
    out.splice(at, 1, ...entries);
  };
  const { corners, area, maxHeight, minRows, near } = blocks.jagged;
  const homes = raw.map(([, , , ring]) => ({ ring, size: Math.abs(signedArea(ring)) })).filter(({ size }) => size < near.maxArea).map(({ ring }) => middle(ring));
  const [ox, oz] = raw.length ? raw[0][3] : [0, 0];
  const count = raw.length;
  for (const place of blocks.places) {
    if (Math.hypot(place.x - ox, place.z - oz) > REACH) continue;
    const b = raw.findIndex((other) => insideRing(other[3], place.x, place.z));
    if (b < 0 || taken.has(b)) continue;
    // Sus patios, un hueco de pocos metros entre los techos, quedan adentro de los lotes.
    if (place.lots) split(b, place.lots);
    else taken.add(b);
  }
  for (let b = 0; b < count; b++) {
    const [y0, y1, seed, ring] = raw[b];
    if (ring.length < corners * 2 || taken.has(b) || raw[b].length > 4 || y1 - y0 > maxHeight) continue;
    const size = Math.abs(signedArea(ring));
    if (size < area[0] || size >= area[1] || find(ring[0], ring[1], seed).style.rows < minRows) continue;
    const [x, z] = middle(ring);
    const reach = Math.sqrt(size) / 2 + near.reach;
    if (homes.filter((home) => Math.hypot(home[0] - x, home[1] - z) <= reach).length >= near.homes) split(b, blocks.homes);
  }
  return out;
}
