/**
 * Lo que tarda cada versión en entrar y en hacer un cuadro. De a una y por turnos (publicada, nueva, nueva, publicada),
 * para que un rato lento de la máquina no caiga siempre en la misma. Nada más puede estar corriendo.
 */
import { type Tab, wait } from './browser.ts';

/** La misma caminata por el centro, con los cuadros contados: las dos versiones hacen exactamente lo mismo. */
const WALK = `(async () => {
  const g = __gye, t = __test;
  g.setScreen('play');
  g.quality.cfg.adaptive = false;
  g.quality.hold?.(g.quality.cfg.startLevel);
  await g.shots.preset('noon');
  await g.teleport(-687.4, 357.81);
  await t.settled(3, 30);
  await t.takeClock();
  g.player.teleport(-687.4, 357.81);
  g.player.facing = g.follow.yaw = 0.7;
  g.follow.snap();
  await t.step(40);
  t.press('KeyW', 'keydown');
  t.press('ShiftLeft', 'keydown');
  const all = { work: [], whole: [] };
  for (let turn = 0; turn < 5; turn++) {
    const { work, whole } = await t.costOf(80);
    all.work.push(...work);
    all.whole.push(...whole);
    g.follow.yaw += 0.8;
  }
  t.press('KeyW', 'keyup');
  t.press('ShiftLeft', 'keyup');
  t.giveClockBack();
  return { entry: t.entry.seconds, ...all };
})()`;

/** Cuánto más lento, en los dos turnos, ya no es casualidad. */
const WORSE = 1.1;

interface Speed {
  entry: number;
  work: number;
  slow: number;
  whole: number;
}
const LABELS: Record<keyof Speed, string> = { entry: 's en entrar', work: 'ms de procesador por cuadro', slow: 'ms en los cuadros más lentos', whole: 'ms por cuadro con la tarjeta' };

const at = (list: number[], share: number): number => [...list].sort((a, b) => a - b)[Math.floor(share * (list.length - 1))];

async function measure(open: () => Promise<Tab>): Promise<Speed> {
  const tab = await open();
  try {
    await wait(5);
    const { entry, work, whole } = await tab.ask<{ entry: number; work: number[]; whole: number[] }>(WALK);
    return { entry, work: at(work, 0.5), slow: at(work, 0.95), whole: at(whole, 0.5) };
  } finally {
    await tab.close();
  }
}

export async function compareSpeed(openBase: () => Promise<Tab>, openNow: () => Promise<Tab>, tell: (what: string, slower: boolean, detail: string) => void): Promise<void> {
  const base: Speed[] = [];
  const now: Speed[] = [];
  for (const [open, list] of [[openBase, base], [openNow, now], [openNow, now], [openBase, base]] as const) list.push(await measure(open));
  for (const [key, label] of Object.entries(LABELS) as [keyof Speed, string][]) {
    const [before, after] = [base, now].map((list) => list.map((speed) => speed[key]));
    const slower = Math.min(...after) > Math.max(...before) * WORSE;
    tell(label, slower, `${before.map((v) => v.toFixed(1)).join(' y ')} → ${after.map((v) => v.toFixed(1)).join(' y ')}`);
  }
}
