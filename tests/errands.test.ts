/** En qué orden baja y se pone lo que falta detrás de la pantalla de carga. */
import { beforeEach, expect, test, vi } from 'vitest';
import game from '../config/game.json';
import type { EntryGate } from '../src/app/boot/entryGate';
import { Errands } from '../src/app/boot/errands';
import { workHidden } from '../src/core/pace';
import { Signal } from '../src/core/signal';

vi.mock('../src/core/bootGuard', () => ({ stage: () => {} }));

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 20));
const names = ['carros', 'gente', 'bronces'] as const;

/** Una fila de celular con tres pasos que bajan algo y uno en medio que no; `log` dice qué va pasando. */
function open(playing = false) {
  const log: string[] = [];
  const gate = { first: new Signal(), entered: new Signal(), playing, expect: () => {}, finish: () => {} };
  const errands = new Errands(gate as unknown as EntryGate, { inLine: true, calm: game.prewarm.calm });
  const put = Object.fromEntries(names.map((name) => [name, new Signal()])) as Record<(typeof names)[number], Signal>;
  for (const name of names) {
    if (name === 'gente') void errands.prepare('luces', async () => void log.push('luces'));
    void errands.soon(name, async () => (log.push(`baja ${name}`), name), async () => {
      log.push(`pone ${name}`);
      await put[name].given;
    });
  }
  gate.first.give();
  return { log, put, gate };
}

beforeEach(() => workHidden(40));

test('mientras uno se pone se trae lo del siguiente, y nada más', async () => {
  const { log, put } = open();
  await settle();
  expect(log).toEqual(['baja carros', 'baja gente', 'pone carros']);
  put.carros.give();
  await settle();
  expect(log.slice(3)).toEqual(['luces', 'baja bronces', 'pone gente']);
});

test('ya jugando cada uno espera su turno', async () => {
  const { log, put } = open(true);
  await settle();
  expect(log).toEqual(['baja carros', 'pone carros']);
  put.carros.give();
  await settle();
  expect(log.slice(2)).toEqual(['luces', 'baja gente', 'pone gente']);
});
