import { describe, expect, it } from 'vitest';
import type { Controls } from '../src/core/controls';
import type { Glance } from '../src/meter/glance';
import { type LegResult, type RouteResult, RouteTest } from '../src/meter/route';
import { nextVariant, variantAt } from '../src/meter/variants';
import { verdict as conclude } from '../src/meter/verdict';

const leg = (change: Partial<LegResult>): LegResult => ({ name: 'Caminando', seconds: 14, fps: 60, low: 55, longest: 20, cpu: 3, card: 5, pixelRatio: 2, yielded: 0, quality: { from: { pixelRatio: 2, yielding: 0 }, to: { pixelRatio: 2, yielding: 0 }, changes: 0 }, passes: true, ...change });
const run = (change: Partial<LegResult>, moving: Partial<RouteResult['moving']> = {}, stuck: string[] = []): RouteResult => ({ legs: [leg({}), leg(change)], stuck, moving: { frames: 3000, late: 0, coincidences: [], ...moving } });
const verdict = (result: RouteResult, interval = 1000 / 60): string => conclude(result, interval);
const rates = (change: Partial<LegResult>, ...all: number[]): RouteResult => ({ ...run({}), legs: all.map((fps) => leg({ fps, passes: false, ...change })) });
const share = (name: string, late: number, all: number, loads = false): RouteResult['moving']['coincidences'][number] => ({ name, late, all, loads, unit: '%' });
const hitch = { passes: false, longest: 90 };
const slow = { passes: false, fps: 40 };

describe('the conclusion of the test that walks by itself', () => {
  it('blames nobody when it passes', () => expect(verdict(run({}))).toMatch(/^Va fluido/));
  it('names the one that fills the frame', () => {
    expect(verdict(run({ ...slow, cpu: 4, card: 24 }))).toBe('Lo frena la tarjeta.');
    expect(verdict(run({ ...slow, cpu: 22, card: 6 }))).toBe('Lo frena el procesador.');
  });
  it('does not choose when neither is full, and only suspects a card that comes with a full processor', () => {
    expect(verdict(run({ ...slow, cpu: 22, card: 23 }))).toBe('Lo frena el procesador, y quizá también la tarjeta.');
    expect(verdict(run({ ...slow, cpu: 4, card: 5 }))).toMatch(/^No es claro/);
  });
  it('does not trust a high time of the card alone: in Safari it includes the wait', () => {
    const at45 = { passes: false, fps: 45 };
    expect(verdict(run({ ...at45, card: 17, cpu: 13 }))).toMatch(/^No es claro: el procesador va a medias/);
    expect(verdict(run({ ...at45, card: 22, cpu: 21 }))).toBe('Lo frena el procesador, y quizá también la tarjeta.');
    expect(verdict(run({ ...at45, card: 17, cpu: 4 }))).toBe('Lo frena la tarjeta.');
  });
  it('says it when the browser does not tell the time of the card', () => {
    expect(verdict(run({ ...slow, cpu: 4, card: null }))).toMatch(/^Casi seguro la tarjeta/);
    expect(verdict(run({ ...slow, cpu: 15, card: null }))).toMatch(/^No es claro: el procesador va a medias/);
    expect(verdict(run({ ...slow, cpu: 22, card: null }))).toBe('Lo frena el procesador.');
  });
  it('tells a screen held at 30 from a card that needs two turns of the screen', () => {
    const full = rates({ card: 22, cpu: 4 }, 30, 29.8, 30);
    expect(verdict(full)).toBe('Lo frena la tarjeta.');
    expect(verdict(full, 33.3)).toContain('ahorro de batería');
    expect(verdict(rates({ card: 45 }, 20, 20, 20), 33.3)).toBe('Lo frena la tarjeta.');
  });
  it('counts whole turns of the screen', () => {
    expect(verdict(run({ passes: false, fps: 36.5, card: 21.6, cpu: 4 }))).toBe('Lo frena la tarjeta.');
    expect(verdict(run({ passes: false, fps: 20, card: 45, cpu: 20 }))).toBe('Lo frena la tarjeta.');
    expect(verdict(run({ passes: false, fps: 54, card: 5, cpu: 4 }))).toMatch(/^No es claro/);
  });
  it('finds what comes with the late frames', () => {
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Piezas nuevas', 70, 2, true)] }))).toBe('Se traba al cargar cosas nuevas.');
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Sombra lejana rehecha', 80, 10)] }))).toContain('sombra lejana');
  });
  it('does not blame what happens just as often in all of them', () => {
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Piezas nuevas', 60, 55, true)] }))).toMatch(/^No es claro/);
  });
  it('counts them when they are a handful, and looks for the cause from five on', () => {
    const pieces = (late: number): RouteResult => run(hitch, { late, coincidences: [share('Piezas nuevas', 90, 2, true)] });
    expect(verdict(pieces(4))).toBe('Va casi fluido: 4 tirones en toda la prueba; el peor, de 90 ms.');
    expect(verdict(pieces(0))).toContain('ningún tirón');
    expect(verdict(pieces(1))).toContain('1 tirón en');
    expect(verdict(pieces(6))).toBe('Se traba al cargar cosas nuevas.');
  });
  it('is worth nothing if something stopped the walk', () => expect(verdict(run(slow, {}, ['Caminando']))).toMatch(/^No es claro: algo detuvo/));
});

describe('the tests one after another', () => {
  it('goes round all of them, keeping the rest of the link', () => {
    let href = 'https://example.test/?profile=mobile&medir=ruta&lat=-2.1';
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      const next = nextVariant(href);
      expect(variantAt(new URL(next.href).searchParams)).toBe(next.at);
      ({ href } = next);
      seen.push(new URL(href).search);
    }
    expect(seen).toEqual([
      '?medir=ruta&lat=-2.1&fija=1&profile=mobile',
      '?medir=ruta&lat=-2.1&fija=1&profile=mobile%2Csharp75',
      '?medir=ruta&lat=-2.1&fija=1&mitad=1&profile=mobile',
      '?medir=ruta&lat=-2.1&fija=1&profile=mobile&renderer=webgl2',
      '?medir=ruta&lat=-2.1&profile=mobile',
    ]);
  });
  it('starts by the first one when the link is not one of them', () => {
    const odd = 'https://example.test/?medir=ruta&mitad';
    expect(variantAt(new URL(odd).searchParams)).toBe(-1);
    expect(nextVariant(odd).at).toBe(0);
  });
});

describe('the quality of each leg', () => {
  it('counts every time it gives in and comes back', () => {
    const controls = { code: () => null } as unknown as Controls;
    const walk = new RouteTest({ position: { x: 0, z: 0 }, controls, look: () => {}, speed: () => 10, arrive: () => Promise.resolve(true) });
    const at = (yielding: number): Glance => ({ cpu: 3, draws: 1, uploadedKB: 0, farShadow: false, pieces: 0, programs: 0, pixelRatio: 2, yielding });
    let result: RouteResult | null = null;
    for (let t = 0; !result && t < 400; t += 0.1) result = walk.frame(100, at(t > 20 && t < 25 ? 1 : 0));
    expect(result!.legs[0].quality).toEqual({ from: { pixelRatio: 2, yielding: 0 }, to: { pixelRatio: 2, yielding: 0 }, changes: 2 });
    expect(result!.legs[1].quality.changes).toBe(0);
  });
});
