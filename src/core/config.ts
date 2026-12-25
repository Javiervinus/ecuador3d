import game from '../../config/game.json';
import monumentsConfig from '../../config/monuments.json';
import renderConfig from '../../config/render.json';
import type { GameConfig } from './types';

/** La config entera, para quien la recibe completa. Quien usa un tema abre su archivo. */
export const config: GameConfig = {
  ...game,
  monuments: monumentsConfig,
  render: renderConfig,
};
