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

test('una que falla al armarse se quita y no se repite, sin detener a las demás', async () => {
  const log: string[] = [];
  const failure = new Error('sin letrero');
  const broken: Task = {
    ...place('b', 20, 100, log),
    *steps() {
      log.push('+b');
      yield;
      throw failure;
    },
  };
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const near = new NearFirst([place('a', 10, 100, log), broken, place('c', 30, 100, log)], budget, 0, 9);
  await near.around(0, 0);
  await wait(near, 0, 5);
  expect(log).toEqual(['+a', '+b', '-b', '+c']);
  expect(said.mock.calls).toEqual([['[places]', failure]]);
});

test('al alejarse quedan las mismas, sin importar cuál llegó antes', async () => {
  /** Las que siguen armadas a 5.000 m, si caben tres y llegaron en ese orden. */
  const left = async (names: string[]): Promise<string[]> => {
    const log: string[] = [];
    const reaches: Record<string, number> = { choza: 1500, casa: 1600, torre: 3000, noria: 3200, faro: 2500 };
    const near = new NearFirst(names.map((name) => place(name, 0, reaches[name], log)), budget, 400, 3);
    await near.around(0, 0);
    expect(log).toEqual(names.map((name) => `+${name}`));
    await wait(near, 5000, 9);
    return names.filter((name) => !log.includes(`-${name}`)).sort();
  };
  const both = [await left(['noria', 'choza', 'faro', 'casa', 'torre']), await left(['casa', 'torre', 'choza', 'faro', 'noria'])];
  expect(both).toEqual([['faro', 'noria', 'torre'], ['faro', 'noria', 'torre']]);
});
