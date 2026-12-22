import { type Node, tsl } from '../tsl';

const { Fn, If, abs, add, cos, cross, dot, exp, floor, fract, fwidth, length, max, mix, mul, normalize, pow, property, select, sin, smoothstep, sqrt, step, sub, vec2, vec3 } = tsl;

/** Lo que el cielo de día no tiene: estrellas, luna, crepúsculo y resplandor de la ciudad (uniformes: ver render/skyDome.ts). */
export function nightSkyShading(uniforms: Record<string, Node>) {
  const { uCityGlow, uCityGlowFalloff, uEarthshine, uMoonColor, uMoonDirection, uMoonGlow, uMoonRadius, uNightHorizon, uNightLevel, uNightZenith, uStars, uTwilight, uTwilightFalloff } = uniforms;

  const gyeSkyHash = Fn(([p]: Node[]) => {
    const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
    p3.addAssign(dot(p3, p3.yzx.add(33.33)));
    return fract(p3.x.add(p3.y).mul(p3.z));
  }, { p: 'vec2', return: 'float' });

  const gyeSkyNoise = Fn(([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(gyeSkyHash(i), gyeSkyHash(i.add(vec2(1.0, 0.0))), f.x), mix(gyeSkyHash(i.add(vec2(0.0, 1.0))), gyeSkyHash(i.add(vec2(1.0, 1.0))), f.x), f.y);
  }, { p: 'vec2', return: 'float' });

  // Estrellas: a lo más una por celda de una grilla sobre las caras de un cubo, del tamaño de un
  // par de píxeles a cualquier resolución. uStars = (celdas por cara, fracción con estrella,
  // tamaño en píxeles, exponente de brillo: más alto = menos estrellas brillantes).
  const gyeStars = Fn(([d]: Node[]) => {
    const a = abs(d).toVar();
    const major = max(a.x, max(a.y, a.z)).toVar();
    // Tamaño del píxel en celdas, desde la derivada de la dirección (continua entre caras).
    const px = max(length(fwidth(d)).mul(uStars.x).mul(0.5).div(major), 1e-5).toVar();
    const uv = property('vec2');
    const face = property('float');
    If(a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z)), () => {
      uv.assign(d.yz.div(a.x));
      face.assign(select(d.x.greaterThan(0.0), 0.0, 1.0));
    }).ElseIf(a.y.greaterThanEqual(a.z), () => {
      uv.assign(d.xz.div(a.y));
      face.assign(select(d.y.greaterThan(0.0), 2.0, 3.0));
    }).Else(() => {
      uv.assign(d.xy.div(a.z));
      face.assign(select(d.z.greaterThan(0.0), 4.0, 5.0));
    });
    const g = uv.mul(0.5).add(0.5).mul(uStars.x).toVar();
    const seed = floor(g).add(face.mul(157.0)).toVar();
    const center = add(0.2, mul(0.6, vec2(gyeSkyHash(seed.add(11.3)), gyeSkyHash(seed.add(27.9))))).toVar();
    const r = length(fract(g).sub(center)).div(px.mul(uStars.z)).toVar();
    const magnitude = pow(gyeSkyHash(seed.add(41.7)), uStars.w).toVar();
    const tint = mix(vec3(1.0, 0.82, 0.62), vec3(0.78, 0.86, 1.0), gyeSkyHash(seed.add(63.1))).toVar();
    // Qué celdas tienen estrella, sin `If`: en el respaldo WebGL2 el compilador mete ahí adentro la
    // derivada de `px`, que falla si el píxel vecino no entra, y casi todas las estrellas se pierden.
    return tint.mul(magnitude).mul(exp(r.negate().mul(r))).mul(step(gyeSkyHash(seed), uStars.y));
  });

  // Luna: la parte del disco que mira al sol está iluminada (fase y orientación reales), con
  // mares más oscuros y algo de luz cenicienta. uMoonGlow = (brillo del borde, nitidez,
  // halo, nitidez del halo): la dispersión hacia adelante en el aire húmedo.
  const gyeMoon = Fn(([d, sunDir]: Node[]) => {
    const cosM = dot(d, uMoonDirection).toVar();
    const color = vec3(0.0).toVar();
    If(cosM.greaterThan(cos(uMoonRadius)), () => {
      const t = normalize(cross(select(abs(uMoonDirection.y).lessThan(0.99), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0)), uMoonDirection)).toVar();
      const b = cross(uMoonDirection, t).toVar();
      const xy = vec2(dot(d, t), dot(d, b)).div(sin(uMoonRadius)).toVar();
      const z = sqrt(max(sub(1.0, dot(xy, xy)), 0.0)).toVar();
      const n = normalize(xy.x.mul(t).add(xy.y.mul(b)).sub(z.mul(uMoonDirection))).toVar();
      const lit = smoothstep(-0.03, 0.08, dot(n, sunDir)).toVar();
      const maria = gyeSkyNoise(xy.mul(2.3).add(7.0)).mul(0.65).add(gyeSkyNoise(xy.mul(5.1).add(3.0)).mul(0.35)).toVar();
      const albedo = mix(0.6, 1.0, smoothstep(0.35, 0.65, maria)).toVar();
      const edge = sub(1.0, smoothstep(0.94, 1.0, length(xy))).toVar();
      color.assign(uMoonColor.mul(albedo).mul(lit.add(uEarthshine)).mul(edge));
    });
    const c = max(cosM, 0.0).toVar();
    return color.add(uMoonColor.mul(uMoonGlow.x.mul(pow(c, uMoonGlow.y)).add(uMoonGlow.z.mul(pow(c, uMoonGlow.w)))));
  });

  // Capa de noche y crepúsculo que se suma al modelo de día (que de noche queda casi negro).
  const gyeNightSky = Fn(([d, sunDir]: Node[]) => {
    const h = max(d.y, 0.0).toVar();
    const c = mix(uNightHorizon, uNightZenith, sqrt(h)).mul(uNightLevel).toVar();
    c.addAssign(uCityGlow.mul(exp(h.negate().mul(uCityGlowFalloff))));
    const dh = normalize(d.xz.add(1e-5)).toVar();
    const sh = normalize(sunDir.xz.add(1e-5)).toVar();
    c.addAssign(uTwilight.mul(pow(max(dot(dh, sh).mul(0.5).add(0.5), 0.0), 3.0)).mul(exp(h.negate().mul(uTwilightFalloff))));
    return c;
  });

  return { gyeStars, gyeMoon, gyeNightSky };
}
