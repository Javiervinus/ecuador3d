import { bake, type Node, once, tsl } from '../tsl';
import type { GroundValues } from '../materials';

const { Fn, If, add, dot, floor, fract, max, mix, mul, smoothstep, sqrt, sub, vec2, vec3 } = tsl;

/** Suelo de cerca según el color de la foto: pasto, tierra con piedritas o grano genérico. */
export const groundShading = once((values: GroundValues) => {
  const { uDetail, uDetailFade, uGrassAmount, uGrassDry, uGrassScale, uGroundClass, uGroundFade, uSoil, uSoilMottle } = bake(values);

  const gyeGroundHash = Fn(([p]: Node[]) => {
    const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
    p3.addAssign(dot(p3, p3.yzx.add(33.33)));
    return fract(p3.x.add(p3.y).mul(p3.z));
  }, { p: 'vec2', return: 'float' });

  const gyeGroundNoise = Fn(([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(gyeGroundHash(i), gyeGroundHash(i.add(vec2(1.0, 0.0))), f.x), mix(gyeGroundHash(i.add(vec2(0.0, 1.0))), gyeGroundHash(i.add(vec2(1.0, 1.0))), f.x), f.y);
  }, { p: 'vec2', return: 'float' });

  // Un patrón de período p se apaga cuando el píxel cubre más de medio período (evita moiré).
  const gyeGroundFine = Fn(([p, aa]: Node[]) => {
    return sub(1.0, smoothstep(0.25, 0.5, aa.div(p)));
  }, { p: 'float', aa: 'float', return: 'float' });

  // Color del suelo: la foto con grano genérico y, de cerca, pasto (hojitas, matas y manchas secas)
  // donde la foto es verde o tierra con piedritas donde es cálida.
  const gyeGroundCover = Fn(([photo, local, aa, dist, green]: Node[]) => {
    const s = sqrt(max(photo, 0.0)).toVar();
    const sum = max(s.r.add(s.g).add(s.b), 1e-3).toVar();
    green.assign(smoothstep(uGroundClass.x, uGroundClass.y, mul(2.0, s.g).sub(s.r).sub(s.b).div(sum)));
    const soil = smoothstep(uGroundClass.z, uGroundClass.w, s.r.sub(s.b).div(sum)).mul(sub(1.0, green)).toVar();
    const grain = gyeGroundNoise(local.div(uDetail.y)).mul(0.6).add(gyeGroundNoise(local.div(uDetail.z)).mul(0.4)).toVar();
    const c = photo.mul(add(1.0, grain.sub(0.5).mul(uDetail.x).mul(sub(1.0, smoothstep(uDetailFade.x, uDetailFade.y, dist))))).toVar();
    const near = sub(1.0, smoothstep(uGroundFade.x, uGroundFade.y, dist)).toVar();
    If(near.greaterThan(0.0), () => {
      // El ruido de valor se agrupa cerca de 0,5: se estira con smoothstep para que haya hojas claras y huecos oscuros.
      const blades = smoothstep(0.3, 0.7, mul(0.5, gyeGroundNoise(local.div(uGrassScale.x)).add(gyeGroundNoise(local.yx.div(uGrassScale.x.mul(0.61)).add(17.0))))).toVar();
      const tufts = smoothstep(0.25, 0.75, gyeGroundNoise(local.div(uGrassScale.y))).toVar();
      const clumps = smoothstep(0.2, 0.8, gyeGroundNoise(local.div(uGrassScale.z).add(5.0))).toVar();
      const dry = smoothstep(0.35, 0.8, gyeGroundNoise(local.div(uGrassScale.w))).mul(uGrassAmount.w).toVar();
      const g = add(1.0, blades.sub(0.5).mul(uGrassAmount.x).mul(gyeGroundFine(uGrassScale.x, aa))).toVar();
      g.addAssign(tufts.sub(0.5).mul(uGrassAmount.y).mul(gyeGroundFine(uGrassScale.y, aa)));
      g.addAssign(clumps.sub(0.5).mul(uGrassAmount.z));
      const grass = c.mul(max(g, 0.0)).mul(mix(vec3(1.0), uGrassDry, dry)).toVar();
      const edge = aa.div(uSoil.x).toVar();
      const pebble = smoothstep(sub(1.0, uSoil.y).sub(edge), sub(1.0, uSoil.y).add(edge), gyeGroundNoise(local.div(uSoil.x))).toVar();
      const mottle = gyeGroundNoise(local.div(uSoil.w)).toVar();
      const dirt = c.mul(add(1.0, mottle.sub(0.5).mul(uSoilMottle))).mul(sub(1.0, uSoil.z.mul(pebble).mul(gyeGroundFine(uSoil.x, aa)))).toVar();
      c.assign(mix(c, grass, green.mul(near)));
      c.assign(mix(c, dirt, soil.mul(near)));
    });
    return c;
  });

  return { gyeGroundCover };
});
