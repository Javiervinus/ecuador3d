import { expect, test } from 'vitest';
import { type Counts, compare, countNow, inherit, keptLimits } from './limits';

test('los topes del código solo bajan', () => {
  const { over, under } = compare(countNow(), keptLimits());
  expect(over, 'hay avisos nuevos: `npx oxlint <archivo>` dice dónde').toEqual([]);
  expect(under, 'bajó: corre `npm run limits`').toEqual([]);
});

const kept: Counts = { long: { 'a.ts': 3, 'b.ts': 1 }, any: { 'a.ts': 1 } };
/** Lo que se pasa de los topes, después de mover. */
const over = (now: Counts, before: string[], ...exists: string[]): string[] =>
  compare(now, inherit(now, kept, new Set(before), (file) => exists.includes(file))).over;

test('un archivo movido se lleva sus topes', () => {
  const now = { long: { 'new/a.ts': 3, 'b.ts': 1 }, any: { 'new/a.ts': 1 } };
  expect(over(now, ['a.ts', 'b.ts'], 'new/a.ts', 'b.ts')).toEqual([]);
});

test('moverlo no deja sumarle avisos, ni de otra regla', () => {
  const more = { long: { 'new/a.ts': 4, 'b.ts': 1 }, any: { 'new/a.ts': 1 } };
  const other = { long: { 'a.ts': 3, 'new/b.ts': 1 }, any: { 'a.ts': 1, 'new/b.ts': 1 } };
  expect(over(more, ['a.ts', 'b.ts'], 'new/a.ts', 'b.ts')).not.toEqual([]);
  expect(over(other, ['a.ts', 'b.ts'], 'a.ts', 'new/b.ts')).not.toEqual([]);
});

test('uno que ya estaba, sin avisos, no hereda del que se borró', () => {
  const now = { long: { 'clean.ts': 3, 'b.ts': 1 } };
  expect(over(now, ['a.ts', 'b.ts', 'clean.ts'], 'clean.ts', 'b.ts')).not.toEqual([]);
});

test('dos nuevos no heredan del mismo', () => {
  const now = { long: { 'c.ts': 2, 'd.ts': 2, 'b.ts': 1 } };
  expect(over(now, ['a.ts', 'b.ts'], 'c.ts', 'd.ts', 'b.ts')).toHaveLength(1);
});

test('al mover varios, cada uno encuentra el suyo aunque el primero tome el del otro', () => {
  const now = { long: { 'small.ts': 1, 'big.ts': 3 } };
  expect(over(now, ['a.ts', 'b.ts'], 'small.ts', 'big.ts')).toEqual([]);
});
