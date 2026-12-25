import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { afterEach, expect, test, vi } from 'vitest';
import game from '../config/game.json';
import { Now } from '../src/app/play/frame';
import { followSize } from '../src/app/play/followSize';
import { type Row, World } from '../src/app/play/world';
import { Course } from '../src/core/course';

/*
 * Un cuadro del juego sin ciudad: en qué orden se pone al día el mundo, qué queda quieto en pausa, y la imagen que sigue a
 * la ventana.
 */

afterEach(() => vi.unstubAllGlobals());

const blocker = { x: 1, z: 2 } as never;

function openNow(peopleStop = true): Now {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 12, 0);
  return new Now({
    camera,
    player: new Vector3(3, 7, 4),
    course: new Course(game.streaming),
    floor: (x) => (x ? 5 : 2),
    hours: () => 13,
    blockers: () => [blocker],
    peopleStop: () => peopleStop,
  });
}

test('jugando pasan todas las filas, en el orden en que se dan', () => {
  const done: string[] = [];
  const row = (name: string, paused?: true): Row => ({ name, paused, update: ({ dt }) => void done.push(`${name} ${dt}`) });
  const world = new World(openNow(), [row('sky', true), row('cars'), row('river', true)]);
  world.update(0.02);
  expect(done.splice(0)).toEqual(['sky 0.02', 'cars 0.02', 'river 0.02']);
  world.show();
  expect(done, 'en pausa, solo las que lo dicen, y nada avanza').toEqual(['sky 0', 'river 0']);
});

test('en pausa el mundo se queda en el segundo en que iba, y de ahí sigue', () => {
  const now = openNow();
  now.advance(0.02);
  now.advance(0.03);
  // Los reflejos del río se dibujan también en pausa: si el tiempo volviera a cero, saltarían.
  expect(now.hold().time).toBeCloseTo(0.05);
  expect(now.advance(0.05).time).toBeCloseTo(0.1);
});

test('cada uno mide su altura desde su propio suelo', () => {
  const now = openNow().advance(0.02);
  expect([now.cameraHeight, now.playerHeight]).toEqual([10, 2]);
});

test('la gente se detiene ante quien juega solo si el ajuste está puesto; los carros, siempre', () => {
  const [stops, passes] = [openNow(true).advance(0.02), openNow(false).advance(0.02)];
  expect([stops.inTheWay, stops.blockers]).toEqual([[blocker], [blocker]]);
  expect([passes.inTheWay, passes.blockers]).toEqual([[], [blocker]]);
});

/** Una ventana de `width` × `height` que puede cambiar, y las veces que hubo que volver a dibujar. */
function openWindow(width: number, height: number): { frame: { clientWidth: number; clientHeight: number }; resized: () => void; follow: (camera: PerspectiveCamera) => () => number } {
  const frame = { clientWidth: width, clientHeight: height };
  let listener = (): void => {};
  vi.stubGlobal('window', { addEventListener: (_: string, heard: () => void) => (listener = heard) });
  const quality = { resize: (_w: number, _h: number, changed: () => void) => changed() };
  return {
    frame,
    resized: () => listener(),
    follow: (camera) => {
      let redraws = 0;
      followSize(frame as HTMLElement, camera, quality as never, () => redraws++);
      return () => redraws;
    },
  };
}

test('si el teléfono giró mientras cargaba, la imagen ya sale con la forma nueva', () => {
  const camera = new PerspectiveCamera(60, 393 / 852);
  const redraws = openWindow(852, 393).follow(camera);
  expect(redraws()).toBe(1);
  expect(camera.aspect).toBeCloseTo(852 / 393);
});

test('si no cambió, no se rehace nada hasta que cambie', () => {
  const camera = new PerspectiveCamera(60, 393 / 852);
  const page = openWindow(393, 852);
  const redraws = page.follow(camera);
  expect(redraws()).toBe(0);
  Object.assign(page.frame, { clientWidth: 852, clientHeight: 393 });
  page.resized();
  expect(redraws()).toBe(1);
  expect(camera.aspect).toBeCloseTo(852 / 393);
});
