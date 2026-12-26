/** Los bronces ya hechos (pipeline/): llegan después que su lugar, así que su huella va aparte. */
import { readFile } from 'node:fs/promises';
import * as THREE from 'three/webgpu';
import { expect, test } from 'vitest';
import maxximus from '../config/sites/psa-maxximus.json';
import paseo from '../config/sites/psa-paseo.json';
import { type BronzeSet, bronzeMesh } from '../src/world/quarterBronzes';
import { fingerprint } from './fingerprint';
import { distancesOf, eachPlace } from './places';

const { fetch } = globalThis;
const fromRepo: typeof fetch = async (url) => new Response(await readFile(new URL(`../public${new URL(String(url)).pathname}`, import.meta.url)));

/** Los grupos de bronces de un archivo, estén donde estén. */
function setsIn(value: unknown): BronzeSet[] {
  if (!value || typeof value !== 'object') return [];
  return 'figures' in value && 'near' in value ? [value as BronzeSet] : Object.values(value).flatMap(setsIn);
}

test('las estatuas de Puerto Santa Ana', async () => {
  globalThis.fetch = fromRepo;
  const lines = await Promise.all(
    [maxximus, paseo].flatMap(setsIn).map(async (set) => {
      const mesh = await bronzeMesh(set, new THREE.MeshStandardNodeMaterial(), new THREE.Color(set.color));
      mesh.name = set.figures.map((f) => f.id).join(', ');
      return fingerprint(mesh);
    }),
  );
  globalThis.fetch = fetch;
  await expect(lines.join('')).toMatchFileSnapshot('golden/bronzes.txt');
});

const rotonda = (await eachPlace()).find(({ id }) => id === 'rotonda')!;

test('el Hemiciclo queda en su lugar, el de cerca y el de lejos', async () => {
  const place = rotonda;
  const [near, far] = ['cerca', 'lejos'].map((name) => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial()));
    return Object.assign(group, { name });
  });
  let atFirst = '';
  // Se puede dibujar desde aquí, y three.js no vuelve a mirar dónde está lo quieto: ya tiene que estar en su sitio.
  await place.monuments.setBronzes({ near, far, distance: 60 }, async () => {
    atFirst = near.children[0].matrixWorld.elements.join();
    expect([near, far].map((it) => it.visible)).toEqual([false, false]);
    expect(near.children[0].static).toBe(true);
  });
  const root = near.parent!;
  root.updateMatrixWorld(true);
  expect(near.children[0].matrixWorld.elements.join()).toBe(atFirst);
  const at = near.getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(3));
  await expect(`en ${at.join(', ')}\n${distancesOf(place, root)}`).toMatchFileSnapshot('golden/hemicycle.txt');
});
