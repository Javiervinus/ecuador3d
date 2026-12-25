import game from '../../../config/game.json';
import assets from '../../../config/assets.json';
import { fetchAhead } from '../../core/ahead';
import { Coming } from '../../core/coming';
import { downloadAside } from '../../core/downloads';
import { download } from '../../core/retry';
import { Signal } from '../../core/signal';
import type { ModelConfig, WorldManifest } from '../../core/types';
import { type Character, Roster } from '../../player/characters';
import { setSplitTextures } from '../../render/textureFiles';
import type { Hud } from '../../ui/hud';
import { Heightmap } from '../../world/heightmap';
import { StreetFit } from '../../world/streets/fit';
import { entryFiles } from './entryFiles';

/** Lo que no necesita la tarjeta gráfica: se pide mientras el navegador la entrega. */
export interface FirstAsks {
  /** Lo que dice qué hay en la ciudad, y su dirección. */
  manifest: WorldManifest;
  manifestUrl: string;
  roster: Roster;
  /** Con quién se empieza. */
  character: Character;
  relief: Promise<Heightmap>;
  /** Dónde termina cada calzada y va lo que se planta en las veredas; sin el archivo, lo que digan los datos. */
  fit: Coming<StreetFit | null>;
}

async function loadManifest(url: string): Promise<WorldManifest> {
  const res = await download(url).catch(() => {
    throw new Error('No hay datos del mundo. Corre "npm run data" para generarlos desde config/region.json.');
  });
  return (await res.json()) as WorldManifest;
}

/** Qué ciudad es, y con quién se empieza. Lo primero que hace falta para entrar ya viene en camino al terminar. */
export async function askFirst(hud: Hud): Promise<FirstAsks> {
  const manifestUrl = new URL(game.worldUrl, document.baseURI).href;
  const manifest = await loadManifest(manifestUrl);
  setSplitTextures(manifest.split);
  const { app } = game;
  hud.setWorldName(manifest.name, app.name, app.titleFormat.replace('{world}', manifest.name).replace('{name}', app.name));
  hud.setCredits(game.hud.shortCredits);

  const models: Record<string, ModelConfig> = assets.characters;
  const roster = new Roster(game.characters, models, document.baseURI);
  const character = roster.initial();
  const bytes = new Signal();
  const relief = Heightmap.load(manifestUrl, manifest.heightmap, bytes.give);
  // Si falla, lo dice quien lo espera.
  relief.catch(() => {});
  fetchAhead(entryFiles(manifest, manifestUrl, character.modelConfig.publicUrl), game.prewarm.gate.downloads, Promise.race([bytes.given, relief]), downloadAside);
  const fit = new Coming(StreetFit.load(manifestUrl, manifest).catch((err: unknown) => (console.warn('[streets] falta correr npm run streets:', err), null)));
  return { manifest, manifestUrl, roster, character, relief, fit };
}
