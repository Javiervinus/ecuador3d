/** Cómo se reparte el tiempo de un cuadro: debajo de la pantalla de carga no se deja nada para el siguiente si todavía hay lugar. */
import { expect, test, vi } from 'vitest';
import game from '../config/game.json';
import { FrameBudget } from '../src/core/frameBudget';

vi.stubGlobal('document', { hidden: false });
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 30));

/** Con un cuadro recién repartido, pide cinco cosas de a una; dice cuántas alcanzó sin otro cuadro. */
async function oneByOne(covered: boolean): Promise<number> {
  const budget = new FrameBudget(game.frameBudget, 1000 / 60);
  budget.covered = covered;
  budget.pump(16, 1);
  const line = budget.line('piezas', 1);
  let done = 0;
  void (async () => {
    for (let k = 0; k < 5; k++) {
      await line.run(() => done++);
      await new Promise((next) => setImmediate(next));
    }
  })();
  await settle();
  return done;
}

test('con la pantalla de carga puesta, lo que se pide de a uno sigue en el mismo cuadro', async () => {
  expect(await oneByOne(true)).toBe(5);
});

test('ya jugando, espera al siguiente', async () => {
  expect(await oneByOne(false)).toBe(0);
});

test('debajo de la pantalla tampoco se pasa de lo que hay por cuadro', async () => {
  const budget = new FrameBudget({ ...game.frameBudget, coveredMs: 5 }, 1000 / 60);
  budget.pump(16, 1);
  const line = budget.line('largas', 1, 2);
  let done = 0;
  const job = (): void => {
    const until = performance.now() + 3;
    while (performance.now() < until);
    done++;
  };
  for (let k = 0; k < 6; k++) void line.run(job);
  await settle();
  expect(done).toBeLessThan(3);
  for (let k = 0; k < 6; k++) {
    budget.pump(16, 1);
    await settle();
  }
  expect(done).toBe(6);
});
