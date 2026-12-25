import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { instanceOrigin } from './instancing';
import { nightLight } from './nightLight';
import { patternShading } from './shading/patterns';
import { film, soak } from './shading/rain';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { noSigns, patternValues } from './surfacePatterns';
import { type Node, once, ownTexture, tsl } from './tsl';

const { Fn, abs, attribute, clamp, dFdx, dFdy, diffuseColor, faceDirection, float, floor, fract, int, length, max, mix, modelWorldMatrix, normalLocal, normalViewGeometry, normalize, positionGeometry, positionLocal, positionView, positionWorld, smoothstep, varying, vec2, vec3, vec4 } =
  tsl;

type MonumentsConfig = GameConfig['monuments'];

const TAU = Math.PI * 2;

/** LED de una rueda: los comparten sus puntos de luz y su estructura. */
export interface Leds {
  palette: Node;
  colors: number;
  /** Ondas por vuelta, velocidad, cuánto se adelanta la fase del cubo al aro, intensidad del teñido. */
  chase: THREE.Vector4;
  time: Node;
  /** Radio del cubo y del aro interior (m). */
  hub: THREE.Vector2;
}

/** Cómo refleja un material de monumento (vidrio, metal) además de su color. */
export interface Finish {
  roughness?: number;
  metalness?: number;
  /** Vidrio que deja ver lo de atrás: opacidad (sin escribir profundidad) y de las dos caras. */
  opacity?: number;
  /** Calado (barandas de barrotes): descarta los huecos de su dibujo y se ve de los dos lados. */
  cutout?: boolean;
  /**
   * (Del código, no de la config) Para piezas instanciadas con `instanceColor`: el color de cada
   * instancia tiñe solo lo pintado (`Surface.paint`, en el byte del LED), y el pie sucio del
   * revoque se mide desde la base de cada instancia, no desde la base horneada en el modelo.
   */
  paint?: boolean;
}

/**
 * Color de los LED de una rueda en una fase (0…1 da la vuelta): ondas de la paleta que avanzan con
 * el tiempo, fundidas entre colores vecinos.
 */
export const ledColor = once((leds: Leds) =>
  Fn(([phase]: Node[]) => {
    const t = fract(phase.mul(leds.chase.x).sub(leds.time.mul(leds.chase.y))).mul(leds.colors).toVar();
    const i = int(floor(t)).toVar();
    return mix(leds.palette.element(i), leds.palette.element(i.add(1).mod(leds.colors)), smoothstep(0, 1, fract(t)));
  }),
);

const aSurface = attribute('aSurface', 'vec4');
/** Color de la luz propia y, en w, la fuerza de los reflectores (ver `setLightAttributes`, world/monumentParts.ts). */
const aGlow = attribute('aGlow', 'vec4');
/** De qué altura suben los reflectores y hasta dónde (m). */
const aFlood = attribute('aFlood', 'vec2');
const uSigns = ownTexture('signs', noSigns());
const values = once(patternValues);

const plain = once((cfg: MonumentsConfig['patterns']) =>
  patternShading(values(cfg), uSigns, varying(positionWorld.y.sub(aFlood.x)), aSurface.w),
);

/** Luz de los reflectores (0…1): desde abajo alumbran los muros y lo que mira hacia abajo, casi nada lo de arriba. */
const floodLevel = once((flood: MonumentsConfig['flood']) =>
  Fn(() => {
    const height = modelWorldMatrix.mul(vec4(positionLocal, 1)).y;
    const h = clamp(height.sub(aFlood.x).div(max(aFlood.y, 1)), 0, 1);
    const y = normalize(modelWorldMatrix.mul(vec4(normalLocal, 0)).xyz).y.toVar();
    const [up, side, down] = flood.aim;
    const aim = max(y, 0).mul(up).add(abs(y).oneMinus().mul(side)).add(max(y.negate(), 0).mul(down));
    return aGlow.w.mul(mix(1, flood.top, h)).mul(aim);
  })(),
);

let ledIds = 0;
const ledId = once((_leds: Leds) => ++ledIds);

/**
 * Material de los monumentos: color por vértice; de noche, reflectores cálidos desde la base
 * (bajan con la altura) y la luz propia de vidrios y relojes. Cada vértice trae además su
 * oclusión ambiental y un dibujo procedural (revoque, escamas, cortinas, terrazo, baldosas: ver
 * shading/patterns.ts). Con `leds`, la estructura que gira de una rueda: sus aros y rayos se tiñen
 * con el color de los LED que llevan encima (la fase sale del ángulo y la distancia al cubo, en el
 * marco del rotor).
 */
class MonumentMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'MonumentMaterial';
  }

  constructor(
    private readonly cfg: MonumentsConfig,
    private readonly leds: Leds | null,
    private readonly finish: Finish,
    signs: THREE.Texture | null,
  ) {
    const glass = finish.opacity !== undefined;
    super(
      {
        vertexColors: true,
        roughness: finish.roughness ?? cfg.roughness,
        metalness: finish.metalness ?? 0,
        transparent: glass,
        opacity: finish.opacity ?? 1,
        depthWrite: !glass,
        alphaToCoverage: !!finish.cutout && !glass,
        side: glass || finish.cutout ? THREE.DoubleSide : THREE.FrontSide,
      },
      { signs },
    );
  }

  private get paint(): boolean {
    return !!this.finish.paint && !this.leds;
  }

  customProgramCacheKey(): string {
    const { leds, finish } = this;
    return `${super.customProgramCacheKey()}|${leds ? `led${ledId(leds)}` : ''}|${finish.cutout ? 'cutout' : ''}|${this.paint ? 'paint' : ''}`;
  }

  protected surface(builder: Node): Surface {
    const { cfg, leds } = this;
    const instances = this.paint && builder.object.isInstancedMesh ? (builder.object as THREE.InstancedMesh) : null;
    let shading: ReturnType<typeof patternShading>;
    if (instances) {
      // El pie, desde la base de la instancia (el modelo va con su base en y = 0).
      const origin = modelWorldMatrix.mul(vec4(instanceOrigin, 1));
      shading = patternShading(values(cfg.patterns), uSigns, varying(positionWorld.y.sub(origin.y).sub(aFlood.x)), aSurface.w);
    } else shading = plain(cfg.patterns);

    const mask = float(1).toVar();
    const glowTint = vec3(1).toVar();
    const detail = varying(vec3(attribute('aDetail', 'vec2'), floor(aSurface.z.mul(255).add(0.5))));
    // Sin la traslación de la malla: la misma posición del mundo menos el origen de la malla, con
    // números de cientos de metros aunque el lugar quede a kilómetros del origen del mundo.
    const local = varying(modelWorldMatrix.mul(vec4(positionLocal, 0)).xyz);
    // Fuera de las ramas del dibujo: calculada dentro de una, la normal quedaría en cero para el resto.
    const flat = normalViewGeometry.toVar();
    const drawn = shading.gyePattern(detail, positionWorld, local, flat, mask, glowTint).toVar();
    let base = diffuseColor.rgb;
    if (instances?.instanceColor) base = attribute('color', 'vec3').mul(mix(vec3(1), tsl.instanceColor, aSurface.y));
    const color = base.mul(drawn.rgb).toVar();

    const ao = aSurface.x;
    const flood = new THREE.Color(cfg.flood.color).multiplyScalar(cfg.flood.intensity);
    let light = color.mul(vec3(flood.r, flood.g, flood.b)).mul(varying(floodLevel(cfg.flood))).mul(ao);
    light = light.add(aGlow.xyz.mul(mask).mul(glowTint));
    if (leds) {
      const angle = tsl.atan(positionGeometry.y, positionGeometry.x).div(TAU);
      const along = clamp(length(positionGeometry.xy).sub(leds.hub.x).div(leds.hub.y - leds.hub.x), 0, 1);
      light = light.add(varying(ledColor(leds)(angle.add(along.mul(leds.chase.z))).mul(aSurface.y.mul(leds.chase.w))));
    }
    const bump = vec2(dFdx(drawn.a), dFdy(drawn.a)).mul(shading.uPatternBump);
    // Lo opaco y quieto, si no está bajo techo (la oclusión que trae cada piso).
    const outdoors = !leds && !this.paint && !this.finish.cutout && this.finish.opacity === undefined;
    return {
      ...(outdoors ? soak(color, tsl.materialRoughness, film.sidewalk, ao.smoothstep(0.9, 1)) : { color }),
      alpha: this.finish.cutout ? mask : undefined,
      emissive: light.mul(nightLight.uLightsOn),
      normal: shading.gyePerturbNormal(positionView, flat.mul(faceDirection), bump, faceDirection),
      ambient: ({ indirectDiffuse, indirectSpecular }) => {
        indirectDiffuse.mulAssign(ao);
        indirectSpecular.mulAssign(mix(1, ao, shading.uAoSpecular));
      },
    };
  }
}

export function createMonumentMaterial(
  cfg: MonumentsConfig,
  finish: Finish = {},
  signs: THREE.Texture | null = null,
  leds: Leds | null = null,
): THREE.MeshStandardMaterial {
  return new MonumentMaterial(cfg, leds, finish, signs) as unknown as THREE.MeshStandardMaterial;
}
