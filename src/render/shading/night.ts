import { type Node, tsl } from '../tsl';

const { Fn, If, abs, clamp, dot, max, min, mix, select, smoothstep, sqrt, sub, vec3, vec4 } = tsl;

/** Luz de los postes y de los faros del carro sobre una superficie (uniformes: ver render/nightLight.ts). */
export function nightShading(uniforms: Record<string, Node>) {
  const { uHeadColor, uHeadCone, uHeadDir, uHeadPos, uLightsOn, uNightDecode, uNightFade, uNightNear, uNightNearGround, uNightNearRect, uNightRegion, uNightRegionGround, uNightRegionRect, uNightSurface } = uniforms;

  // Luz de los postes que llega al suelo en (x, z) (rgb) y la altura del suelo ahí (a): el mapa
  // fino alrededor del jugador, fundido en su borde con el grueso de toda la ciudad.
  const gyeNightSample = Fn(([xz]: Node[]) => {
    const nearUV = xz.sub(uNightNearRect.xy).div(uNightNearRect.z).toVar();
    const regionUV = xz.sub(uNightRegionRect.xy).div(uNightRegionRect.zw).toVar();
    const a = uNightNear.sample(nearUV).level(0).toVar();
    const b = uNightRegion.sample(regionUV).level(0).toVar();
    const inside = min(nearUV, sub(1.0, nearUV)).mul(uNightNearRect.z).toVar();
    const w = smoothstep(0.0, uNightNearRect.w, min(inside.x, inside.y)).toVar();
    const e = mix(b.rgb.mul(b.rgb), a.rgb.mul(a.rgb), w).toVar();
    const ground = mix(b.a.mul(uNightRegionGround.y).add(uNightRegionGround.x), a.a.mul(uNightNearGround.y).add(uNightNearGround.x), w).toVar();
    return vec4(e, ground);
  });

  // Irradiancia de noche (postes y faros) sobre una superficie en p con normal n (en el mundo).
  // above: altura sobre el suelo; si es negativa, se toma el suelo del mapa de luz.
  // Los muros leen la luz del suelo unos metros delante de ellos (la calle a la que miran).
  const gyeNightLight = Fn(([p, n, above]: Node[]) => {
    const e = vec3(0.0).toVar();
    const on = uLightsOn.mul(uNightDecode).toVar();
    If(on.greaterThan(0.0), () => {
      const s = gyeNightSample(p.xz.add(n.xz.mul(uNightSurface.x))).toVar();
      const h = select(above.lessThan(0.0), p.y.sub(s.a), above).toVar();
      const up = max(n.y, 0.0).mul(sub(1.0, smoothstep(uNightFade.x, uNightFade.y, h))).toVar();
      const side = sub(1.0, abs(n.y)).mul(uNightSurface.y).mul(sub(1.0, smoothstep(uNightFade.z, uNightFade.w, h))).toVar();
      e.assign(s.rgb.mul(on).mul(up.add(side)));
    });
    If(uHeadPos.w.greaterThan(0.0), () => {
      const l = uHeadPos.xyz.sub(p).toVar();
      const d2 = max(dot(l, l), 1e-4).toVar();
      const d = sqrt(d2).toVar();
      l.divAssign(d);
      const cone = smoothstep(uHeadCone.x, uHeadCone.y, dot(l.negate(), uHeadDir.xyz)).mul(smoothstep(uHeadCone.z, uHeadCone.w, d)).toVar();
      const fall = clamp(sub(1.0, d2.mul(d2).div(uHeadDir.w.mul(uHeadDir.w).mul(uHeadDir.w).mul(uHeadDir.w))), 0.0, 1.0).toVar();
      e.addAssign(uHeadColor.mul(uHeadPos.w.mul(cone).mul(fall).mul(fall).mul(max(dot(n, l), 0.0)).div(d2)));
    });
    return e;
  });

  return { gyeNightLight, gyeNightSample };
}
