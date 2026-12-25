import * as THREE from 'three/webgpu';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { SunShadowNode } from 'three/addons/lights/SunShadowNode.js';
import { CityShadow } from './cityShadow';
import type { Surface } from './surfaceMaterial';
import { inOnePass } from './three/onePass';
import { missedDraws } from './three/quickDraw';
import { drawAtOnce } from './three/shortcuts';
import { type Node, tsl } from './tsl';

/**
 * Pinta de «nada da sombra» la zona del mapa que diga su viewport. `renderer.clear()` no sirve para una mitad:
 * en WebGPU limpia el mapa entero, y con él la cascada lejana que se quiere conservar.
 */
function eraser(): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.name = 'shadow-eraser';
  // Un triángulo que cubre la zona, en el plano más lejano.
  const at = (list: number[]): Node => tsl.array(list.map((v) => tsl.float(v))).element(tsl.vertexIndex);
  material.vertexNode = tsl.vec4(at([-1, -1, 3]), at([3, -1, -1]), 1, 1);
  material.fragmentNode = tsl.vec4(0);
  material.depthFunc = THREE.AlwaysDepth;
  material.blending = THREE.NoBlending;
  // El color del mapa no se lee, y pintarlo costaba más que la cascada que se ahorra.
  material.colorWrite = false;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'shadow-eraser';
  mesh.frustumCulled = false;
  return mesh;
}

/** Las sombras en cascada de three.js, sin recalcular la posición de toda la ciudad por cada cascada. */
class CityShadowNode extends SunShadowNode {
  private readonly eraser = eraser();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** El mapa donde quedó la cascada lejana. */
  private drawnIn: THREE.Texture | null = null;
  private drawnVersion = -1;

  /** De este mapa solo se lee la profundidad: el color que three.js le agrega, en un canal en vez de cuatro. */
  setupRenderTarget(shadow: THREE.LightShadow, builder: THREE.NodeBuilder): Node {
    const target = (super.setupRenderTarget as Node).call(this, shadow, builder);
    target.shadowMap.texture.format = THREE.RedFormat;
    return target;
  }

  /**
   * Una cara que le da la espalda al sol ya está a oscuras: ahí no se lee el mapa (lo mismo hace Filament en
   * `surface_light_directional.fs`). Las hojas sí lo leen: dejan pasar la luz que les llega por detrás.
   */
  setupShadowFilter(builder: Node, inputs: Node): Node {
    const read = (): Node => (SunShadowNode.prototype as Node).setupShadowFilter.call(this, builder, inputs);
    const { surface } = builder.context as { surface?: Surface };
    if (!surface || surface.direct) return read();
    const { If, cameraViewMatrix, float, lightPosition, normalView } = tsl;
    const lit = float(0).toVar();
    If(normalView.dot(cameraViewMatrix.transformDirection(lightPosition((this as Node).light))).greaterThan(0), () => {
      lit.assign(read());
    });
    return lit;
  }

  renderShadow(frame: Node): void {
    const { scene } = frame;
    const { shadow } = this as Node;
    const update = scene.matrixWorldAutoUpdate;
    // El cuadro ya la calculó al empezar.
    scene.matrixWorldAutoUpdate = false;
    // De la sombra solo se lee la profundidad: sin pintar color, la gráfica no pasa por cada punto.
    scene.overrideMaterial.colorWrite = false;
    // La otra es la que prepara los programas de sombra (warmup.ts).
    if (shadow instanceof CityShadow) this.renderCity(frame, shadow);
    else super.renderShadow(frame);
    // En WebGL2 «sin color» quedaría puesto, y la próxima imagen no se limpiaría.
    frame.renderer.backend.state?.setColorMask(true);
    scene.matrixWorldAutoUpdate = update;
  }

  /** Como el de three.js (una pasada por cascada en un mapa común), pero la lejana solo si hace falta (cityShadow.ts). */
  private renderCity(frame: Node, shadow: CityShadow): void {
    const { renderer, scene, camera } = frame;
    const { shadowMap, light, _atlasSize } = this as Node;
    const { x: width, y: height } = shadow.mapSize;
    const cascades = shadow.getViewportCount();
    // Al cambiar de tamaño, la textura se hace de nuevo y vacía.
    const { depthTexture } = shadowMap;
    const same = shadowMap.width === width * cascades && shadowMap.height === height && this.drawnIn === depthTexture && this.drawnVersion === depthTexture.version;
    if (!same || shadow.needsUpdate) shadow.redrawFar();
    shadowMap.setSize(width * cascades, height);
    _atlasSize.set(width * cascades, height);
    shadow.updateMatrices(light, camera);

    const { name } = scene;
    scene.name = `Shadow Map [ ${light.name || `ID: ${light.id}`} ]`;
    renderer.autoClear = false;
    const erase = (): void => {
      shadowMap.viewport.set(0, 0, width, height);
      const draw = renderer.getRenderObjectFunction();
      renderer.setRenderObjectFunction(null);
      drawAtOnce(() => renderer.render(this.eraser, this.camera));
      renderer.setRenderObjectFunction(draw);
    };
    const cascade = (i: number): void => {
      const at = shadow.getViewport(i);
      // Los viewports se miden desde arriba y las matrices de las sombras, desde abajo.
      shadowMap.viewport.set(width * at.x, height * (1 - at.y - at.w), width * at.z, height * at.w);
      const hidden = i > 0 && shadow.reusing ? shadow.movers().filter((o): o is THREE.Object3D => !!o?.visible) : [];
      for (const o of hidden) o.visible = false;
      const missed = missedDraws();
      renderer.render(scene, shadow.getCamera(i));
      // Le faltó algo que todavía se compila: se vuelve a dibujar, pero no en cada cuadro hasta que esté.
      if (i > 0 && missed !== missedDraws()) shadow.gatherFar();
      for (const o of hidden) o.visible = true;
    };
    if (shadow.farKept) {
      inOnePass(renderer, shadowMap, () => {
        erase();
        cascade(0);
      });
    } else {
      renderer.clear();
      // De más, la primera vez: para que su programa esté listo antes de necesitarlo.
      if (!this.drawnIn) erase();
      for (let i = 0; i < cascades; i++) cascade(i);
    }
    this.drawnIn = depthTexture;
    this.drawnVersion = depthTexture.version;
    scene.name = name;
  }
}

/** Luz del sol (o la luna) para el renderer. */
export class CitySunNode extends SunLightNode {
  setupShadowNode(): SunShadowNode {
    return new CityShadowNode((this as Node).light);
  }
}
