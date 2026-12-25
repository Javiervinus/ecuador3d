import type { WebGPURenderer } from 'three/webgpu';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import { FrameBudget } from '../../core/frameBudget';
import { GeoFrame } from '../../core/geo';
import { InFlight } from '../../core/inFlight';
import type { WorldManifest } from '../../core/types';
import { Uploads } from '../../render/uploads';
import { Imagery } from '../../world/imagery';
import { SkyOcclusion } from '../../world/skyOcclusion';
import type { Supply } from './supply';

/** Lo que usan todas las piezas de la ciudad para llegar y verse. */
export interface Tools extends Supply {
  geo: GeoFrame;
  /** Lo que cada cuadro deja para lo que se arma mientras se juega. */
  budget: FrameBudget;
  /** Las fotos aéreas. */
  imagery: Imagery;
  /** Cuánto cielo ve cada sitio. */
  sky: SkyOcclusion;
}

export function openTools(renderer: WebGPURenderer, manifest: WorldManifest, manifestUrl: string): Tools {
  const geo = new GeoFrame(manifest);
  const budget = new FrameBudget(game.frameBudget, 1000 / renderConfig.frameCap.maxFps);
  const uploads = new Uploads(renderer, budget);
  const flight = new InFlight(game.streaming.atOnce);
  const imagery = new Imagery(manifest, geo, game.imagery, renderer, uploads, flight);
  const sky = new SkyOcclusion(manifestUrl, manifest, renderConfig.lighting.skyOcclusion, uploads, flight);
  return { manifest, manifestUrl, flight, uploads, geo, budget, imagery, sky };
}
