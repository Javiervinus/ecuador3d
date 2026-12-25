import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Trips } from '../src/app/trips';

/* Un viaje: el telón tapa todo, primero se suelta lo de aquí y después se pide lo de allá, y se abre con todo puesto. */

let now = 0;
/** Los que esperan el próximo cuadro. */
let frames: ((at: number) => void)[] = [];

beforeEach(() => {
  now = 0;
  frames = [];
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('requestAnimationFrame', (run: (at: number) => void) => frames.push(run));
});
afterEach(() => void vi.unstubAllGlobals());

const settle = async (): Promise<void> => {
  for (let k = 0; k < 20; k++) await Promise.resolve();
};

/** Un cuadro de `ms`. */
async function frame(ms = 16): Promise<void> {
  now += ms;
  for (const run of frames.splice(0)) run(now);
  await settle();
}

/** Los viajes con todo de mentira: lo que pasó, en orden, y cómo hacer que siga. */
function open(longest = 30, carLeft = false) {
  const log: string[] = [];
  const waits: { x: number; arrive(): void; fail(): void }[] = [];
  const state = { whole: false };
  const trips: Trips = new Trips({
    curtain: { close: async (label) => void log.push(`cerrar ${label}`), open: () => log.push('abrir') },
    leave: () => log.push(`soltar, hacia ${trips.heading?.x}`),
    bring: (x) => new Promise((arrive, fail) => waits.push({ x, arrive: () => arrive(null), fail: () => fail(new Error('sin red')) })),
    settle: (x) => log.push(`seguir desde ${x}`),
    whole: () => state.whole,
    patience: 1.5,
    longest,
    budget: { during: (job: Promise<unknown>) => job } as never,
    landing: { at: (x: number) => (log.push(`llegar a ${x}`), carLeft) } as never,
    hud: { toast: (text: string, ms?: number) => log.push(ms ? `${text} (${ms} ms)` : text) } as never,
    carNoticeMs: 5000,
    pin: (x) => log.push(`marcar ${x}`),
  });
  return { trips, log, waits, state };
}

test('se suelta lo de aquí antes de pedir lo de allá, y se abre con todo puesto', async () => {
  const { trips, log, waits, state } = open();
  const trip = trips.goTo(5, 0, 'Faro');
  await settle();
  expect(log).toEqual(['cerrar Faro', 'soltar, hacia 5']);
  waits[0].arrive();
  await settle();
  expect(log.at(-1)).toBe('llegar a 5');
  // Ya allá, las cargas siguen a quien juega.
  expect(trips.heading).toBe(null);
  await frame();
  await frame();
  expect(log.at(-1)).toBe('llegar a 5');
  state.whole = true;
  await frame();
  await trip;
  expect(log.slice(3)).toEqual(['abrir', '→ Faro', 'marcar 5']);
});

test.each([
  ['cabe, con nombre', false, 'Faro', ['→ Faro']],
  ['cabe, sin nombre', false, undefined, []],
  ['no cabe, con nombre', true, 'Faro', ['→ Faro. El carro no cabe ahí: llegaste a pie (5000 ms)']],
  ['no cabe, sin nombre', true, undefined, ['El carro no cabe ahí: llegaste a pie (5000 ms)']],
])('el carro %s: a lo más un aviso, después de abrir', async (_, carLeft, label, notices) => {
  const { trips, log, waits, state } = open(30, carLeft);
  state.whole = true;
  const trip = trips.teleport(5, 0, label);
  await settle();
  waits[0].arrive();
  await settle();
  await frame();
  await frame();
  await trip;
  expect(log.slice(log.indexOf('llegar a 5') + 1)).toEqual(['abrir', ...notices]);
});

test('con la red lenta se abre igual, contando desde que están las calles y las casas', async () => {
  const { trips, log, waits } = open();
  void trips.teleport(5, 0);
  await settle();
  now = 60_000;
  waits[0].arrive();
  await settle();
  await frame(700);
  await frame(700);
  expect(log.at(-1)).toBe('llegar a 5');
  await frame(200);
  expect(log.at(-1)).toBe('abrir');
});

test('si se pide otro, el primero no mueve a nadie ni abre el telón', async () => {
  const { trips, log, waits, state } = open();
  state.whole = true;
  const first = trips.teleport(5, 0, 'Faro');
  await settle();
  const second = trips.teleport(9, 0, 'Parque');
  await settle();
  waits[0].arrive();
  expect(await first).toBe(false);
  expect(trips.heading?.x).toBe(9);
  expect(log).not.toContain('abrir');
  waits[1].arrive();
  await settle();
  await frame();
  await frame();
  expect(await second).toBe(true);
  expect(log.filter((it) => /llegar|abrir|→/.test(it))).toEqual(['llegar a 9', 'abrir', '→ Parque']);
});

test('si la red se cuelga se llega igual', async () => {
  const { trips, log } = open(0.01);
  void trips.teleport(5, 0);
  await vi.waitFor(() => expect(log.at(-1)).toBe('llegar a 5'));
});

test('si algo falla, el telón se abre donde estaba quien juega', async () => {
  const { trips, log, waits } = open();
  const trip = trips.teleport(5, 0, 'Faro');
  await settle();
  waits[0].fail();
  await expect(trip).rejects.toThrow('sin red');
  expect([log.at(-1), trips.heading]).toEqual(['abrir', null]);
});

test('al abrir el juego no hay telón ni espera: tapa la pantalla de carga', async () => {
  const { trips, log, waits } = open();
  const entry = trips.begin(3, 0, true);
  waits[0].arrive();
  await entry;
  expect(log).toEqual(['seguir desde 3', 'llegar a 3']);
});
