import * as THREE from 'three/webgpu';
import { type Node, tsl } from './tsl';

/** Lo que un dibujo propio decide de una superficie; lo que no pone queda como en el material. */
export interface Surface {
  /** Color difuso (luz lineal). */
  color?: Node;
  roughness?: Node;
  /** Luz propia. */
  emissive?: Node;
  /** Normal en la vista. */
  normal?: Node;
  /** 1 = hueco: ahí no hay brillo de superficie (el vano de un portal). */
  hole?: Node;
  /** Altura sobre el suelo para la luz de los postes; sin ella sale del mapa de luz. */
  above?: Node;
  /** Ajustes finales de la luz del cielo y los reflejos (oclusión). */
  ambient?: (light: { indirectDiffuse: Node; indirectSpecular: Node }) => void;
}

class SurfaceLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly surface: Surface) {
    super();
  }

  indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder);
    this.surface.ambient?.((builder as Node).context.reflectedLight);
  }
}

/**
 * Los nodos propios no cambian solos (lo que cambia por cuadro es común a todos y va aparte): el
 * material se revisa como uno normal, y además cuando alguien toca sus datos (`changed`).
 */
class SurfaceObserver extends THREE.NodeMaterialObserver {
  private readonly seen = new WeakMap<object, number>();

  constructor(builder: THREE.NodeBuilder) {
    super(builder);
    this.hasNode = false;
  }

  needsRefresh(renderObject: Node, frame: Node): Node {
    // @ts-expect-error Falta en @types/three.
    const type = super.needsRefresh(renderObject, frame) as Node;
    const revision = (renderObject.material as SurfaceMaterial).userData.revision as number;
    if (this.seen.get(renderObject) === revision) return type;
    this.seen.set(renderObject, revision);
    return THREE.RenderObjectRefreshType.FULL;
  }
}

/**
 * Material físico con un dibujo propio en TSL. Todos los materiales de una misma clase comparten el
 * shader; lo de cada uno (la foto de su tramo, su tabla de locales) va en `userData`.
 */
export abstract class SurfaceMaterial extends THREE.MeshStandardNodeMaterial {
  constructor(parameters: THREE.MeshStandardMaterialParameters, data: Record<string, unknown> = {}) {
    super(parameters);
    this.userData = { ...data, revision: 0 };
  }

  /** El dibujo: se arma una vez por variante del shader, después del color base del material. */
  protected abstract surface(builder: Node): Surface;

  /** Cambia un dato propio del material (sin recompilar). */
  setData(name: string, value: unknown): void {
    if (this.userData[name] === value) return;
    this.userData[name] = value;
    this.userData.revision++;
  }

  setupObserver(builder: THREE.NodeBuilder): THREE.NodeMaterialObserver {
    return new SurfaceObserver(builder);
  }

  setupDiffuseColor(builder: Node): void {
    super.setupDiffuseColor(builder);
    const surface = this.surface(builder);
    builder.context.surface = surface;
    if (surface.color) tsl.diffuseColor.rgb.assign(surface.color);
  }

  // @ts-expect-error En los tipos no recibe el builder; three.js sí se lo pasa.
  setupNormal(builder: Node): Node {
    return builder.context.surface?.normal ?? (super.setupNormal as (b: Node) => Node).call(this, builder);
  }

  setupVariants(builder: Node): void {
    const surface = builder.context.surface as Surface;
    this.roughnessNode = surface.roughness ?? null;
    (super.setupVariants as (b: Node) => void).call(this, builder);
    this.roughnessNode = null;
    if (surface.hole) {
      const shine = surface.hole.oneMinus();
      tsl.specularColor.mulAssign(shine);
      tsl.specularColorBlended.mulAssign(shine);
      tsl.specularF90.mulAssign(shine);
    }
  }

  setupLighting(builder: Node): Node {
    this.emissiveNode = (builder.context.surface as Surface).emissive ?? null;
    const result = super.setupLighting(builder);
    this.emissiveNode = null;
    return result;
  }

  setupLightingModel(builder?: Node): THREE.PhysicalLightingModel {
    return new SurfaceLighting(builder.context.surface as Surface);
  }
}
