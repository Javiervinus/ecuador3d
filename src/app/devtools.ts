import { type BenchContext, createBench } from '../dev/bench';
import { createShots, type ShotContext } from '../dev/shots';
import type { StreetLamps } from '../world/streetLamps';

/** Lo que se alcanza desde la consola. Es la única pieza que lo ve todo, y solo existe en desarrollo. */
interface Reach extends Omit<BenchContext, 'onFrame'>, Pick<ShotContext, 'daytime'> {
  lamps: StreetLamps | null;
  renderCfg: { lighting: { streetLights: { armShare: number } } };
  [name: string]: unknown;
}

/**
 * Acceso para depurar desde la consola del navegador (`__gye`), con el banco de pruebas y las fotos. Se carga aparte
 * (import dinámico) para que no entre al build de producción.
 */
export function openConsole(reach: Reach, frameHooks: Set<(frameMs: number) => void>, container: HTMLElement): void {
  const { renderer, gpuTimer, player, follow, driving, roads, buildings, heightmap, geo, teleport, daytime, lamps, renderCfg } = reach;
  const onFrame = (hook: (frameMs: number) => void): (() => void) => {
    frameHooks.add(hook);
    return () => frameHooks.delete(hook);
  };
  const bench = createBench({ renderer, gpuTimer, onFrame, player, follow, driving, roads, buildings, heightmap, geo, teleport });
  const shots = createShots({
    follow,
    player,
    daytime,
    teleport,
    lamps: lamps?.data ?? null,
    armShare: renderCfg.lighting.streetLights.armShare,
    container,
  });
  Object.assign(window, { __gye: { bench, shots, ...reach } });
}
