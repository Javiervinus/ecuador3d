import * as THREE from 'three/webgpu';
import { type Node, tsl } from '../tsl';

/**
 * Con WebGL2, lo que dibujó la tarjeta gráfica (el mapa de sombras, el reflejo del cielo) queda de
 * cabeza respecto a una imagen. three.js guarda si hay que voltear como un uniforme por cada lectura
 * y lo repasa por cada objeto: miles por cuadro. En esas texturas la respuesta es siempre sí, así que
 * aquí queda escrita en el shader. Las texturas de los dibujos (render/tsl.ts) no se voltean nunca.
 */
export function installTextureFlip(): void {
  const prototype = THREE.TextureNode.prototype as Node;
  const setupUV = prototype.setupUV;
  prototype.setupUV = function (this: Node, builder: Node, uv: Node): Node {
    const { value } = this;
    if (builder.isFlipY() && !this.updateMatrix && (value.isDepthTexture || value.isRenderTargetTexture)) {
      this._flipYUniform = tsl.bool(true);
      Object.defineProperty(this, 'updateType', { configurable: true, get: () => THREE.NodeUpdateType.NONE, set: () => {} });
    }
    return setupUV.call(this, builder, uv);
  };
}
