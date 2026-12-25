/** Los archivos de los lugares, leídos del repositorio. Los trae todos, así que no va en lo que se baja: solo al armar el juego y en las pruebas. */
import type { GameConfig } from '../../core/types';
import type { StopsFile } from '../busStops';
import type { Place, Read } from '../placeKit';

const FILES = import.meta.glob(['../../../config/sites/*.json', '../../../config/streets/*.json', '../../../config/houses/*.json'], { eager: true, import: 'default' });

export const fromRepo: Read = async (folder, name) => {
  const key = `../../../config/${folder}/${name}.json`;
  if (!Object.hasOwn(FILES, key)) throw new Error(`No existe config/${folder}/${name}.json (monuments.list → file)`);
  return FILES[key];
};

/** La lista de lugares: un archivo de paradas (tipo `stops`, world/busStops.ts) vale por un pabellón en cada una. */
export async function placesOf({ list }: GameConfig['monuments']): Promise<Place[]> {
  const each = (list as readonly Place[]).map(async (m) => {
    if (m.type !== 'stops') return [m];
    const { stops } = (await fromRepo('sites', m.file)) as StopsFile;
    return stops.map((s) => ({ ...m, id: `${m.id}-${s.id}`, type: 'pavilion', file: `${m.file}#${s.id}`, lat: s.lat, lon: s.lon }));
  });
  return (await Promise.all(each)).flat();
}
