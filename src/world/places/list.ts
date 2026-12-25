import * as THREE from 'three/webgpu';
import type { GeoFrame } from '../../core/geo';
import { stopFile, type StopsFile } from '../busStops';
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
import type { Place, PlaceType, Read } from '../placeKit';
import { QUARTER } from '../quarter';
import { SCATTER } from '../scatter';
import { STREET } from '../street';
import { TOWER } from '../tower';
import { URBANIZATION } from '../urbanization';
import type { Frame } from './physics';

/** Los tipos de lugar (world/placeKit.ts), por el nombre que llevan en config/game.json → monuments.list. */
const PLACE_TYPES: Record<string, PlaceType<unknown>> = { palace: PALACE, park: PARK, column: COLUMN, church: CHURCH, hemicycle: HEMICYCLE, lighthouse: LIGHTHOUSE, ferrisWheel: FERRIS_WHEEL, mall: MALL, tower: TOWER, urbanization: URBANIZATION, house: HOUSE, pavilion: PAVILION, quarter: QUARTER, cathedral: CATHEDRAL, scatter: SCATTER, footbridge: FOOTBRIDGE, street: STREET };

/** El tipo de un lugar. */
export function typeOf({ id, type }: Place): PlaceType<unknown> {
  if (!Object.hasOwn(PLACE_TYPES, type)) throw new Error(`Lugar de tipo desconocido en config/game.json → monuments.list (${id}): ${type}`);
  return PLACE_TYPES[type];
}

/** El marco de un lugar en el mundo: el eje x local apunta a su rumbo, (sen θ, −cos θ) en (x = este, z = sur). */
export function placeFrame({ lat, lon, headingDeg = 0 }: Place, geo: GeoFrame): Frame {
  return { ...geo.toLocal(lat, lon), turn: Math.PI / 2 - THREE.MathUtils.degToRad(headingDeg) };
}

/** Qué archivo es el de un lugar, para los errores. */
export const whereOf = (p: Place, { folder = 'sites' }: PlaceType<unknown>): string => `config/${folder}/${p.file}.json (${p.id})`;

/** El archivo de un lugar, entero: `paradas#una`, el de una sola parada (world/busStops.ts). */
export async function fileOf(place: Place, read: Read): Promise<unknown> {
  const type = typeOf(place);
  const [name, stop] = place.file.split('#');
  const file = await read(type.folder ?? 'sites', name);
  if (stop !== undefined) return stopFile(file as StopsFile, stop);
  return type.whole ? type.whole(file, read) : file;
}
