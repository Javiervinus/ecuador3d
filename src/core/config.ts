import game from '../../config/game.json';
import monumentsConfig from '../../config/monuments.json';
import renderConfig from '../../config/render.json';
import bridgesConfig from '../../config/bridges.json';
import buildingsConfig from '../../config/buildings.json';
import overheadWiresConfig from '../../config/overhead-wires.json';
import trafficConfig from '../../config/traffic.json';
import carConfig from '../../config/car.json';
import waterConfig from '../../config/water.json';
import treesConfig from '../../config/trees.json';
import aerialwaysConfig from '../../config/aerialways.json';
import pedestriansConfig from '../../config/pedestrians.json';
import type { GameConfig } from './types';

/** La config entera, para quien la recibe completa. Quien usa un tema abre su archivo. */
export const config: GameConfig = {
  ...game,
  monuments: monumentsConfig,
  render: renderConfig,
  bridges: bridgesConfig,
  buildings: buildingsConfig,
  overheadWires: overheadWiresConfig,
  traffic: trafficConfig,
  vehicles: carConfig,
  water: waterConfig,
  trees: treesConfig,
  aerialways: aerialwaysConfig,
  pedestrians: pedestriansConfig,
};
