import * as THREE from 'three/webgpu';
import type { GeoFrame } from '../../core/geo';
import type { GameConfig } from '../../core/types';
import type { SignFace } from '../../render/signAtlas';
import type { Church } from '../church';
import type { VictoryColumn } from '../column';
import { type Crossing, FOOTBRIDGE, type FootbridgeFile } from '../footbridge';
import type { Heightmap } from '../heightmap';
import { medianLights } from '../medians';
import { type Park, parkLights } from '../park';
import { PAVILION } from '../pavilion';
import type { PavilionFile, Point } from '../pavilionFormat';
import type { Place, PlaceType } from '../placeKit';
import { type Street, streetFile } from '../street';
import { lampLights, layoutFurniture } from '../streetFurniture';
import type { LanternLights } from '../streetLamps';
import { type MonumentConfig, fileOf, placesOf, typeOf } from './list';
import { inPolygon } from './shapes';

type MonumentsConfig = GameConfig['monuments'];

/** Un despeje de una calle o un lugar modelado (contorno x, z intercalado) con su caja. */
interface ClearArea {
  ring: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Todos los despejes y la caja que los contiene (lo de afuera se descarta con una sola prueba). */
interface ClearSet {
  areas: ClearArea[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Los letreros de los edificios de todas las calles modeladas y de los lugares de config/sites/ (para armar el atlas). */
export function signFaces(cfg: MonumentsConfig): SignFace[] {
  return placesOf(cfg).flatMap((m) => {
    if (m.type === 'street') return streetFile((m as Street).file).blocks.flatMap((b) => b.buildings.flatMap((bd) => bd.signs ?? []));
    const type = typeOf(m);
    return type ? type.signs(fileOf(m as Place, type)) : [];
  });
}

/** Círculos (marco local) donde los monumentos reemplazan a los edificios de los datos. */
export function exclusions(cfg: MonumentsConfig, geo: GeoFrame): { x: number; z: number; radius: number }[] {
  return placesOf(cfg)
    .filter((m) => m.exclude > 0)
    .map((m) => ({ ...geo.toLocal(m.lat, m.lon), radius: m.exclude }));
}

/**
 * Polígonos (marco local del mundo) donde las calles y los lugares modelados reemplazan a los
 * edificios, árboles y postes de los datos (config/streets → clear y el `clear` de cada ícono que
 * lo trae). No hace falta armar los monumentos para saberlo: el alumbrado lo pide antes.
 */
export function clearings(cfg: MonumentsConfig, geo: GeoFrame): { x: number; z: number }[][] {
  const out: { x: number; z: number }[][] = [];
  for (const m of placesOf(cfg)) {
    const type = typeOf(m);
    const polys =
      m.type === 'street'
        ? streetFile((m as Street).file).clear
        : type
          ? type.clear(fileOf(m as Place, type))
          : 'clear' in m
            ? (m as Church | VictoryColumn | Park).clear
            : [];
    const at = geo.toLocal(m.lat, m.lon);
    const r = Math.PI / 2 - THREE.MathUtils.degToRad(m.headingDeg ?? 0);
    const c = Math.cos(r);
    const s = Math.sin(r);
    for (const poly of polys) out.push(poly.map(([lx, lz]) => ({ x: at.x + lx * c + lz * s, z: at.z - lx * s + lz * c })));
  }
  return out;
}

/**
 * Cada puente de los datos que una pasarela modelada reemplaza (world/footbridge.ts): un punto (x, z) de su eje, y
 * cuánto hay que correrlo para caer en el de la modelada (la aérea no siempre está donde el mapa).
 */
export function footbridges(cfg: MonumentsConfig, geo: GeoFrame): Crossing[] {
  return placesOf(cfg)
    .filter((m) => m.type === 'footbridge')
    .map((m) => {
      const { replaces } = fileOf(m as Place, FOOTBRIDGE as PlaceType<unknown>) as FootbridgeFile;
      const at = geo.toLocal(m.lat, m.lon);
      const h = THREE.MathUtils.degToRad(m.headingDeg ?? 0);
      const off = (at.x - replaces[0]) * Math.cos(h) + (at.z - replaces[1]) * Math.sin(h);
      return { at: replaces, shift: [off * Math.cos(h), off * Math.sin(h)] };
    });
}

/** Lo que los lugares dibujan en vez de los puentes de los datos: un punto de cada puente peatonal (`replaces`), el pie de cada poste de luz (`posts`) y dónde quedan sin borde (`opens`). */
export function fromBridges(cfg: MonumentsConfig): { decks: Point[]; posts: number[][]; opens: Point[][] } {
  const files = (cfg.list as readonly MonumentConfig[]).filter((m) => m.type === 'pavilion').map((m) => fileOf(m as Place, PAVILION as PlaceType<unknown>) as PavilionFile);
  return { decks: files.flatMap((f) => f.replaces ?? []), posts: files.flatMap((f) => f.posts ?? []), opens: files.flatMap((f) => f.opens ?? []) };
}

/**
 * Linternas de los faroles de las calles modeladas (config/streets → furniture), para el
 * alumbrado: como el despeje, se pide antes de armar los monumentos.
 */
export function lanterns(cfg: MonumentsConfig, geo: GeoFrame, heightmap: Heightmap): LanternLights {
  const lights: { x: number; z: number; y: number; h: number; arm: number; power: number; led: boolean }[] = [];
  for (const m of placesOf(cfg)) {
    const type = typeOf(m);
    if (m.type !== 'street' && m.type !== 'park' && !type) continue;
    const at = geo.toLocal(m.lat, m.lon);
    const r = Math.PI / 2 - THREE.MathUtils.degToRad(m.headingDeg ?? 0);
    const c = Math.cos(r);
    const s = Math.sin(r);
    const world = (lx: number, lz: number): { x: number; z: number } => ({ x: at.x + lx * c + lz * s, z: at.z - lx * s + lz * c });
    if (type) {
      // Las luces de un lugar de config/sites/: el pie sobre el terreno y el brazo hacia su lado.
      for (const l of type.lights(fileOf(m as Place, type))) {
        const w = world(l.x, l.z);
        lights.push({ x: w.x, z: w.z, y: heightmap.sample(w.x, w.z) + l.lift, h: l.h, arm: l.out - r, power: l.power, led: l.led });
      }
      continue;
    }
    if (m.type === 'park') {
      // Los faroles de globos alumbran alrededor (sin brazo que apunte): el ángulo es el del marco.
      const p = m as Park;
      for (const l of parkLights(p)) {
        const w = world(l.x, l.z);
        lights.push({ x: w.x, z: w.z, y: heightmap.sample(w.x, w.z) + p.ground.lift, h: l.h, arm: -r, power: p.light.power, led: p.light.led });
      }
      continue;
    }
    const file = streetFile((m as Street).file);
    const M = file.median;
    if (M && file.medians) {
      // Los postes de dos brazos del parterre: una luz por luminaria, hacia su calzada.
      for (const l of medianLights(M, file.medians)) {
        const w = world(l.x, l.z);
        lights.push({ x: w.x, z: w.z, y: heightmap.sample(w.x, w.z) + M.height, h: l.h, arm: l.out - r, power: M.lamps.light.power, led: M.lamps.light.led });
      }
    }
    const F = file.furniture;
    for (const lamp of layoutFurniture(F, file.blocks).lamps) {
      const foot = world(lamp.x, lamp.z);
      const y = heightmap.sample(foot.x, foot.z) + file.sidewalks.height;
      for (const l of lampLights(F, lamp)) {
        const w = world(l.x, l.z);
        lights.push({ x: w.x, z: w.z, y, h: l.h, arm: l.out - r, power: F.light.power, led: F.light.led });
      }
    }
  }
  return {
    count: lights.length,
    x: Float32Array.from(lights, (l) => l.x),
    z: Float32Array.from(lights, (l) => l.z),
    y: Float32Array.from(lights, (l) => l.y),
    h: Float32Array.from(lights, (l) => l.h),
    arm: Float32Array.from(lights, (l) => l.arm),
    power: Float32Array.from(lights, (l) => l.power),
    led: Uint8Array.from(lights, (l) => (l.led ? 1 : 0)),
  };
}

/** Los despejes con su caja, para consultar rápido. */
function clearAreasOf(cfg: MonumentsConfig, geo: GeoFrame): ClearSet {
  const areas = clearings(cfg, geo).map((poly) => ({
    ring: new Float32Array(poly.flatMap((p) => [p.x, p.z])),
    minX: Math.min(...poly.map((p) => p.x)),
    maxX: Math.max(...poly.map((p) => p.x)),
    minZ: Math.min(...poly.map((p) => p.z)),
    maxZ: Math.max(...poly.map((p) => p.z)),
  }));
  return {
    areas,
    minX: Math.min(...areas.map((a) => a.minX)),
    maxX: Math.max(...areas.map((a) => a.maxX)),
    minZ: Math.min(...areas.map((a) => a.minZ)),
    maxZ: Math.max(...areas.map((a) => a.maxZ)),
  };
}

/** ¿Cae (x, z) en un despeje? Sin armar los monumentos (para el alumbrado). */
export function clearedTest(cfg: MonumentsConfig, geo: GeoFrame): (x: number, z: number) => boolean {
  const areas = clearAreasOf(cfg, geo);
  return (x, z) => inAreas(areas, x, z);
}

function inAreas(set: ClearSet, x: number, z: number): boolean {
  if (x < set.minX || x > set.maxX || z < set.minZ || z > set.maxZ) return false;
  for (const c of set.areas) {
    if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
    if (inPolygon(c.ring, x, z)) return true;
  }
  return false;
}
