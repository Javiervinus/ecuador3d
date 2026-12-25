import { Group, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { expect, test } from 'vitest';
import { askAsTheyArrive } from '../src/app/boot/firstPrograms';
import { Coming } from '../src/core/coming';
import { once } from '../src/core/once';

/* Lo que ordena la entrada: lo que se hace una vez, lo que está en camino, y qué programas se piden al llegar cada pieza. */

test('lo que se hace una vez se hace al pedirlo, y después es lo mismo', () => {
  let made = 0;
  const get = once(() => ({ nth: ++made }));
  expect(made).toBe(0);
  expect(get()).toBe(get());
  expect(made).toBe(1);
});

test('una vez vale también para lo que no trae nada', () => {
  let made = 0;
  const get = once(() => (made++, null));
  expect([get(), get(), made]).toEqual([null, null, 1]);
});

test('de lo que está en camino se sabe si llegó, aunque haya llegado vacío', async () => {
  const [full, empty] = [new Coming(Promise.resolve(7)), new Coming(Promise.resolve(null))];
  expect([full.here, full.now, empty.here]).toEqual([false, null, false]);
  await Promise.all([full.job, empty.job]);
  expect([full.here, full.now]).toEqual([true, 7]);
  expect([empty.here, empty.now]).toEqual([true, null]);
});

/** Un grupo con una pieza por material, y los que se piden al llegar `later`. */
function asked(pieces: 'alike' | 'mixed', first: Mesh[], later: Mesh[]): Mesh[] {
  const compiled: Mesh[] = [];
  const group = new Group().add(...first);
  askAsTheyArrive({ compile: async (piece: Mesh) => void compiled.push(piece) } as never, [[group, pieces]]);
  for (const it of later) group.add(it);
  return compiled;
}

const wall = (): Mesh => new Mesh(undefined, new MeshStandardNodeMaterial());

test('de un grupo parejo se pide una sola pieza, esté o llegue después', () => {
  const [a, b, c] = [wall(), wall(), wall()];
  expect(asked('alike', [a, b], [c])).toEqual([a]);
  expect(asked('alike', [], [b, c])).toEqual([b]);
});

test('de uno mezclado, una por cada clase de material', () => {
  const [a, b, c] = [wall(), wall(), new Mesh(undefined, new MeshBasicNodeMaterial())];
  expect(asked('mixed', [a], [b, c])).toEqual([a, c]);
});
