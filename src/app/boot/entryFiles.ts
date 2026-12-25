import game from '../../../config/game.json';
import materialsConfig from '../../../config/materials.json';
import peopleConfig from '../../../config/people.json';
import vehiclesConfig from '../../../config/vehicles.json';
import type { WorldManifest } from '../../core/types';
import { firstPart, lastPart, splits } from '../../render/textureFiles';

type File = string | null | undefined;

/**
 * Todo lo que hace falta para entrar, por tandas y en el orden en que da trabajo: con el relieve (lo pide index.html) se
 * arma la ciudad; las calles, que pesan lo que todo eso junto, van al final. Detrás va lo cercano, en el orden en que se
 * usa: la red no se queda quieta. `model`: el personaje con el que se entra.
 */
export function entryFiles(manifest: WorldManifest, manifestUrl: string, model: string): string[][] {
  const { traffic: lanes, parking: spots, walks: paths, fit } = manifest;
  const { file: overview } = game.imagery.overview;
  const { first: smallColor, color, surface } = materialsConfig.files;
  const { mesh, bones, color: clothes } = peopleConfig.files;
  const from = (base: string, files: File[]): string[] => files.flatMap((file) => (file ? [new URL(file, base).href] : []));
  const world = (...files: File[]): string[] => from(manifestUrl, files);
  const page = (...files: File[]): string[] => from(document.baseURI, files);
  return [
    world(manifest.places?.zones, manifest.water?.url, manifest.bridges?.url, manifest.lamps?.url),
    page(overview && firstPart(overview), model, splits(color) ? firstPart(color) : smallColor),
    // Las casas con relieve miran por dónde se camina.
    world(paths?.url, `../streets/${fit?.first ?? 'fit.bin'}`),
    [
      ...world(fit && `../streets/${fit.rest}`, lanes?.url),
      ...page(vehiclesConfig.skin.file),
      ...world(spots?.url),
      ...page(lastPart(color), firstPart(surface), splits(surface) ? lastPart(surface) : undefined),
      ...(paths ? page(mesh, bones, clothes) : []),
      ...page(overview && splits(overview) ? lastPart(overview) : undefined),
    ],
  ];
}
