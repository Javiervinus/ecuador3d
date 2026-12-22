import * as THREE from 'three/webgpu';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { SunShadowNode } from 'three/addons/lights/SunShadowNode.js';
import type { Node } from './tsl';

/** Las sombras en cascada de three.js, sin recalcular la posición de toda la ciudad por cada cascada. */
class CityShadowNode extends SunShadowNode {
  /** De este mapa solo se lee la profundidad: el color que three.js le agrega, en un canal en vez de cuatro. */
  setupRenderTarget(shadow: THREE.LightShadow, builder: THREE.NodeBuilder): Node {
    const target = (super.setupRenderTarget as Node).call(this, shadow, builder);
    target.shadowMap.texture.format = THREE.RedFormat;
    return target;
  }

  renderShadow(frame: Node): void {
    const { scene } = frame;
    const update = scene.matrixWorldAutoUpdate;
    // El cuadro ya la calculó al empezar.
    scene.matrixWorldAutoUpdate = false;
    super.renderShadow(frame);
    scene.matrixWorldAutoUpdate = update;
  }
}

/** Luz del sol (o la luna) para el renderer. */
export class CitySunNode extends SunLightNode {
  setupShadowNode(): SunShadowNode {
    return new CityShadowNode((this as Node).light);
  }
}
