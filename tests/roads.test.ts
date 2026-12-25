/* Una calle que no llegó: se descansa un poco y se pide otra vez, sin esperar a que se recargue la página. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import game from '../config/game.json';
import retry from '../config/retry.json';
import { Course } from '../src/core/course';
import { Roads } from '../src/world/roads';
import { GRID } from './town';

type Args = ConstructorParameters<typeof Roads>;

const seconds = (n: number): Promise<unknown> => vi.advanceTimersByTimeAsync(n * 1000);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('una calle que no llegó se vuelve a pedir, pero no en cada vuelta', async () => {
  const asked = vi.fn(() => Promise.reject(new TypeError('sin red')));
  vi.stubGlobal('fetch', asked);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const manifest = { chunks: { ...GRID, nx: 1, nz: 1 }, roads: { url: 'roads/{i}_{j}.json', materials: ['asphalt'], chunks: [[0, 0, 1]] } };
  const roads = new Roads(...(['http://localhost/', manifest, game.roads, game.streaming, {}, [{}], {}] as unknown as Args));
  const [x, z] = [GRID.xmin + GRID.size / 2, GRID.zmin + GRID.size / 2];
  const course = new Course(game.streaming);
  const look = (): void => roads.update(x, z, 0, course);

  // Quien viaja no se queda esperando una calle que no llega.
  const trip = roads.ensure(x, z, 100);
  await seconds(retry.dataWaitSeconds.reduce((sum, s) => sum + s, 0));
  await trip;
  const tries = retry.dataWaitSeconds.length + 1;
  expect(asked).toHaveBeenCalledTimes(tries);
  look();
  await seconds(retry.restSeconds / 2);
  look();
  expect(asked).toHaveBeenCalledTimes(tries);
  await seconds(retry.restSeconds / 2);
  look();
  await seconds(0);
  expect(asked).toHaveBeenCalledTimes(tries + 1);
});
