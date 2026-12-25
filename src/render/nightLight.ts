import * as THREE from 'three/webgpu';
import { nightShading } from './shading/night';
import type { Surface } from './surfaceMaterial';
import { type Node, shared, sharedTexture, tsl } from './tsl';

/**
 * Textura negra de 1×1 mientras no hay mapas de luz (y el suelo en 0). Con filtro, como los de verdad: sin él no lleva
 * sampler, y si los mapas llegan mientras se arma un shader, el programa pide uno que su plano no trae. En computadora,
 * Safari rechazaba así los de las casas y el suelo, y no se dibujaban.
 */
function blank(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Una textura común a todos los materiales, como uniforme (`.value` la cambia). */
const map = () => sharedTexture(blank());

/**
 * Uniformes de la luz de noche, compartidos por todos los materiales del mundo (como
 * `lighting`): los mapas de luz de los postes (ver world/streetLamps.ts) y los faros del
 * carro. Cambiar la hora o moverse solo toca valores: nada se recompila.
 */
export const nightLight = {
  /** Luz de los postes alrededor del jugador: rgb = sqrt(E / uNightDecode), a = altura del suelo. */
  uNightNear: map(),
  /**
   * x0, z0, lado (m) y ancho del borde donde se funde con el mapa de toda la ciudad. Empieza
   * lejos del mundo: hasta que llega el primer mapa fino se usa solo el de la ciudad.
   */
  uNightNearRect: shared(new THREE.Vector4(-1e6, -1e6, 1, 1)),
  /** Altura del suelo en el canal a: base y rango (m). */
  uNightNearGround: shared(new THREE.Vector2(0, 0)),
  /** Lo mismo para toda la ciudad, en grueso (la luz promedio de cada celda). */
  uNightRegion: map(),
  uNightRegionRect: shared(new THREE.Vector4(0, 0, 1, 1)),
  uNightRegionGround: shared(new THREE.Vector2(0, 0)),
  /** Postes encendidos (0 de día, 1 de noche). */
  uLightsOn: shared(0),
  /** Escala de la codificación (irradiancia máxima); 0 mientras no hay mapas. */
  uNightDecode: shared(0),
  /**
   * Superficies: distancia a la que un muro "mira" la calle (m), luz de los muros respecto
   * del suelo, y cuánto de la luz propia de la foto satelital sube con la luz de los postes.
   */
  uNightSurface: shared(new THREE.Vector4(0, 0, 0, 0)),
  /** Altura sobre el suelo a la que se apaga la luz de los postes: techos (inicio, fin) y muros (inicio, fin). */
  uNightFade: shared(new THREE.Vector4(0, 1, 0, 1)),
  /** Faros del carro: posición y nivel (0 = apagados). */
  uHeadPos: shared(new THREE.Vector4(0, 0, 0, 0)),
  /** Dirección del haz y su alcance (m). */
  uHeadDir: shared(new THREE.Vector4(0, 0, -1, 1)),
  /** Color por intensidad (irradiancia a 1 m en el eje del haz). */
  uHeadColor: shared(new THREE.Color(0, 0, 0)),
  /**
   * Coseno del borde exterior e interior del haz, y distancias (m) entre las que se enciende el
   * suelo delante del carro (el borde inferior del haz: los primeros metros quedan en sombra).
   */
  uHeadCone: shared(new THREE.Vector4(0, 1, 0, 1)),
};

const shading = nightShading(nightLight);

/** Luz de los postes (irradiancia) que llega al suelo en un punto del mapa (x, z). */
export const lampsAt = (xz: Node): Node => shading.gyeNightSample(xz).rgb.mul(nightLight.uNightDecode);

/**
 * Irradiancia de noche en el punto que se dibuja. Se calcula una vez por píxel: la usan la luz del
 * material y, en el suelo y las calles, también su luz propia.
 */
export function nightIrradiance(builder: Node, height?: Node): Node {
  const context = builder.context;
  if (!context.nightIrradiance) {
    const above = height ?? (context.surface as Surface | undefined)?.above ?? tsl.float(-1);
    // Fuera de cualquier rama: three.js calcula la normal donde se usa por primera vez, y dentro de un
    // `If` quedaría en cero para el resto del dibujo.
    const normal = tsl.normalWorld.toVar();
    context.nightIrradiance = shading.gyeNightLight(tsl.positionWorld, normal, above).toVar();
  }
  return context.nightIrradiance;
}

/** La luz de los postes y los faros como una luz más de la escena: llega a todo material iluminado. */
export class NightLight extends THREE.Light {
  constructor() {
    super(0xffffff, 1);
    this.name = 'night-light';
  }
}

/** Suma la luz de noche como luz directa difusa. */
export class NightLightNode extends THREE.LightingNode {
  static get type(): string {
    return 'NightLightNode';
  }

  setup(builder: Node): null {
    const light = nightIrradiance(builder).mul(tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution }));
    builder.context.reflectedLight.directDiffuse.addAssign(light);
    return null;
  }
}
