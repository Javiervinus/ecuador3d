/**
 * El juego jugado solo, en las dos versiones: caminar, correr, saltar, chocar, manejar, volar, pausar, abrir el mapa,
 * buscar y viajar. Los cuadros duran siempre 1/60 s, así que dos versiones iguales escriben los mismos números.
 */
import type { Tab } from './browser.ts';

export interface PlayResult {
  step: string;
  problems: string[];
  seconds: number;
}

/** Lo que corre en la página: lee `here`, `t` (`__test`) y `g` (`__gye`), y anota con `note`. Un `need` falso es un error. */
const STEPS: Record<string, string> = {
  caminar: `
    await stand(-700, 1730, 0.7);
    const from = where();
    t.press('KeyW', 'keydown');
    await t.step(120, every(15, note));
    need(away(from) > 1.5, 'caminando dos segundos no se movió');
    t.press('ShiftLeft', 'keydown');
    const run = where();
    await t.step(120, every(15, note));
    need(away(run) > away(from) / 3, 'corriendo no avanza');
    t.press('ShiftLeft', 'keyup');
    t.press('KeyW', 'keyup');
    await t.step(40, every(10, note));
    need(onGround(), 'terminó de caminar fuera del piso');`,
  saltar: `
    await stand(-700, 1730, 0.7);
    const floor = where()[1];
    t.press('Space', 'keydown');
    let top = floor;
    await t.step(20, () => (top = Math.max(top, where()[1])));
    t.press('Space', 'keyup');
    await t.step(100, every(20, note));
    need(top - floor > 0.3, 'no saltó');
    need(onGround(), 'no volvió al piso');`,
  chocar: `
    for (const [x, z, yaw] of [[-880, 2239, Math.PI / 2], [-1000, 1902, 0], [-1000, 1902, Math.PI]]) {
      await stand(x, z, yaw);
      t.press('KeyW', 'keydown');
      await t.step(240, every(40, note));
      t.press('KeyW', 'keyup');
      await t.step(20);
      note();
    }`,
  manejar: `
    // El tráfico va al azar y puede ocupar el sitio donde aparece el carro.
    const traffic = g.traffic(), most = traffic.cfg.maxVehicles;
    traffic.cfg.maxVehicles = 0;
    traffic.clear();
    ending(() => (traffic.cfg.maxVehicles = most));
    for (const [x, z] of [[-687.4, 357.81], [-692.6, 362.19]]) {
      if (g.driving.active) break;
      await stand(x, z, 0.7);
      await t.tap('KeyF');
    }
    need(g.driving.active, 'no se subió al carro');
    if (!g.driving.active) return;
    const from = where();
    t.press('KeyW', 'keydown');
    await t.step(180, every(20, note));
    t.press('KeyA', 'keydown');
    await t.step(45, every(15, note));
    t.press('KeyA', 'keyup');
    t.press('KeyW', 'keyup');
    need(away(from) > 5, 'el carro no avanzó');
    t.press('Space', 'keydown');
    await t.step(240, every(40, note));
    t.press('Space', 'keyup');
    need(Math.abs(g.driving.car.speed) < 0.5, 'el carro no frena');
    await t.tap('KeyF');
    await t.step(30, every(10, note));
    need(!g.driving.active, 'no se bajó del carro');`,
  pantallas: `
    t.giveClockBack();
    for (const [key, want] of [['Escape', 'pause'], ['Escape', 'play'], ['KeyM', 'map'], ['KeyM', 'play']]) {
      t.press(key, 'keydown');
      await t.pause(0.3);
      t.press(key, 'keyup');
      await t.pause(0.5);
      say(key, g.screen(), g.bigMap.isOpen);
      if (want !== 'map') need(g.screen() === want, key + ': la pantalla quedó en ' + g.screen());
      else need(g.bigMap.isOpen, 'M no abrió el mapa');
    }
    need(!g.bigMap.isOpen, 'el mapa no se cerró');`,
  buscar: `
    t.giveClockBack();
    for (const text of ['-2.1930, -79.8800', 'Plaza Rocafuerte']) {
      const found = await g.search.resolve(text).catch((err) => String(err.message));
      need(typeof found === 'object', 'no encontró «' + text + '»: ' + found);
      say(text, found.x, found.z, found.label);
    }`,
  viajar: `
    t.giveClockBack();
    for (const [x, z] of [[-413, 973.5], [-1000, 1902], [-5056, 2329]]) {
      await g.teleport(x, z);
      await t.settled(2, 30);
      const [px, py, pz] = where();
      need(Math.hypot(px - x, pz - z) < 60, 'llegó a ' + Math.hypot(px - x, pz - z).toFixed(0) + ' m de donde iba');
      need(Number.isFinite(py), 'quedó sin altura');
      say('en', px, py, pz, look(px, pz));
    }`,
};

/** Lo que comparten todos los pasos. Las respuestas del mundo alrededor se resumen: si un muro falta, cambian. */
const SETUP = `
  const g = window.__gye, t = window.__test, notes = [], problems = [], undos = [];
  const round = (v) => (typeof v === 'number' ? +v.toFixed(3) : v);
  const say = (...v) => notes.push(v.map(round).join(' '));
  const where = () => (g.driving.active ? g.driving.car.position : g.player.position).toArray();
  const away = (from) => Math.hypot(where()[0] - from[0], where()[2] - from[2]);
  const note = () => say(g.player.mode, ...where(), ...g.follow.camera.position.toArray(), g.driving.active ? g.driving.car.speed : g.player.facing);
  const every = (n, tell) => { let k = 0; return () => k++ % n === 0 && tell(); };
  const ending = (undo) => void undos.push(undo);
  const need = (ok, what) => void (ok || problems.push(what));
  const onGround = () => { const [x, y, z] = where(); return Math.abs(y - g.player.groundAt(x, z, y + 1)) < 0.3; };
  const look = (x, z) => {
    let hash = 5381;
    const world = g.player.world;
    for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) {
      const [px, pz] = [x + i * 2.3, z + j * 2.3], y = world.terrainAt(px, pz) + 1, hit = world.buildingAt(px, pz, y);
      for (const v of [y, world.deckAt(px, pz, y), world.wallTop(px, pz, y), hit ? hit.y1 : 0, world.waterAt?.(px, pz) ?? 0]) for (const c of String(round(v))) hash = ((hash * 33) ^ c.charCodeAt(0)) >>> 0;
    }
    return hash.toString(16);
  };
  const stand = async (x, z, yaw) => {
    t.giveClockBack();
    await g.teleport(x, z);
    await t.settled(1.5, 30);
    await t.takeClock();
    g.player.teleport(x, z);
    g.player.velocity.set(0, 0, 0);
    g.player.facing = g.follow.yaw = yaw;
    g.follow.snap();
    await t.step(30);
    say('en pie', ...where(), look(x, z));
  };`;

interface Told {
  notes: string[];
  problems: string[];
}

const run = (tab: Tab, body: string): Promise<Told> =>
  tab.ask(`(async () => { ${SETUP}
    try { await (async () => { ${body} })(); } catch (err) { problems.push(String(err.stack ?? err).slice(0, 300)); }
    for (const undo of undos) undo();
    t.giveClockBack();
    return { notes, problems };
  })()`);

/** El primer renglón en que una versión hizo otra cosa que la otra. */
function firstChange(before: string[], now: string[]): string | null {
  const k = Math.max(before.length, now.length);
  for (let i = 0; i < k; i++) if (before[i] !== now[i]) return `renglón ${i + 1} de ${k}\n      antes: ${before[i] ?? 'nada'}\n      ahora: ${now[i] ?? 'nada'}`;
  return null;
}

export async function comparePlay(tabs: Tab[], tell: (result: PlayResult) => void): Promise<void> {
  const both = (body: string): Promise<Told[]> => Promise.all(tabs.map((tab) => run(tab, body)));
  // La gente y los carros van al azar.
  await both(`g.setScreen('play'); g.settings.set('cars', false); g.settings.set('people', false); await g.shots.preset('noon');`);
  for (const [step, body] of Object.entries(STEPS)) {
    const start = Date.now();
    const [before, now] = await both(body);
    const change = firstChange(before.notes, now.notes);
    tell({ step, problems: [...now.problems, ...(change ? [`se juega distinto: ${change}`] : [])], seconds: Math.round((Date.now() - start) / 1000) });
  }
}
