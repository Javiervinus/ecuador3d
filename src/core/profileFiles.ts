import assets from '../../config/assets.json';
import character from '../../config/character.json';
import clutter from '../../config/clutter.json';
import game from '../../config/game.json';
import materials from '../../config/materials.json';
import overheadWiresConfig from '../../config/overhead-wires.json';
import pavement from '../../config/pavement.json';
import pedestriansConfig from '../../config/pedestrians.json';
import people from '../../config/people.json';
import renderConfig from '../../config/render.json';
import trafficConfig from '../../config/traffic.json';
import treesConfig from '../../config/trees.json';
import vehicles from '../../config/vehicles.json';
import waterConfig from '../../config/water.json';

type Json = Record<string, unknown>;

/** Un perfil de config/profiles.json: qué cambia de la config en algunos aparatos (core/profile.ts). */
export interface Profile {
  /** Media query, o `light` (el modo liviano de core/bootGuard.ts). */
  when: string;
  overrides: Json;
  files?: Record<string, Json>;
}

/** Lo que puede ajustar un perfil: `game` con `overrides`, y lo demás con `files`, por el nombre de su archivo en config/. */
export const CONFIG = {
  game,
  assets,
  character,
  clutter,
  materials,
  pavement,
  people,
  vehicles,
  render: renderConfig,
  'overhead-wires': overheadWiresConfig,
  traffic: trafficConfig,
  water: waterConfig,
  trees: treesConfig,
  pedestrians: pedestriansConfig,
};

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pisa `target` con `overrides` (objetos se mezclan; números, textos y listas se reemplazan).
 * Una clave que no existe en ese archivo es un error de tipeo en el perfil: se avisa en vez de
 * agregarla en silencio.
 */
function merge(target: Json, overrides: Json, file: string, path = ''): void {
  for (const [key, value] of Object.entries(overrides)) {
    const where = path + key;
    if (!(key in target)) throw new Error(`config/profiles.json ajusta "${where}", que no existe en config/${file}.json`);
    const current = target[key];
    if (isObject(current) && isObject(value)) merge(current, value, file, `${where}.`);
    else target[key] = value;
  }
}

/** Aplica un perfil sobre `config`, ahí mismo. */
export function applyProfile(config: Record<string, unknown>, { overrides, files = {} }: Profile): void {
  merge(config.game as Json, overrides, 'game');
  for (const [file, changes] of Object.entries(files)) {
    if (!(file in config)) throw new Error(`config/profiles.json: no hay config/${file}.json para ajustar`);
    merge(config[file] as Json, changes, file);
  }
}
