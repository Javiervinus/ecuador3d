import * as THREE from 'three/webgpu';
import type { GeoFrame } from '../../core/geo';
import type { GameConfig } from '../../core/types';
import type { StopsFile } from '../busStops';
import { CATHEDRAL } from '../cathedral';
import { CHURCH } from '../church';
import { COLUMN } from '../column';
import { FERRIS_WHEEL } from '../ferrisWheel';
import { FOOTBRIDGE } from '../footbridge';
import { HEMICYCLE } from '../hemicycle';
import { HOUSE } from '../house';
import { LIGHTHOUSE } from '../lighthouse';
import { MALL } from '../mall';
import { PALACE } from '../palace';
import { PARK } from '../park';
import { PAVILION } from '../pavilion';
import { type Place, type PlaceType, placeFile } from '../placeKit';
import { QUARTER } from '../quarter';
import { SCATTER } from '../scatter';
import { STREET } from '../street';
import { TOWER } from '../tower';
import { URBANIZATION } from '../urbanization';
import type { Frame } from './physics';

type MonumentsConfig = GameConfig['monuments'];

/** Los tipos de lugar (world/placeKit.ts), por el nombre que llevan en config/game.json → monuments.list. */
const PLACE_TYPES: Record<string, PlaceType<unknown>> = { palace: PALACE, park: PARK, column: COLUMN, church: CHURCH, hemicycle: HEMICYCLE, lighthouse: LIGHTHOUSE, ferrisWheel: FERRIS_WHEEL, mall: MALL, tower: TOWER, urbanization: URBANIZATION, house: HOUSE, pavilion: PAVILION, quarter: QUARTER, cathedral: CATHEDRAL, scatter: SCATTER, footbridge: FOOTBRIDGE, street: STREET };

/** El tipo de un lugar. */
export function typeOf({ id, type }: Place): PlaceType<unknown> {
  if (!Object.hasOwn(PLACE_TYPES, type)) throw new Error(`Lugar de tipo desconocido en config/game.json → monuments.list (${id}): ${type}`);
  return PLACE_TYPES[type];
}

/** Las listas ya desplegadas (una por config). */
const LISTS = new WeakMap<object, readonly Place[]>();

/** La lista de lugares: un archivo de paradas (tipo `stops`, world/busStops.ts) vale por un pabellón en cada una. */
export function placesOf(cfg: MonumentsConfig): readonly Place[] {
  let list = LISTS.get(cfg);
  if (!list) {
    list = (cfg.list as readonly Place[]).flatMap((m) =>
      m.type === 'stops'
        ? placeFile<StopsFile>(m.file).stops.map((s) => ({ ...m, id: `${m.id}-${s.id}`, type: 'pavilion', file: `${m.file}#${s.id}`, lat: s.lat, lon: s.lon }))
        : [m],
    );
    LISTS.set(cfg, list);
  }
  return list;
}

/** El marco de un lugar en el mundo: el eje x local apunta a su rumbo, (sen θ, −cos θ) en (x = este, z = sur). */
export function placeFrame({ lat, lon, headingDeg = 0 }: Place, geo: GeoFrame): Frame {
  return { ...geo.toLocal(lat, lon), turn: Math.PI / 2 - THREE.MathUtils.degToRad(headingDeg) };
}

/** Qué archivo es el de un lugar, para los errores. */
export const whereOf = (p: Place, { folder = 'sites' }: PlaceType<unknown>): string => `config/${folder}/${p.file}.json (${p.id})`;

/** Los archivos ya revisados (se revisan una vez, al pedirlos por primera vez). */
const CHECKED = new Set<unknown>();

/** El archivo de un lugar, revisado por su tipo. */
export function fileOf(p: Place, type = typeOf(p)): unknown {
  const f = placeFile<unknown>(p.file, type.folder);
  if (!CHECKED.has(f)) {
    type.check(f, whereOf(p, type));
    CHECKED.add(f);
  }
  return f;
}
