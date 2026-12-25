import { describe, expect, it } from 'vitest';
import type { LegResult, RouteResult } from '../src/meter/route';
import { verdict } from '../src/meter/verdict';

const leg = (change: Partial<LegResult>): LegResult => ({ name: 'Caminando', seconds: 14, fps: 60, low: 55, longest: 20, cpu: 3, card: 5, pixelRatio: 2, yielded: 0, passes: true, ...change });
const run = (change: Partial<LegResult>, moving: Partial<RouteResult['moving']> = {}, stuck: string[] = []): RouteResult => ({ legs: [leg({}), leg(change)], stuck, moving: { frames: 3000, late: 0, coincidences: [], ...moving } });
const share = (name: string, late: number, all: number, loads = false): RouteResult['moving']['coincidences'][number] => ({ name, late, all, loads, unit: '%' });
const hitch = { passes: false, longest: 90 };
const slow = { passes: false, fps: 40 };

describe('the conclusion of the test that walks by itself', () => {
  it('blames nobody when it passes', () => expect(verdict(run({}))).toMatch(/^Va fluido/));
  it('names the one that fills the frame', () => {
    expect(verdict(run({ ...slow, cpu: 4, card: 24 }))).toBe('Lo frena la tarjeta.');
    expect(verdict(run({ ...slow, cpu: 22, card: 6 }))).toBe('Lo frena el procesador.');
  });
  it('does not choose when both are full, or neither', () => {
    expect(verdict(run({ ...slow, cpu: 22, card: 23 }))).toMatch(/^No es claro/);
    expect(verdict(run({ ...slow, cpu: 4, card: 5 }))).toMatch(/^No es claro/);
  });
  it('says it when the browser does not tell the time of the card', () => {
    expect(verdict(run({ ...slow, cpu: 4, card: null }))).toMatch(/^Casi seguro la tarjeta/);
    expect(verdict(run({ ...slow, cpu: 15, card: null }))).toMatch(/^No es claro: este navegador/);
    expect(verdict(run({ ...slow, cpu: 22, card: null }))).toBe('Lo frena el procesador.');
  });
  it('tells a screen held at 30 from a slow phone', () => {
    const at = (...rates: number[]): RouteResult => ({ ...run({}), legs: rates.map((fps) => leg({ fps, passes: false })) });
    expect(verdict(at(30, 29.8, 30))).toContain('ahorro de batería');
    expect(verdict(at(60, 30, 30))).not.toContain('ahorro de batería');
  });
  it('finds what comes with the late frames', () => {
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Piezas nuevas', 70, 2, true)] }))).toBe('Se traba al cargar cosas nuevas.');
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Sombra lejana rehecha', 80, 10)] }))).toContain('sombra lejana');
  });
  it('does not blame what happens just as often in all of them, nor a couple of frames', () => {
    expect(verdict(run(hitch, { late: 20, coincidences: [share('Piezas nuevas', 60, 55, true)] }))).toMatch(/^No es claro/);
    expect(verdict(run(hitch, { frames: 100, late: 2, coincidences: [share('Piezas nuevas', 100, 2, true)] }))).toMatch(/^No es claro/);
  });
  it('does not make a handful of late frames a problem', () => expect(verdict(run(hitch, { late: 6, coincidences: [share('Piezas nuevas', 90, 2, true)] }))).toMatch(/^Va casi fluido/));
  it('is worth nothing if something stopped the walk', () => expect(verdict(run(slow, {}, ['Caminando']))).toMatch(/^No es claro: algo detuvo/));
});
