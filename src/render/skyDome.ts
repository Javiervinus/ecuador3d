import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { TURN } from './drawOrder';
import { bakeCloudNoise, cloudShading, cloudUniforms } from './shading/clouds';
import { nightSkyShading } from './shading/nightSky';
import { type Node, shared, tsl } from './tsl';

const { Fn, If, asin, cameraPosition, clamp, dot, exp, float, fwidth, length, max, mix, modelViewProjection, normalize, positionWorld, pow, select, smoothstep, vec3, vec4 } = tsl;

type SkyConfig = GameConfig['render']['lighting']['sky'];

const DEG = 180 / Math.PI;
const LUMINANCE = [0.2126, 0.7152, 0.0722];

function skyUniforms() {
  return {
    /** Hacia el sol. */
    sunPosition: shared(new THREE.Vector3(0, 1, 0)),
    showSunDisc: shared(1),
    // Aire: espesor óptico, luz que dispersa una sola vez y la que rebota varias (ver atmosphere.ts).
    uAirDepth: shared(new THREE.Vector3()),
    uAirRayleigh: shared(new THREE.Vector3()),
    /** Aerosoles: albedo × espesor, asimetría de la bruma y parte que vuelve hacia atrás. */
    uAirMie: shared(new THREE.Vector3()),
    uAirSun: shared(new THREE.Color()),
    uAirGlow: shared(new THREE.Color()),
    uSunMass: shared(1),
    uSunDisc: shared(new THREE.Color()),
    uMoonDirection: shared(new THREE.Vector3(0, 1, 0)),
    uMoonRadius: shared(0),
    uMoonColor: shared(new THREE.Color()),
    uMoonGlow: shared(new THREE.Vector4()),
    uEarthshine: shared(0),
    uNightLevel: shared(0),
    uNightZenith: shared(new THREE.Color()),
    uNightHorizon: shared(new THREE.Color()),
    uCityGlow: shared(new THREE.Color()),
    uCityGlowFalloff: shared(1),
    uTwilight: shared(new THREE.Color()),
    uTwilightFalloff: shared(1),
    uStarLevel: shared(0),
    uStars: shared(new THREE.Vector4(1, 0, 1, 1)),
    uStarRotation: shared(new THREE.Matrix3()),
    uHazeColor: shared(new THREE.Color(1, 1, 1)),
    uHaze: shared(new THREE.Vector2()),
    uSkySaturation: shared(1),
  };
}

type SkyUniforms = ReturnType<typeof skyUniforms> & ReturnType<typeof cloudUniforms>;

/** Color del aire despejado en una dirección: las mismas cuentas que `skyRadiance` (atmosphere.ts). */
function clearAir(u: SkyUniforms, direction: Node, cosTheta: Node): Node {
  const up = max(direction.y, 0).toVar();
  const mass = float(1).div(up.add(pow(asin(up).mul(DEG).add(6.07995), -1.6364).mul(0.50572))).toVar();
  const lobe = (g: Node): Node => g.mul(g).oneMinus().div(pow(g.mul(g).add(1).sub(g.mul(cosTheta).mul(2)), 1.5));
  const haze = mix(lobe(u.uAirMie.y), lobe(float(-0.3)), u.uAirMie.z).mul(u.uAirMie.x);
  const scattering = u.uAirRayleigh.mul(cosTheta.mul(cosTheta).add(1).mul(0.75)).add(haze);
  // Cerca de 0 la cuenta es 0/0: la diferencia de caminos nunca baja de un mínimo.
  const gap = u.uSunMass.sub(mass).toVar();
  gap.assign(select(gap.lessThan(0), gap.min(-0.02), gap.max(0.02)));
  const through = exp(u.uAirDepth.mul(mass).negate()).toVar();
  const once = through.mul(exp(u.uAirDepth.mul(gap).negate()).oneMinus()).div(u.uAirDepth.mul(gap)).mul(mass).mul(scattering);
  return u.uAirSun.mul(once).add(u.uAirGlow.mul(through.oneMinus()));
}

function skyColor(u: SkyUniforms, cfg: SkyConfig): Node {
  const { gyeStars, gyeMoon, gyeNightSky } = nightSkyShading(u);
  const clouds = cloudShading(u, cfg.clouds, cfg.clouds.noiseSize);
  const luma = vec3(...LUMINANCE);
  return Fn(() => {
    const direction = normalize(positionWorld.sub(cameraPosition)).toVar();
    const sunDirection = normalize(u.sunPosition).toVar();
    const pixel = length(fwidth(direction)).toVar();
    const cosTheta = dot(direction, sunDirection).toVar();
    const color = clearAir(u, direction, cosTheta).toVar();

    // Bruma húmeda (uHaze = cantidad, caída con la altura): cerca del horizonte el cielo pierde
    // saturación hacia el color de la bruma, con la misma luminancia.
    const hazeMix = u.uHaze.x.mul(exp(max(direction.y, 0).negate().mul(u.uHaze.y)));
    const hazed = u.uHazeColor.mul(dot(color, luma)).div(max(dot(u.uHazeColor, luma), 1e-4));
    color.assign(mix(color, hazed, hazeMix));
    color.assign(max(mix(vec3(dot(color, luma)), color, u.uSkySaturation), 0));
    // Noche, crepúsculo, estrellas y luna, antes de las nubes (que los tapan).
    color.addAssign(gyeNightSky(direction, sunDirection));
    const clear = color.toVar();
    If(u.uStarLevel.greaterThan(0), () => {
      color.addAssign(gyeStars(u.uStarRotation.mul(direction)).mul(u.uStarLevel).mul(smoothstep(0, 0.3, direction.y)));
    });
    color.addAssign(gyeMoon(direction, sunDirection).mul(smoothstep(-0.02, 0.02, direction.y)));

    const visible = float(1).toVar();
    If(direction.y.greaterThan(0).and(u.coverage.x.greaterThan(0)), () => {
      const cloudy = clouds(direction, sunDirection, cosTheta, pixel, clear, color).toVar();
      color.assign(cloudy.rgb);
      visible.assign(cloudy.a);
    });
    // Disco del sol (66 segundos de arco): una nube delgada lo deja ver; una densa, no.
    const disc = clamp(cosTheta.sub(0.9999566769464484).mul(50000), 0, 1).mul(u.showSunDisc);
    color.addAssign(u.uSunDisc.mul(disc).mul(pow(visible, 6)));
    return vec4(color, 1);
  })();
}

/**
 * Cielo para todas las horas: el aire húmedo del trópico (atmosphere.ts evalúa el mismo modelo en la
 * CPU) con sus nubes (shading/clouds.ts); encima, el crepúsculo, el cielo de noche con el resplandor
 * naranja de la ciudad (que también tiñe las nubes desde abajo), las estrellas fijas en la esfera
 * celeste (giran con la hora) y la luna con su fase real (el lado iluminado es el que mira al sol) y
 * su halo en el aire húmedo. Salida en luz lineal, en las unidades del juego.
 */
export class SkyDome {
  readonly material: THREE.NodeMaterial;
  readonly mesh: THREE.Mesh;
  readonly uniforms: SkyUniforms;

  constructor(renderer: THREE.WebGPURenderer, cfg: SkyConfig) {
    this.uniforms = { ...skyUniforms(), ...cloudUniforms(bakeCloudNoise(renderer, cfg.clouds.noiseSize)) };
    this.material = new THREE.NodeMaterial();
    this.material.name = 'GyeSky';
    this.material.side = THREE.BackSide;
    this.material.depthWrite = false;
    this.material.userData.turn = TURN.sky;
    this.material.fog = false;
    // Siempre al fondo (z = w).
    const position = modelViewProjection;
    this.material.vertexNode = vec4(position.xy, position.w, position.w);
    this.material.colorNode = skyColor(this.uniforms, cfg);
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
  }
}
