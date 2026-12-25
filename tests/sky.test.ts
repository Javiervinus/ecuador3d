import * as THREE from 'three/webgpu';
import { expect, test, vi } from 'vitest';
import renderConfig from '../config/render.json';
import tunnels from '../config/tunnels.json';
import { Environment } from '../src/render/environment';
import { TimeOfDay } from '../src/render/timeOfDay';
import { type Node, tsl } from '../src/render/tsl';

/*
 * La luz del cielo a cada hora. Lo que está quieto no se vuelve a repasar (render/observer.ts): la fuerza de esa luz tiene que
 * ir en el mapa que leen todos. Cuando iba en `scene.environmentIntensity`, pasar de noche a mediodía sin moverse dejaba el
 * suelo más claro que entrar a mediodía. Aquí no hay tarjeta gráfica: de cada mapa se lleva solo cuánta luz tiene.
 */

/** Cuánta luz tiene cada mapa; la del cielo recién capturado, sin la fuerza de la hora, es 1. */
const light = new Map<unknown, number>();

vi.mock('three/webgpu', async (original) => {
  const three = await original<typeof THREE>();
  class PMREMGenerator {
    fromCubemap(_: unknown, into = new three.RenderTarget()): THREE.RenderTarget {
      light.set(into.texture, 1);
      return into;
    }
  }
  return { ...three, PMREMGenerator };
});

/** Lo que lee el fundido, en el orden en que lo escribe: sus mapas, o sus números. */
function parts(material: unknown, kind: 'isTextureNode' | 'isUniformNode'): unknown[] {
  const found: unknown[] = [];
  const look = (node: Node): void => {
    if (node[kind] && (kind === 'isTextureNode' || !node.isTextureNode)) found.push(node.value);
    for (const child of node.getChildren()) look(child);
  };
  look((material as Node).fragmentNode);
  return found;
}

/** Dibuja solo el fundido de los mapas: lee con qué quedó puesto. */
function fakeRenderer(): THREE.WebGPURenderer {
  let target: THREE.RenderTarget | null = null;
  const known = {
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.RenderTarget | null) => (target = next),
    render: (what: THREE.Object3D) => {
      const { material } = what as THREE.Mesh;
      if ((material as THREE.Material | undefined)?.name !== 'environment-blend') return;
      const [from, to] = parts(material, 'isTextureNode').map((map) => light.get(map)!);
      const [t, strength] = parts(material, 'isUniformNode') as number[];
      light.set(target!.texture, (from * (1 - t) + to * t) * strength);
    },
  };
  return new Proxy(known, { get: (own, key) => own[key as keyof typeof own] ?? (() => null) }) as never;
}

const { lat, lon } = { lat: -2.19, lon: -79.89 };
const daytime = (id: string): TimeOfDay => {
  const hours = new TimeOfDay({ ...renderConfig.timeOfDay, default: id }, lat, lon);
  expect(hours.current.id).toBe(id);
  return hours;
};

function openSky(id: string): { env: Environment; scene: THREE.Scene; hours: TimeOfDay; seen: () => number } {
  const scene = new THREE.Scene();
  const hours = daytime(id);
  const env = new Environment(scene, fakeRenderer(), renderConfig as never, { lat, lon }, hours.celestial, hours.instant);
  return { env, scene, hours, seen: () => light.get(scene.environment)! };
}

/** Pasa a otra hora de una vez, como la elige el reloj con el time-lapse terminado. */
function goTo(env: Environment, from: TimeOfDay, id: string): TimeOfDay {
  const next = daytime(id);
  env.beginTransition(from.celestial, from.instant, next.celestial, next.instant);
  env.apply(next.celestial, next.instant);
  env.blend(1);
  return next;
}

const HOURS = renderConfig.timeOfDay.presets.map(({ id }) => id);

test.each(HOURS)('llegar a la hora «%s» desde cualquier otra deja la misma luz que entrar a esa hora', (id) => {
  const direct = openSky(id).seen();
  for (const other of HOURS) {
    const { env, hours, seen } = openSky(other);
    goTo(env, hours, id);
    expect(seen(), `desde ${other}`).toBeCloseTo(direct, 6);
  }
});

test('las horas no alumbran lo mismo: si no, lo de arriba no probaría nada', () => {
  expect(new Set(HOURS.map((id) => openSky(id).seen().toFixed(3))).size).toBeGreaterThan(1);
});

test('empezar un cambio de hora no da un salto', () => {
  const { env, hours, seen } = openSky(HOURS[0]);
  const before = seen();
  const next = daytime(HOURS.at(-1)!);
  env.beginTransition(hours.celestial, hours.instant, next.celestial, next.instant);
  env.blend(0);
  expect(seen()).toBeCloseTo(before, 6);
});

test('un túnel oscurece solo a lo que pasa por él', () => {
  const { env, scene } = openSky(HOURS[0]);
  const reach = (object: { static: boolean }): number => {
    const { materialEnvIntensity } = tsl;
    materialEnvIntensity.update({ object, scene, material: {} });
    return materialEnvIntensity.value;
  };
  expect([reach({ static: true }), reach({ static: false })]).toEqual([1, 1]);
  env.indoors = 1;
  expect(reach({ static: true })).toBe(1);
  expect(reach({ static: false })).toBeCloseTo(tunnels.light.ambient.inside);
});
