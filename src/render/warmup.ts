import * as THREE from 'three/webgpu';
import { SunLight } from 'three/addons/lights/SunLight.js';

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

/**
 * Compila de antemano los shaders de profundidad (los que dibujan el mapa de sombras) de
 * objetos que todavía no han salido en pantalla. `renderer.compileAsync` solo compila los
 * materiales propios del objeto; las variantes de sombra (instanciadas, con esqueleto…) se
 * crean recién en el primer frame en que el objeto proyecta sombra y traban la imagen.
 * Aquí se dibujan una vez en el mapa de sombras de un render de 1×1 fuera de pantalla, donde los
 * objetos mismos no se dibujan (sus shaders de fuera de la pantalla no sirven para otra cosa).
 */
export function warmShadowPrograms(
  renderer: THREE.WebGPURenderer,
  camera: THREE.Camera,
  objects: THREE.Object3D[],
  shadowMapSize: number,
): void {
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
  renderer.render(scene, camera);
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
