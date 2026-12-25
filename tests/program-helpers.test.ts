/** Quién arma los programas en Safari: varios ayudantes a la vez, y la página sola si alguno no puede. */
import { beforeEach, expect, test, vi } from 'vitest';
import type { ProgramDone, ProgramJob, ProgramOrder } from '../src/render/three/programOrder';

interface Made {
  jobs: ProgramJob[];
  closed: boolean;
  answer(done: ProgramDone): void;
}

const { workers } = vi.hoisted(() => ({ workers: [] as Made[] }));
vi.mock('../src/core/steadyWorker', () => ({
  SteadyWorker: class {
    onmessage: (event: { data: ProgramDone }) => void = () => {};
    jobs: ProgramJob[] = [];
    closed = false;
    constructor() {
      workers.push(this);
    }
    post(make: () => [ProgramJob]): void {
      this.jobs.push(make()[0]);
    }
    answer(data: ProgramDone): void {
      this.onmessage({ data });
    }
    terminate(): void {
      this.closed = true;
    }
  },
}));
const { ProgramHelpers } = await import('../src/render/three/programHelpers');

const cfg = { count: 2, each: 3, restSeconds: 10, waitSeconds: 5 };
const order = (name: string): ProgramOrder => ({ vertexCode: name, fragmentCode: name, groups: [], vertex: {}, fragment: { targets: [] } });
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const having = (): string[] => workers.filter((it) => !it.closed).map(({ jobs }) => jobs.at(-1)?.order?.vertexCode ?? '');

/** Dos ayudantes con su conexión ya abierta. */
async function open(): Promise<InstanceType<typeof ProgramHelpers>> {
  const helpers = new ProgramHelpers(['shader-f16'], cfg);
  for (const it of workers) it.answer({});
  await settle();
  return helpers;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  workers.length = 0;
});

test('cada uno arma el suyo y el que termina toma el siguiente', async () => {
  const helpers = await open();
  const done = ['a', 'b', 'c'].map((name) => helpers.make(order(name)));
  expect(having().sort()).toEqual(['a', 'b']);
  workers.find(({ jobs }) => jobs.at(-1)?.order?.vertexCode === 'a')!.answer({});
  expect(await done[0]).toBe(true);
  expect(having().sort()).toEqual(['b', 'c']);
  expect(workers[0].jobs[0]).toEqual({ features: ['shader-f16'], order: null });
});

test('sin nada que hacer se van, y vuelven cuando hacen falta', async () => {
  const helpers = await open();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(having()).toEqual([]);
  void helpers.make(order('a'));
  expect(having()).toEqual(['a']);
});

test('con unos cuantos hechos le deja el lugar a otro', async () => {
  const helpers = await open();
  for (const name of ['a', 'b', 'c']) {
    const done = helpers.make(order(name));
    workers.find(({ jobs }) => jobs.at(-1)?.order?.vertexCode === name)!.answer({});
    await done;
    await settle();
  }
  expect(workers.filter((it) => it.closed)).toHaveLength(1);
  expect(workers).toHaveLength(2);
});

test('uno que no contesta no detiene a los demás: la página lo arma sola y se cambia por otro', async () => {
  const helpers = await open();
  const done = ['a', 'b', 'c', 'd'].map((name) => helpers.make(order(name)));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await Promise.all(done.slice(0, 2))).toEqual([false, false]);
  expect(having().sort()).toEqual(['c', 'd']);
});

test('donde un worker no tiene tarjeta, no se le pide nada más', async () => {
  const helpers = new ProgramHelpers([], cfg);
  const done = helpers.make(order('a'));
  workers[0].answer({ error: 'sin tarjeta', noCard: true });
  workers[1].answer({ error: 'sin tarjeta', noCard: true });
  expect(await done).toBe(false);
  expect(await helpers.make(order('b'))).toBe(false);
  expect(having()).toEqual([]);
});

test('si un programa le falla, lo arma la página', async () => {
  const helpers = await open();
  const done = helpers.make(order('a'));
  workers.find(({ jobs }) => jobs.at(-1)?.order)!.answer({ error: 'no se pudo dibujar' });
  expect(await done).toBe(false);
});
