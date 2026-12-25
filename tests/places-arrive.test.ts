/**
 * Todos los lugares, de principio a fin, con el índice tal como viaja (`virtual:places`): lo que se sabe de cada uno al abrir
 * tiene que alcanzar para armarlo cuando llega su archivo.
 */
import index from 'virtual:places';
import { expect, test, vi } from 'vitest';
import monumentsConfig from '../config/monuments.json';
import { arriveAt } from './figures';
import { open } from './places';

// Vitest la sube antes de los imports.
vi.mock(import('../src/world/figures'), async (original) => (await import('./figures')).strict(await original()));

const { monuments } = await open('ciudad', monumentsConfig.list, index);
const arrivals = monuments.unseen.map((task, k) => ({ task, id: monuments['arriving'][k].summary.place.id }));

test.each(arrivals)('$id', async ({ id, task }) => {
  const root = monuments.group.getObjectByName(id)!;
  expect(root.children).toHaveLength(0);
  await arriveAt(task);
  expect(root.children.length).toBeGreaterThan(0);
  expect(monuments['extents'].some((extent) => extent.root === root)).toBe(true);
  task.clear!();
});
