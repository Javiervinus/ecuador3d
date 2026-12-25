import { download } from '../../core/retry';
import type { Read } from '../placeKit';

/** Dónde está cada uno. Todos aparte del código, también los chicos: uno nuevo no le pesa a quien no pasa por ahí. */
const FILES = import.meta.glob<string>(['../../../config/sites/*.json', '../../../config/streets/*.json', '../../../config/houses/*.json'], { query: '?url&no-inline', import: 'default', eager: true });

/** Los que están bajando: hay lugares que comparten archivo (las paradas de la Metrovía). No se guardan: de eso se encarga el navegador. */
const coming = new Map<string, Promise<unknown>>();

/** Baja el archivo de un lugar. */
export const fromServer: Read = (folder, name) => {
  const url = FILES[`../../../config/${folder}/${name}.json`];
  let file = coming.get(url);
  if (!file) {
    file = download(url)
      .then((response) => response.json())
      .finally(() => coming.delete(url));
    coming.set(url, file);
  }
  return file;
};
