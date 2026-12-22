import assets from '../../config/assets.json';
import character from '../../config/character.json';
import clutter from '../../config/clutter.json';
import game from '../../config/game.json';
import materials from '../../config/materials.json';
import pavement from '../../config/pavement.json';
import people from '../../config/people.json';
import vehicles from '../../config/vehicles.json';
import { bootGuard } from './bootGuard';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pisa `target` con `overrides` (objetos se mezclan; números, textos y listas se reemplazan).
 * Una clave que no existe en la config es un error de tipeo en el perfil: se avisa en vez de
 * agregarla en silencio.
 */
function merge(target: Json, overrides: Json, path: string): void {
  for (const [key, value] of Object.entries(overrides)) {
    const where = `${path}.${key}`;
    if (!(key in target)) throw new Error(`config/game.json → profiles: "${where}" no existe en la config`);
    const current = target[key];
    if (isObject(current) && isObject(value)) merge(current, value, where);
    else target[key] = value;
  }
}

/** Lo que puede ajustar un perfil además de game.json (`files`), por el nombre de su archivo en config/. */
const FILES: Record<string, unknown> = { assets, character, clutter, materials, pavement, people, vehicles };

interface Profile {
  /** Media query, o `light` (el modo liviano de core/bootGuard.ts). */
  when: string;
  overrides: Json;
  files?: Record<string, Json>;
}

/**
 * Perfiles de config/game.json → `profiles`: cada uno aplica sus `overrides` sobre la config (y sus
 * `files` sobre los demás archivos de config/) si su media query (`when`) coincide. El de celular baja lo
 * que más memoria usa (resolución, sombras, radios de carga, imagen satelital, gente, carros): Safari en
 * iPhone cierra la pestaña si pasa su límite, que es mucho más bajo que en una computadora. `?profile=mobile`
 * lo fuerza para probarlo. El liviano (`when: "light"`) va después, encima del de celular, cuando la página se
 * cerró sola al entrar (core/bootGuard.ts).
 *
 * Este módulo se importa primero en main.ts, así el resto del juego ya lee la config ajustada. Los workers
 * tienen su propia copia de la config: lo que cambia para ellos se les manda.
 */
export const activeProfiles: string[] = [];
const forced = new URLSearchParams(location.search).get('profile')?.split(',') ?? [];
for (const [name, profile] of Object.entries(game.profiles as unknown as Record<string, Profile>)) {
  if (!forced.includes(name) && !(profile.when === 'light' ? bootGuard.light : matchMedia(profile.when).matches)) continue;
  merge(game as unknown as Json, profile.overrides, 'game');
  for (const [file, overrides] of Object.entries(profile.files ?? {})) {
    if (!(file in FILES)) throw new Error(`config/game.json → profiles: no hay config/${file}.json para ajustar`);
    merge(FILES[file] as Json, overrides, file);
  }
  activeProfiles.push(name);
}
// A la vista para revisar qué perfil corre (y por si el CSS lo necesita).
document.documentElement.dataset.profiles = activeProfiles.join(' ');
