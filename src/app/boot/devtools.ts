import renderConfig from '../../../config/render.json';
import { createBench } from '../../dev/bench';
import { createShots } from '../../dev/shots';
import type { Roster } from '../../player/characters';
import { fleetDraw } from '../../vehicles/fleet';
import type { City } from './city';
import type { Game } from './openGame';
import type { Drawing } from './openRenderer';
import type { Loop } from '../play/loop';
import type { Screen } from '../screens';

interface Parts {
  container: HTMLElement;
  drawing: Drawing;
  city: City;
  opened: Game;
  roster: Roster;
  loop: Loop;
}

/**
 * Acceso para depurar desde la consola del navegador (`__gye`), con el banco de pruebas y las fotos. Es la única pieza que
 * lo ve todo, y se carga aparte (import dinámico) para que no entre al build de producción.
 */
export function openConsole({ container, drawing, city, opened, roster, loop }: Parts): void {
  const { card, stage, tools } = drawing;
  const { renderer } = card;
  const { gpuTimer, daytime } = stage;
  const { geo } = tools;
  const { playing, travel, ui } = opened;
  const { trips, marker } = travel;
  const { player, follow, driving } = playing;
  const { late, lamps, roads, buildings, heightmap } = city;
  const teleport = (x: number, z: number, label?: string, street?: boolean): Promise<boolean> => trips.teleport(x, z, label, street);
  const onFrame = (hook: (frameMs: number) => void): (() => void) => {
    loop.hooks.add(hook);
    return () => loop.hooks.delete(hook);
  };
  const bench = createBench({ renderer, gpuTimer, onFrame, player, follow, driving, roads, buildings, heightmap, geo, teleport });
  const { armShare } = renderConfig.lighting.streetLights;
  const shots = createShots({ follow, player, daytime, teleport, lamps: lamps?.data ?? null, armShare, container });
  const seen = {
    ...stage,
    ...tools,
    ...city,
    ...playing,
    bench,
    shots,
    renderer,
    teleport,
    goTo: (x: number, z: number, label: string, street?: boolean) => trips.goTo(x, z, label, street),
    marker,
    search: ui.search,
    traffic: () => late.traffic,
    pedestrians: () => late.pedestrians,
    parkedCars: () => late.parkedCars,
    aerialways: () => late.aerialways,
    roster,
    limiter: loop.limiter,
    renderCfg: renderConfig,
    fleetDraw,
    avatar: () => playing.figure.avatar,
    screen: () => ui.screens.now,
    setScreen: (next: Screen) => ui.screens.set(next),
    mapLayers: ui.maps.layers,
    minimap: ui.maps.radar,
    bigMap: ui.maps.big,
    pauseMenu: ui.pauseMenu,
  };
  Object.assign(window, { __gye: seen });
}
