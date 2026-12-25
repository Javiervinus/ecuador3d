import profiles from '../../config/profiles.json';
import { bootGuard } from './bootGuard';
import { applyProfile, CONFIG, type Profile } from './profileFiles';

/**
 * Perfiles de config/profiles.json: cada uno aplica sus `overrides` sobre la config (y sus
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
for (const [name, profile] of Object.entries(profiles as unknown as Record<string, Profile>)) {
  if (!forced.includes(name) && !(profile.when === 'light' ? bootGuard.light : matchMedia(profile.when).matches)) continue;
  applyProfile(CONFIG, profile);
  activeProfiles.push(name);
}
// A la vista para revisar qué perfil corre (y por si el CSS lo necesita).
document.documentElement.dataset.profiles = activeProfiles.join(' ');
