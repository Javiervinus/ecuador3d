import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { instanceOrigin, instanceVector } from '../instancing';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';
import { type ClothPiece, clothShade, wear } from './cloth';

const { Fn, If, attribute, bool, dFdx, dFdy, dot, float, int, ivec2, normalGeometry, normalLocal, positionGeometry, textureLoad, uv, vec3, vec4 } = tsl;

type PedestriansConfig = GameConfig['pedestrians'];

/** Qué es cada vértice (atributo aPart): el cuerpo lleva la ropa, el pelo su color, los ojos su textura. */
export const PART_BODY = 0;
export const PART_HAIR = 1;
export const PART_EYES = 2;

/** Texels de la textura de huesos por hueso: la matriz afín de 3×4, una fila en cada uno. */
export const ROWS_PER_JOINT = 3;

const aPart = attribute('aPart', 'float');
const skinIndex = attribute('skinIndex', 'vec4');
const skinWeight = attribute('skinWeight', 'vec4');
const [aAnim, aTop, aBottom, aFeet, aHead] = ['aAnim', 'aTop', 'aBottom', 'aFeet', 'aHead'].map((name) => attribute(name, 'vec4'));

export interface CrowdTextures {
  /** Una fila por cuadro de animación, `ROWS_PER_JOINT` texels por hueso. */
  bones: THREE.DataTexture;
  skin: THREE.Texture;
  hair: THREE.Texture;
  eyes: THREE.Texture;
}

/**
 * Esqueleto animado en el shader: la matriz de cada hueso sale de la textura de huesos y se mezclan
 * hasta dos cuadros (el clip que empieza y el que termina, mientras dura la transición). Devuelve
 * las tres filas de la matriz del vértice.
 */
function skinRows(bones: THREE.DataTexture): Node[] {
  const pose = (frame: Node, share: Node): Node[] => {
    const y = int(frame.add(0.5)).toVar();
    const rows = Array.from({ length: ROWS_PER_JOINT }, () => vec4(0).toVar());
    for (const c of ['x', 'y', 'z', 'w']) {
      const first = int(skinIndex[c].add(0.5)).mul(ROWS_PER_JOINT).toVar();
      rows.forEach((row, r) => row.addAssign(textureLoad(bones, ivec2(first.add(r), y)).mul(skinWeight[c].mul(share))));
    }
    return rows;
  };
  const rows = pose(aAnim.x, aAnim.z.oneMinus());
  If(aAnim.z.greaterThan(0), () => {
    pose(aAnim.y, aAnim.z).forEach((from, r) => rows[r].addAssign(from));
  });
  return rows;
}

/** Punto del cuerpo → marco de la malla. */
const place = (p: Node): Node => instanceVector(p).add(instanceOrigin);

const skinned = (rows: Node[], v: Node): Node => vec3(...rows.map((row) => dot(row, v)));

/**
 * Peatones (instanciados, con los atributos de world/crowdModels.ts → CROWD_ATTRIBUTES): esqueleto
 * en el shader, ropa pintada sobre la pose de reposo, pelo teñido y la piel de cada uno. Uno por
 * tipo de cuerpo: cada uno tiene su textura de huesos y sus cortes.
 */
export class CrowdMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'CrowdMaterial';
  }

  private readonly pieces: ClothPiece[];

  constructor(
    outfit: PedestriansConfig['bodies'][number]['outfit'],
    private readonly look: PedestriansConfig['look'],
    private readonly textures: CrowdTextures,
  ) {
    super({ metalness: 0 });
    // Camiseta (hasta las mangas, con cuello redondo), pantalón (largo o corto), suela y zapatos: los
    // cortes de cada persona vienen en el último número de sus atributos.
    this.pieces = [
      { from: outfit.top.bottom, to: outfit.top.top, reach: aTop.w, collar: { radius: outfit.top.collarRadius, drop: outfit.top.collarDrop } },
      { from: aBottom.w, to: outfit.pants.top },
      { to: outfit.sole, plain: true },
      { to: aFeet.w },
    ];
    this.positionNode = Fn(() => {
      const rows = skinRows(textures.bones);
      const p = positionGeometry.toVar();
      // La tela se separa un poco del cuerpo (holgura): no parece pintada y los bordes son dobladillos.
      If(aPart.lessThan(PART_BODY + 0.5), () => {
        const slack = float(0).toVar();
        wear(p, this.pieces, () => slack.assign(look.inflate));
        p.addAssign(normalGeometry.mul(slack));
      });
      // Cada persona lleva la misma escala en los tres ejes: la normal gira como un vector.
      normalLocal.assign(instanceVector(skinned(rows, vec4(normalGeometry, 0))));
      return place(skinned(rows, vec4(p, 1)));
    })();
    this.castShadowPositionNode = Fn(() => place(skinned(skinRows(textures.bones), vec4(positionGeometry, 1))))();
  }

  protected surface(): Surface {
    const { look, pieces, textures } = this;
    const rest = positionGeometry.toVar();
    const at = uv().toVar();
    // La pendiente se mide fuera de las ramas: dentro, WebGPU no deja.
    const slope = [dFdx(at).toVar(), dFdy(at).toVar()];
    const read = (map: THREE.Texture): Node => sharedTexture(map).sample(at).grad(...slope).rgb;
    const sole = new THREE.Color(look.sole);
    const fabrics = [aTop.rgb, aBottom.rgb, vec3(sole.r, sole.g, sole.b), aFeet.rgb];

    const color = vec3(0).toVar();
    const roughness = float(0).toVar();
    If(aPart.lessThan(PART_BODY + 0.5), () => {
      const dressed = bool(false).toVar();
      wear(rest, pieces, (k, edge) => {
        color.assign(fabrics[k].mul(clothShade(look, rest, edge)));
        roughness.assign(look.roughness.cloth);
        dressed.assign(true);
      });
      If(dressed.not(), () => {
        color.assign(read(textures.skin).mul(aHead.w));
        roughness.assign(look.roughness.skin);
      });
    })
      .ElseIf(aPart.lessThan(PART_HAIR + 0.5), () => {
        // El pelo viene en gris: toma el color de cada persona.
        color.assign(read(textures.hair).mul(aHead.rgb));
        roughness.assign(look.roughness.hair);
      })
      .Else(() => {
        color.assign(read(textures.eyes));
        roughness.assign(look.roughness.eyes);
      });
    return { color, roughness };
  }
}
