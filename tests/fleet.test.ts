/** Las carrocerías del tráfico y los estacionados, todas juntas, tal como van a la tarjeta. */
import type * as THREE from 'three/webgpu';
import { beforeEach, expect, test, vi } from 'vitest';
import { atOnce } from '../src/core/pace';
import { yardSteps } from '../src/vehicles/yard';
import { digest, exact } from './fingerprint';

const { path } = vi.hoisted(() => ({ path: { broken: false } }));
vi.mock('../src/core/steadyWorker', () => ({
  SteadyWorker: class {
    onmessage: (event: { data: unknown }) => void = () => {};
    constructor(
      _url: string,
      private readonly lost: (reason: Error) => void,
    ) {}
    post(): void {
      if (path.broken) this.lost(new Error('no llegó'));
      else this.onmessage({ data: structuredClone(atOnce(yardSteps())) });
    }
    terminate(): void {}
  },
}));

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

const lineOf = (name: string, list: Attribute): string => {
  const { array, at } = 'data' in list ? { array: list.data.array, at: ` desde ${list.offset} de a ${list.data.stride}` } : { array: list.array, at: '' };
  return `${name}: ${array.length} en ${array.constructor.name}, de a ${list.itemSize}${list.normalized ? ' (de 0 a 1)' : ''}${at} ${digest(array as ArrayBufferView)}`;
};

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

test.each([
  ['las arma el worker', false],
  ['las arma la página, si el worker no llega', true],
])('todos los tipos y niveles en una sola malla: %s', async (_, broken) => {
  path.broken = broken;
  const [{ garage }, { workHidden }] = [await import('../src/vehicles/fleet'), await import('../src/core/pace')];
  workHidden(1000);
  await garage().joined();
  const { geometry, spans } = garage().yard!;
  const { attributes, index, boundingBox, boundingSphere } = geometry;
  const lines = [
    ...Object.keys(attributes).map((name) => lineOf(name, attributes[name] as Attribute)),
    lineOf('índice', index!),
    `caja y esfera: ${exact([boundingBox, boundingSphere])}`,
    ...[...spans].map(([name, levels]) => `${name}: ${levels.map(({ start, count }) => `${start}+${count}`).join(', ')}`),
  ];
  await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('golden/fleet.txt');
});
