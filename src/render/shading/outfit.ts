import * as THREE from 'three/webgpu';
import type { OutfitConfig } from '../../core/types';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { once, tsl } from '../tsl';
import { type ClothPiece, clothShade, wear } from './cloth';

const { Fn, diffuseColor, float, materialReference, materialRoughness, normalLocal, positionGeometry, positionLocal, vec3 } = tsl;

const clothes = once((cfg: OutfitConfig) => {
  const pieces: ClothPiece[] = cfg.pieces.map((p) => ({
    from: p.yMin,
    to: p.yMax,
    reach: p.xMax,
    collar: p.collarRadius > 0 ? { radius: p.collarRadius, drop: p.collarDrop } : undefined,
  }));
  // Con el esqueleto ya aplicado: la normal lleva la misma matriz que el punto.
  const inflated = Fn(() => {
    const slack = float(0).toVar();
    wear(positionGeometry, pieces, (k) => slack.assign(cfg.pieces[k].inflate));
    return positionLocal.add(normalLocal.mul(slack));
  })();
  return { pieces, inflated };
});

/** El material del cuerpo de un personaje (con esqueleto) con ropa pintada encima (ver player/outfit.ts). */
export class OutfitMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'OutfitMaterial';
  }

  constructor(
    source: THREE.MeshStandardMaterial,
    private readonly cfg: OutfitConfig,
  ) {
    super({});
    const { userData } = this;
    THREE.MeshStandardMaterial.prototype.copy.call(this as unknown as THREE.MeshStandardMaterial, source);
    this.userData = userData;
    this.positionNode = clothes(cfg).inflated;
    // La sombra es la del cuerpo.
    this.castShadowPositionNode = positionLocal;
  }

  protected surface(): Surface {
    const { cfg } = this;
    const { pieces } = clothes(cfg);
    const rest = positionGeometry.toVar();
    const color = diffuseColor.rgb.toVar();
    const roughness = materialRoughness.toVar();
    const bump = float(1).toVar();
    const tone = new THREE.Color();
    wear(rest, pieces, (k, edge) => {
      const piece = cfg.pieces[k];
      tone.set(piece.color);
      color.assign(vec3(tone.r, tone.g, tone.b).mul(clothShade(cfg, rest, edge)));
      roughness.assign(piece.roughness);
      bump.assign(piece.normal);
    });
    return {
      color,
      roughness,
      // La tela tapa casi todo el relieve de la piel.
      normal: this.normalMap ? tsl.normalMap(materialReference('normalMap', 'texture'), materialReference('normalScale', 'vec2').mul(bump)) : undefined,
    };
  }
}
