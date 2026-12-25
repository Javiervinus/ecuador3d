import character from '../../config/character.json';
import city from '../../config/districts.json';
import overheadWires from '../../config/overhead-wires.json';
import avenue from '../../config/avenues/samborondon-verge.json';
import type { ClutterShares, DistrictsConfig, FrontsFile, StreetLook, StyleFile, VergeFile, WireShares } from '../formats/districts';
import type { VergeConfig } from './streets/verge';

/**
 * Lo de cada barrio (config/districts/<barrio>/), junto. Solo lo importa el hilo principal: un worker que lo abriera
 * cargaría otra vez los datos de toda la ciudad, y ya recibe lo suyo en un mensaje (tests/entry.test.ts lo cuida).
 */
const styleFiles = byDistrict(import.meta.glob<StyleFile>('../../config/districts/*/style.json', { eager: true, import: 'default' }));
const vergeFiles = byDistrict(import.meta.glob<VergeFile>('../../config/districts/*/verge.json', { eager: true, import: 'default' }));

function byDistrict<T>(files: Record<string, T>): [district: string, file: T][] {
  return Object.entries(files).map(([path, file]) => [path.split('/').at(-2)!, file]);
}

/** La tabla `name` de cada barrio que la trae. */
function table<K extends 'streets' | 'clutter' | 'wires' | 'vendors' | 'posters'>(name: K): Record<string, NonNullable<StyleFile[K]>> {
  return Object.fromEntries(styleFiles.flatMap(([id, file]) => (file[name] === undefined ? [] : [[id, file[name]]])));
}

/** Lo de toda la ciudad, con los estilos y las zonas de cada barrio. */
export const districts: DistrictsConfig = {
  ...city,
  styles: Object.fromEntries(styleFiles.map(([id, { style }]) => [id, style])),
  areas: styleFiles.flatMap(([style, { areas }]) => areas.map((area) => ({ ...area, style }))),
};

/** Las casas que se reconocen. */
export const fronts: FrontsFile[] = Object.values(import.meta.glob<FrontsFile>('../../config/districts/*/fronts.json', { eager: true, import: 'default' }));

export const streetLooks: Record<string, StreetLook> = table('streets');
export const clutterShares: Record<string, ClutterShares> = table('clutter');

/** Estas tres traen `default`, que vale donde no hay barrio y en el que no dice otra cosa. */
export const wires: Record<string, WireShares> = { ...overheadWires.districts, ...table('wires') };
export const vendors: Record<string, number> = { ...character.vendors.districts, ...table('vendors') };
export const posters: Record<string, number> = { ...character.posters.districts, ...table('posters') };

/** Los parterres de la avenida Samborondón y los de cada barrio. */
export const verge: VergeConfig = {
  beds: [avenue, ...vergeFiles.map(([, file]) => file)].flatMap((file: VergeFile) => file.beds ?? []),
  paint: [avenue, ...vergeFiles.map(([, file]) => file)].flatMap((file: VergeFile) => file.paint ?? []),
};
