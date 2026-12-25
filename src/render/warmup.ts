import * as THREE from 'three/webgpu';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { missedDraws } from './three/quickDraw';
import { allCompiled, compiledInSight, drawUntilWritten, isEntering } from './three/shortcuts';

/** Escena mínima con el sol y una superficie que recibe su sombra: sin ella no se dibuja el mapa. */
interface Stage {
  scene: THREE.Scene;
  sun: SunLight;
  receiver: THREE.Mesh;
}

const stages = new WeakMap<THREE.WebGPURenderer, Stage>();

/** Se arma una vez: sus shaders sirven para todas las veces que se compile algo de antemano. */
function stageOf(renderer: THREE.WebGPURenderer): Stage {
  let stage = stages.get(renderer);
  if (stage) return stage;
  const scene = new THREE.Scene();
  const sun = new SunLight();
  sun.castShadow = true;
  const receiver = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial());
  receiver.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  receiver.receiveShadow = true;
  receiver.frustumCulled = false;
  scene.add(sun, receiver);
  stage = { scene, sun, receiver };
  stages.set(renderer, stage);
  return stage;
}

/** Lo que no cuenta para three.js al decidir si dos materiales comparten shader (RenderObject.getMaterialCacheKey). */
const ASIDE = /^(is[A-Z]|_)|^(visible|version|uuid|name|opacity|userData)$/;

/** Lo que distingue el shader de un material del de otro de su clase, con el criterio de three.js. */
function programOf(material: THREE.Material): string {
  const key: unknown[] = [material.type, material.customProgramCacheKey()];
  for (const [name, value] of Object.entries(material)) {
    if (ASIDE.test(name)) continue;
    // De un número importa si es cero; de una textura, que esté.
    if (typeof value === 'number') key.push(name === 'side' ? value : value !== 0);
    else key.push(typeof value === 'object' && value !== null ? '{}' : value);
  }
  return key.join();
}

/**
 * Compila los shaders de `root` aunque esté escondido o fuera de la vista: `renderer.compileAsync`
 * solo mira lo que se vería desde la cámara, y el resto se compilaba al aparecer y trababa la imagen.
 * Basta una pieza de cada clase: mismo shader y mismos datos por vértice.
 */
export function compileUnseen(renderer: THREE.WebGPURenderer, root: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
  return askUnseen(renderer, root, camera, scene, isEntering()).then(compiledInSight);
}

/**
 * Lo mismo, hasta que quedan pedidos: la tarjeta gráfica los compila mientras aquí se sigue con otra cosa. Con `keep`,
 * se dibujan una vez antes de entrar (`drawUnseen`).
 */
export function askUnseen(renderer: THREE.WebGPURenderer, root: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene, keep = false): Promise<void> {
  const saved: { o: THREE.Object3D; visible: boolean; frustumCulled: boolean; layers: number }[] = [];
  const kinds = new Set<string>();
  root.traverse((o) => {
    saved.push({ o, visible: o.visible, frustumCulled: o.frustumCulled, layers: o.layers.mask });
    o.visible = true;
    o.frustumCulled = false;
    const { geometry, material } = o as THREE.Mesh;
    if (!geometry) return;
    const materials = Array.isArray(material) ? material : [material];
    const kind = [o.type, o.receiveShadow, !!geometry.index, ...Object.keys(geometry.attributes), ...materials.map(programOf)].join();
    const known = kinds.has(kind);
    o.layers.mask = known ? 0 : camera.layers.mask;
    kinds.add(kind);
    if (keep && !known) unseen.add(o as THREE.Mesh);
  });
  // La lista de lo que hay que compilar se arma antes de la primera espera.
  const done = renderer.compileAsync(root, camera, scene);
  for (const { o, visible, frustumCulled, layers } of saved) {
    o.visible = visible;
    o.frustumCulled = frustumCulled;
    o.layers.mask = layers;
  }
  return done;
}

/** Lo que se preparó detrás de la pantalla de carga y todavía no sale en ningún dibujo: una pieza de cada clase. */
const unseen = new Set<THREE.Mesh>();
export const stillUnseen = (): boolean => unseen.size > 0;

/** Lo que no se estrenó antes de entrar se estrena al aparecer. */
export const forgetUnseen = (): void => unseen.clear();

/**
 * Dibuja un cuadro del juego con todo eso a la vista, esté donde esté, y lo deja como estaba. Un programa pedido no
 * siempre está listo: Safari lo termina en su primer dibujo, y ahí se traba. Aquí ese dibujo pasa detrás de la pantalla
 * de carga, con sus sombras y en la misma imagen que el juego. Se repite hasta que no falte ninguno.
 */
export function drawUnseen(scene: THREE.Scene, draw: () => void): void {
  const undo: (() => void)[] = [];
  for (const mesh of unseen) {
    const { frustumCulled } = mesh;
    mesh.frustumCulled = false;
    undo.push(() => (mesh.frustumCulled = frustumCulled));
    const { count } = mesh as THREE.InstancedMesh;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh && !count) {
      (mesh as THREE.InstancedMesh).count = 1;
      undo.push(() => ((mesh as THREE.InstancedMesh).count = count));
    }
    const { geometry } = mesh as THREE.Mesh<THREE.InstancedBufferGeometry>;
    if (geometry.isInstancedBufferGeometry && !geometry.instanceCount) {
      geometry.instanceCount = 1;
      undo.push(() => (geometry.instanceCount = 0));
    }
    let top: THREE.Object3D = mesh;
    for (let o: THREE.Object3D | null = mesh; o; o = o.parent) {
      top = o;
      if (o.visible) continue;
      const hidden = o;
      hidden.visible = true;
      undo.push(() => (hidden.visible = false));
    }
    if (top !== scene) {
      scene.add(top);
      undo.push(() => scene.remove(top));
    }
  }
  const missed = missedDraws();
  try {
    draw();
  } finally {
    for (const back of undo.reverse()) back();
  }
  if (missedDraws() === missed) unseen.clear();
}

/**
 * Compila de antemano los shaders de profundidad (los que dibujan el mapa de sombras) de
 * objetos que todavía no han salido en pantalla. `renderer.compileAsync` solo compila los
 * materiales propios del objeto; las variantes de sombra (instanciadas, con esqueleto…) se
 * crean recién en el primer frame en que el objeto proyecta sombra y traban la imagen.
 * Aquí se dibujan una vez en el mapa de sombras de un render de 1×1 fuera de pantalla, donde los
 * objetos mismos no se dibujan (sus shaders de fuera de la pantalla no sirven para otra cosa). La
 * primera vez solo se piden los programas (ya jugando, los que alcanzan en cada cuadro: todos en uno lo
 * trababan); la segunda, ya listos, se dibuja.
 */
export async function warmShadowPrograms(
  renderer: THREE.WebGPURenderer,
  camera: THREE.Camera,
  objects: THREE.Object3D[],
  shadowMapSize: number,
): Promise<void> {
  const draw = (): void => drawShadows(renderer, camera, objects, shadowMapSize);
  await drawUntilWritten(draw);
  await allCompiled();
  draw();
}

function drawShadows(renderer: THREE.WebGPURenderer, camera: THREE.Camera, objects: THREE.Object3D[], shadowMapSize: number): void {
  const { scene, sun, receiver } = stageOf(renderer);
  sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);

  const saved = objects.map((o) => ({ o, parent: o.parent, position: o.position.clone(), visible: o.visible }));
  for (const { o } of saved) {
    scene.add(o);
    o.position.set(0, 0, 0);
    o.visible = true;
  }
  const target = new THREE.RenderTarget(1, 1);
  const previous = renderer.getRenderTarget();
  const previousFunction = renderer.getRenderObjectFunction();
  renderer.setRenderTarget(target);
  renderer.setRenderObjectFunction((object, ...rest) => {
    if (object === receiver) renderer.renderObject(object, ...rest);
  });
  try {
    renderer.render(scene, camera);
  } finally {
    renderer.setRenderObjectFunction(previousFunction);
    renderer.setRenderTarget(previous);
    for (const { o, parent, position, visible } of saved) {
      scene.remove(o);
      parent?.add(o);
      o.position.copy(position);
      o.visible = visible;
    }
    target.dispose();
  }
}
