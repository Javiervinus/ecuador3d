/** Las carrocerías del tráfico y los estacionados, todas juntas, tal como van a la tarjeta. */
import type * as THREE from 'three/webgpu';
import { expect, test } from 'vitest';
import { workHidden } from '../src/core/pace';
import { garage } from '../src/vehicles/fleet';
import { digest, exact } from './fingerprint';

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

const lineOf = (name: string, list: Attribute): string => {
  const { array, at } = 'data' in list ? { array: list.data.array, at: ` desde ${list.offset} de a ${list.data.stride}` } : { array: list.array, at: '' };
  return `${name}: ${array.length} en ${array.constructor.name}, de a ${list.itemSize}${list.normalized ? ' (de 0 a 1)' : ''}${at} ${digest(array as ArrayBufferView)}`;
};

test('todos los tipos y niveles en una sola malla', async () => {
  workHidden(1000);
  await garage().joined();
  workHidden(null);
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
