import * as THREE from 'three/webgpu';
import { paced } from '../../core/pace';
import type { MaterialStep } from '../../render/materialArray';
import type { Programs } from '../../render/programs';
import type { Uploads } from '../../render/uploads';
import type { Driving } from '../../vehicles/driving';
import type { Palms } from '../../world/palms';
import type { StreetLamps } from '../../world/streetLamps';
import type { WaterGlints } from '../../world/waterGlints';
import type { Figure } from '../figure';
import type { EntryGate } from './entryGate';
import type { MaterialTurns } from './materialTurns';

/*
 * Lo que se prepara con la primera imagen lista y la pantalla de carga puesta: lo que ya está en la ciudad y aparece al
 * girar, al anochecer o al subirse al carro.
 */

interface Placed {
  readonly group: THREE.Object3D;
}

interface Warmed {
  warm(prepare: (group: THREE.Object3D) => Promise<void>): Promise<void>;
}

/**
 * Lo que aparece con solo girar: los lugares modelados, las lagunas (`placed`) y lo de las veredas (`streets`). Va antes
 * que el tráfico y la gente: sus shaders se escribían al darles la vista, varios de más de 100 ms seguidos.
 */
export async function prepareAround(programs: Programs, placed: readonly Placed[], streets: readonly (Warmed | null)[]): Promise<void> {
  for (const { group } of placed) await programs.compile(group);
  // En el centro casi no hay cables, paraderos ni puestos: sin esto se compilaban al entrar manejando a un barrio.
  for (const it of streets) await it?.warm((group) => programs.whole(group));
}

/**
 * Las texturas grandes van por su lado, apenas bajan: se convierten en un worker y suben por partes, y en fila esperaban
 * a los programas de todo lo demás. Las de `nearby` se esperan para entrar; el resto se afina ya jugando.
 */
export async function bringTextures(entry: EntryGate, materials: MaterialTurns, nearby: readonly MaterialStep[]): Promise<void> {
  entry.expect(nearby.length);
  await entry.first.given;
  for (const step of nearby) {
    await materials.bring(step);
    entry.finish();
  }
  await entry.entered.given;
  await materials.bring('fine');
}

interface Rest {
  programs: Programs;
  lamps: StreetLamps | null;
  monuments: Placed;
  palms: Palms | null;
  glints: WaterGlints | null;
  figure: Figure;
  /** `null`: ningún personaje maneja. */
  driving: Driving | null;
  /** Cuánto se puede ocupar de cada cuadro (ms). */
  budgetMs: number;
}

/** El carro, los otros personajes, las luces de noche y sus sombras: que usarlos no dé tirones. */
export async function prepareRest({ programs, lamps, monuments, palms, glints, figure, driving, budgetMs }: Rest): Promise<void> {
  const unseen: THREE.Object3D[] = [figure.gliderOf(figure.avatar)];
  for (const it of [lamps, monuments, palms]) if (it) unseen.push(it.group);
  // De día, la luz de los postes en el suelo y en el río se prepara recién ahora.
  for (const work of [lamps?.prepareNight(), glints?.prepare()]) if (work) await paced(work, budgetMs);
  for (const it of [lamps, palms, glints]) if (it) await programs.compile(it.group);
  const car = driving ? await driving.prewarm(programs) : null;
  await programs.compile(figure.avatar.root);
  if (car && !driving?.active) unseen.push(car);
  await programs.shadows(unseen);
}

/** Lo de alrededor sube entero, también lo que queda a la espalda: sin esto subía al girar, con la imagen a la vista. */
export async function uploadAround(scene: THREE.Scene, uploads: Uploads, at: THREE.Vector3, reach: number): Promise<void> {
  const sphere = new THREE.Sphere();
  const close: THREE.Object3D[] = [];
  scene.traverseVisible((o) => {
    const bounds = (o as THREE.Mesh).geometry?.boundingSphere;
    if (bounds && sphere.copy(bounds).applyMatrix4(o.matrixWorld).distanceToPoint(at) < reach) close.push(o);
  });
  for (const o of close) {
    // Con un viaje de por medio, lo que quedó atrás ya se soltó.
    let top = o;
    while (top.parent) top = top.parent;
    if (top === scene) await uploads.tree(o);
  }
}
