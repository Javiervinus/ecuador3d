/** Lo que se arma al acercarse: en qué orden, qué pasa si algo no llega y qué se suelta al alejarse. */
import { afterEach, expect, test, vi } from 'vitest';
import retry from '../config/retry.json';
import { Course } from '../src/core/course';
import game from '../config/game.json';
import type { FrameBudget } from '../src/core/frameBudget';
import { NearFirst, type Steps, type Task } from '../src/core/nearFirst';

/** Todo en el momento: aquí no hay cuadros que cuidar. */
const budget = {
  line: () => ({
    due: 0,
    async steps(steps: Steps) {
      for (const step of steps) await step;
    },
  }),
} as unknown as FrameBudget;
const still = new Course(game.streaming);

/** Un lugar en una recta, que apunta cuando se arma y cuando se quita. */
const place = (name: string, x: number, reach: number, log: string[], load?: Task['load']): Task => ({
  x,
  z: 0,
  radius: 0,
  reach,
  load,
  *steps() {
    log.push(`+${name}`);
    yield;
  },
  clear: () => void log.push(`-${name}`),
});

/** Pasa `frames` cuadros parado en `x`. */
async function wait(near: NearFirst, x: number, frames: number): Promise<void> {
  for (let k = 0; k < frames; k++) {
    near.pump(x, 0, still);
    await new Promise((next) => setImmediate(next));
  }
}

afterEach(() => vi.restoreAllMocks());

test('a lo que no le llega su archivo descansa y se vuelve a pedir, sin detener a los demás', async () => {
  const log: string[] = [];
  const load = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('sin red')).mockResolvedValue();
  const near = new NearFirst([place('a', 10, 100, log, load), place('b', 20, 100, log)], budget, 0, 9);
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  await near.around(0, 0);
  await wait(near, 0, 5);
  expect([log, load.mock.calls.length]).toEqual([['+b'], 1]);
  now.mockReturnValue(1000 + retry.restSeconds * 1000);
  await wait(near, 0, 5);
  expect([log, load.mock.calls.length]).toEqual([['+b', '+a'], 2]);
});
