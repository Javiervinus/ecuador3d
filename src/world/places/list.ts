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
import { type Place, type PlaceType, siteFile } from '../placeKit';
import { QUARTER } from '../quarter';
import { SCATTER } from '../scatter';
import type { Street } from '../street';
import { TOWER } from '../tower';
import { URBANIZATION } from '../urbanization';

type MonumentsConfig = GameConfig['monuments'];

export type MonumentConfig = Street | Place;

/** Los tipos de lugar con su archivo en config/sites/ (world/placeKit.ts). */
const PLACE_TYPES: Record<string, PlaceType<unknown>> = { palace: PALACE, park: PARK, column: COLUMN, church: CHURCH, hemicycle: HEMICYCLE, lighthouse: LIGHTHOUSE, ferrisWheel: FERRIS_WHEEL, mall: MALL, tower: TOWER, urbanization: URBANIZATION, house: HOUSE, pavilion: PAVILION, quarter: QUARTER, cathedral: CATHEDRAL, scatter: SCATTER, footbridge: FOOTBRIDGE };

/** El tipo de un lugar con archivo en config/sites/, o nada si el monumento no es de esos. */
export function typeOf(m: MonumentConfig): PlaceType<unknown> | undefined {
  return Object.hasOwn(PLACE_TYPES, m.type) ? PLACE_TYPES[m.type] : undefined;
}

/** Las listas ya desplegadas (una por config). */
const LISTS = new WeakMap<object, readonly MonumentConfig[]>();

/** La lista de lugares: un archivo de paradas (tipo `stops`, world/busStops.ts) vale por un pabellón en cada una. */
export function placesOf(cfg: MonumentsConfig): readonly MonumentConfig[] {
  let list = LISTS.get(cfg);
  if (!list) {
    list = (cfg.list as readonly MonumentConfig[]).flatMap((m) =>
      m.type === 'stops'
        ? siteFile<StopsFile>((m as Place).file).stops.map((s): Place => ({ ...(m as Place), id: `${m.id}-${s.id}`, type: 'pavilion', file: `${(m as Place).file}#${s.id}`, lat: s.lat, lon: s.lon }))
        : [m],
    );
    LISTS.set(cfg, list);
  }
  return list;
}

/** Archivos de config/sites/ ya revisados (se revisan una vez, al pedirlos por primera vez). */
const CHECKED = new Set<string>();

/** El archivo de un lugar de config/sites/, revisado por su tipo. */
export function fileOf(p: Place, type: PlaceType<unknown>): unknown {
  const f = siteFile<unknown>(p.file);
  if (!CHECKED.has(p.file)) {
    type.check(f, `config/sites/${p.file}.json (${p.id})`);
    CHECKED.add(p.file);
  }
  return f;
}
