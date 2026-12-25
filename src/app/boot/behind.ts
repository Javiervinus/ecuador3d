import * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import type { Aerialways } from '../../world/aerialways';
import { loadBronzes } from '../../world/bronzes';
import { Arrivals } from './arrivals';
import type { City } from './city';
import { wholeMap } from './cityPlan';
import type { Errands } from './errands';
import { prepareRest, uploadAround } from './nearby';
import type { Playing } from './openPlayer';
import type { Stage } from './stage';
import type { StreetLife } from './streetLife';
import type { Tools } from './tools';

interface Parts {
  errands: Errands;
  stage: Stage;
  tools: Tools;
  city: City;
  playing: Playing;
  life: StreetLife;
  /** Aerovía: torres, cables y cabinas que recorren la línea real a su velocidad. */
  cableway(): Promise<Aerialways | null>;
  /** Dónde se empieza. */
  start: { x: number; z: number };
}

/** ¿Algún personaje maneja? */
export const drives = Object.values(game.characters.roster).some((c) => c.abilities.drive);

/**
 * Quién anda por las calles y lo que falta para verlas bien, en el orden en que se hace (en el celular, de a uno): primero lo
 * cercano, detrás de la pantalla de carga, y luego lo demás, ya jugando.
 */
export function workBehind({ errands, stage, tools, city, playing, life, cableway, start }: Parts): void {
  const { scene, programs } = stage;
  const { manifest, uploads, imagery } = tools;
  const { monuments, lamps, palms, glints, late, terrain, water, buildings } = city;
  const { player, driving, figure } = playing;
  const { gate } = game.prewarm;
  const arrivals = new Arrivals({ errands, programs, uploads, scene, late });
  void arrivals.traffic(life.traffic, () => errands.gate.playing).then(() => {
    late.streetsTried = true;
  });
  void arrivals.parked(life.parked);
  void errands.prepare('lights', () =>
    prepareRest({ programs, lamps, monuments, palms, glints, figure, driving: drives ? driving : null, budgetMs: game.streaming.uploadBudgetMs }),
  );
  void errands.prepare('behind', () => uploadAround(scene, uploads, player.position, gate.around));
  // Al final: lo suyo es lo que más pesa de lo cercano, y con internet lento se entra sin esperarlo (`gate.maxMs`).
  void arrivals.people(life.people);
  // El Hemiciclo de La Rotonda, ya hecho. Se espera solo si se entra al lado. Al final de lo cercano: en fila (`inLine`),
  // lo que viene detrás de algo que espera a entrar también esperaría.
  const rotunda = monuments.group.getObjectByName('rotonda')?.position ?? { x: Infinity, z: 0 };
  void errands[Math.hypot(rotunda.x - start.x, rotunda.z - start.z) < gate.bronzes ? 'soon' : 'later'](
    'bronzes',
    () => loadBronzes(uploads),
    async (loaded) => {
      await programs.compile(new THREE.Group().add(loaded.near, loaded.far));
      monuments.setBronzes(loaded);
    },
  );
  // La vista general entró a la mitad de tamaño: el resto pesa tres cuartas partes, y se afina de a poco.
  void errands.later('overview', () => imagery.sharpenOverview(), (whole) => {
    terrain.setFarPhoto(whole);
    water.setPhoto(whole, wholeMap(manifest));
  });
  void arrivals.aerialways(cableway);
  // Horizonte lejano (edificios altos de toda la ciudad), de a poco.
  void errands.later('skyline', () => errands.gate.entered.given.then(() => true), () => buildings.loadSkyline((group) => programs.compile(group)));
}
