/**
 * Qué zona es un archivo: la de un barrio se llama como su carpeta (config/districts/<barrio>/ground.json), y la de un
 * parque o una plaza, como el archivo (config/grounds/zones/<zona>.json).
 */
export const zoneId = (path: string): string => /\/districts\/([^/]+)\/[^/]+$/.exec(path)?.[1] ?? path.replace(/^.*\/|\.json$/g, '');

/**
 * Los archivos de cada zona, por su nombre. Se ordenan con la extensión puesta (`malecon-salado.json` antes que
 * `malecon.json`): ese orden decide el azar de cada planta, y con otro la ciudad se planta distinta.
 */
export function zoneFiles<T>(files: Record<string, T>): [zone: string, file: T][] {
  const key = (path: string): string => `${zoneId(path)}.json`;
  return Object.keys(files)
    .sort((a, b) => (key(a) < key(b) ? -1 : 1))
    .map((path) => [zoneId(path), files[path]]);
}
