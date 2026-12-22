import * as THREE from 'three/webgpu';
import { nightSkyShading } from './shading/nightSky';
import { type Node, shared, tsl } from './tsl';

const { Fn, If, Loop, acos, add, cameraPosition, clamp, cos, dot, exp, float, floor, fract, max, min, mix, modelViewProjection, mul, normalize, positionWorld, pow, smoothstep, sub, varying, vec2, vec3, vec4 } = tsl;

const { E, PI } = Math;
const LUMINANCE = [0.2126, 0.7152, 0.0722];

function skyUniforms() {
  return {
    // Modelo de Preetham y nubes (los nombres y valores base son los de SkyMesh.js de three.js).
    turbidity: shared(2),
    rayleigh: shared(1),
    mieCoefficient: shared(0.005),
    mieDirectionalG: shared(0.8),
    sunPosition: shared(new THREE.Vector3()),
    cloudScale: shared(0.0002),
    cloudSpeed: shared(0.00002),
    cloudCoverage: shared(0.4),
    cloudDensity: shared(0.4),
    cloudElevation: shared(0.5),
    showSunDisc: shared(1),
    time: shared(0),
    // Lo propio.
    uSkyScale: shared(1),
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
    uCloudCityGlow: shared(0),
    uTwilight: shared(new THREE.Color()),
    uTwilightFalloff: shared(1),
    uStarLevel: shared(0),
    uStars: shared(new THREE.Vector4(1, 0, 1, 1)),
    uStarRotation: shared(new THREE.Matrix3()),
    uHazeColor: shared(new THREE.Color(1, 1, 1)),
    uHaze: shared(new THREE.Vector2()),
    uSkySaturation: shared(1),
    uCloudSun: shared(new THREE.Color()),
  };
}

/** Sol y coeficientes de dispersión: iguales en todo el cielo, se calculan por vértice. */
function scattering(u: ReturnType<typeof skyUniforms>) {
  const totalRayleigh = vec3(5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5);
  const mieConst = vec3(1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14);
  // La sombra de la Tierra (cutoffAngle = pi / 1.95).
  const cutoffAngle = 1.6110731556870734;
  const steepness = 1.5;
  const sun = normalize(u.sunPosition);
  const angle = acos(clamp(sun.y, -1, 1));
  const energy = max(0, float(1).sub(pow(float(E), sub(cutoffAngle, angle).div(steepness).negate()))).mul(1000);
  const sunfade = float(1).sub(clamp(float(1).sub(exp(u.sunPosition.y.div(450000))), 0, 1));
  const c = u.turbidity.mul(0.2 * 10e-18);
  return {
    sunDirection: varying(sun),
    sunE: varying(energy),
    betaR: varying(totalRayleigh.mul(u.rayleigh.sub(float(1).sub(sunfade)))),
    betaM: varying(mieConst.mul(c.mul(0.434)).mul(u.mieCoefficient)),
  };
}

/** Gradiente en una esquina de la grilla (hash sin seno: las mismas nubes en cualquier GPU). */
const gradient = Fn(([i]: Node[]) => {
  const p = fract(i.xyx.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yzx.add(33.33)));
  return fract(p.xx.add(p.yz).mul(p.zy)).mul(2).sub(1);
}, { i: 'vec2', return: 'vec2' });

/** Ruido de gradiente en 2D: manchas redondeadas como las de Perlin al costo del ruido de valor. */
const noise = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar();
  const a = dot(gradient(i), f);
  const b = dot(gradient(i.add(vec2(1, 0))), f.sub(vec2(1, 0)));
  const c = dot(gradient(i.add(vec2(0, 1))), f.sub(vec2(0, 1)));
  const d = dot(gradient(i.add(vec2(1, 1))), f.sub(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y).mul(1.6);
}, { p: 'vec2', return: 'float' });

/** Octavas de ruido; cada una se corre un poco: las nubes se hinchan en vez de pasar como un sello. */
const fbm = Fn(([position, drift]: Node[]) => {
  const p = vec2(position).toVar();
  const result = float(0).toVar();
  const amplitude = float(1).toVar();
  Loop(4, () => {
    result.addAssign(amplitude.mul(noise(p)));
    amplitude.mulAssign(0.5);
    p.assign(p.mul(2).add(drift));
  });
  return result;
}, { position: 'vec2', drift: 'float', return: 'float' });

function skyColor(u: ReturnType<typeof skyUniforms>): Node {
  const { gyeStars, gyeMoon, gyeNightSky } = nightSkyShading(u);
  const { sunDirection, sunE, betaR, betaM } = scattering(u);
  const luma = vec3(...LUMINANCE);
  return Fn(() => {
    const direction = normalize(positionWorld.sub(cameraPosition)).toVar();
    // Camino óptico (con el ángulo acotado a 90° para no pasar por la singularidad).
    const zenithAngle = acos(max(0, direction.y)).toVar();
    const inverse = float(1).div(cos(zenithAngle).add(pow(float(93.885).sub(zenithAngle.mul(180 / PI)), -1.253).mul(0.15))).toVar();
    const Fex = exp(betaR.mul(inverse.mul(8.4e3)).add(betaM.mul(inverse.mul(1.25e3))).negate()).toVar();

    const cosTheta = dot(direction, sunDirection).toVar();
    const betaRTheta = betaR.mul(pow(cosTheta.mul(0.5).add(0.5), 2).add(1).mul(3 / (16 * PI)));
    const g = u.mieDirectionalG;
    const g2 = g.mul(g);
    const phase = float(1).div(pow(float(1).sub(g.mul(2).mul(cosTheta)).add(g2), 1.5));
    const betaMTheta = betaM.mul(float(1).sub(g2).mul(phase).mul(1 / (4 * PI)));
    const scatter = sunE.mul(betaRTheta.add(betaMTheta).div(betaR.add(betaM))).toVar();
    const Lin = pow(scatter.mul(Fex.oneMinus()), vec3(1.5)).toVar();
    Lin.mulAssign(mix(vec3(1), pow(scatter.mul(Fex), vec3(0.5)), clamp(pow(float(1).sub(sunDirection.y), 5), 0, 1)));
    const L0 = Fex.mul(0.1).toVar();

    // Disco del sol (66 segundos de arco).
    const disc = clamp(cosTheta.sub(0.9999566769464484).mul(50000), 0, 1).mul(u.showSunDisc);
    const discColor = min(sunE.mul(Fex), 80).mul(760).mul(disc);
    const color = Lin.add(L0).mul(0.04).add(discColor).add(vec3(0, 0.0003, 0.00075)).mul(u.uSkyScale).toVar();

    // Bruma húmeda (uHaze = cantidad, caída con la altura): cerca del horizonte el cielo pierde
    // saturación hacia el color de la bruma, con la misma luminancia.
    const hazeMix = u.uHaze.x.mul(exp(max(direction.y, 0).negate().mul(u.uHaze.y)));
    const hazed = u.uHazeColor.mul(dot(color, luma)).div(max(dot(u.uHazeColor, luma), 1e-4));
    color.assign(mix(color, hazed, hazeMix));
    color.assign(mix(vec3(dot(color, luma)), color, u.uSkySaturation));
    // Noche, crepúsculo, estrellas y luna, antes de las nubes (que los tapan).
    color.addAssign(gyeNightSky(direction, sunDirection));
    If(u.uStarLevel.greaterThan(0), () => {
      color.addAssign(gyeStars(u.uStarRotation.mul(direction)).mul(u.uStarLevel).mul(smoothstep(0, 0.3, direction.y)));
    });
    color.addAssign(gyeMoon(direction, sunDirection).mul(smoothstep(-0.02, 0.02, direction.y)));

    // Nubes, en la misma escala que el cielo.
    If(direction.y.greaterThan(0).and(u.cloudCoverage.greaterThan(0)), () => {
      // En un plano: con más elevación se ven más bajas y cercanas.
      const uv = direction.xz.div(direction.y.mul(mix(1, 0.1, u.cloudElevation))).mul(u.cloudScale).add(u.time.mul(u.cloudSpeed)).toVar();
      const density = clamp(fbm(uv.mul(1000), u.time.mul(u.cloudSpeed).mul(300)).mul(0.7).add(0.5), 0, 1).toVar();
      // Variación a gran escala: claros junto a bancos densos.
      const region = noise(uv.mul(300)).mul(0.37).add(0.5);
      const threshold = float(1).sub(clamp(u.cloudCoverage.add(region.sub(0.5).mul(0.6)), 0, 1)).toVar();
      const horizonFade = smoothstep(0, add(0.03, mul(0.06, u.cloudElevation)), direction.y).toVar();
      const mask = smoothstep(threshold, threshold.add(0.3), density).mul(horizonFade).toVar();

      // Las ilumina la luz del sol que les llega (la misma que ilumina la ciudad: blanca de día,
      // dorada al atardecer), no el color de la línea de vista, y la del propio cielo.
      const dayFactor = smoothstep(-0.08, 0.3, sunDirection.y);
      const skyLight = Lin.mul(0.04).add(vec3(0, 0.0003, 0.00075));
      // Sombra propia según la densidad (Beer y polvo) y borde plateado hacia el sol (Henyey-Greenstein, g = 0,7).
      const depth = max(0, density.sub(threshold)).toVar();
      const beer = exp(depth.mul(-4)).toVar();
      const shade = mix(0.45, 1, clamp(beer.mul(beer.mul(beer).oneMinus()).mul(2.6), 0, 1));
      const silver = clamp(float(0.51).div(pow(float(1.49).sub(cosTheta.mul(1.4)), 1.5)), 0, 3);
      const edge = mask.mul(mask.oneMinus()).mul(4);
      const cloud = skyLight.add(u.uCloudSun.mul(shade)).add(u.uCloudSun.mul(silver).mul(edge).mul(0.6)).toVar();
      cloud.mulAssign(max(dayFactor, 0.03).mul(u.uSkyScale));
      // De noche, el resplandor de la ciudad las ilumina desde abajo.
      cloud.addAssign(u.uCityGlow.mul(u.uCloudCityGlow));

      const alpha = exp(depth.mul(u.cloudDensity).mul(-12)).oneMinus().mul(horizonFade).toVar();
      color.subAssign(L0.mul(0.04).mul(u.uSkyScale).mul(alpha));
      // A través de la atmósfera: las lejanas se disuelven en la bruma.
      color.assign(mix(color, mix(color, cloud, Fex), alpha));
    });
    return vec4(color, 1);
  })();
}

/**
 * Cielo para todas las horas: de día el modelo analítico de Preetham de three.js (con sus
 * nubes, ver SkyMesh.js); encima, lo que ese modelo no tiene: la bruma húmeda del horizonte, el
 * crepúsculo, el cielo de noche con el resplandor naranja de la ciudad (que también tiñe las nubes
 * desde abajo), las estrellas fijas en la esfera celeste (giran con la hora) y la luna con su fase
 * real (el lado iluminado es el que mira al sol) y su halo en el aire húmedo.
 * Salida en radiancia lineal (las unidades del modelo de Preetham); el tone mapping es el del juego.
 */
export class SkyDome {
  readonly material: THREE.NodeMaterial;
  readonly mesh: THREE.Mesh;
  readonly uniforms = skyUniforms();

  constructor() {
    this.material = new THREE.NodeMaterial();
    this.material.name = 'GyeSky';
    this.material.side = THREE.BackSide;
    this.material.depthWrite = false;
    this.material.fog = false;
    // Siempre al fondo (z = w).
    const position = modelViewProjection;
    this.material.vertexNode = vec4(position.xy, position.w, position.w);
    this.material.colorNode = skyColor(this.uniforms);
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
  }
}
