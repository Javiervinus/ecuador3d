import type { RoadShading } from '../materials';
import { bake, type Node, once, tsl } from '../tsl';

const { Fn, If, abs, add, dot, float, floor, fract, max, min, mix, mod, mul, smoothstep, sub, vec2, vec3 } = tsl;

/** Guardia numérica para divisiones (no es un parámetro visual). */
export const GYE_ROAD_EPS = float(1e-4);

type RoadValues = RoadShading['surface'];

/**
 * Superficie de una calzada: ruido, juntas y patrón de cada material (asfalto, losas, adoquines,
 * tierra). La comparten el terreno y los tableros de los puentes; los valores son los de
 * `roadSurfaceUniforms` (render/materials.ts).
 */
export const roadSurface = once((values: RoadValues) => {
  const k = bake(values as never) as Record<string, Node>;
  const { uRoadColor, uRoadDirt, uRoadGrain, uRoadPaverVariation, uRoadPavers, uRoadPebbles, uRoadSlabs, uRoadStyle } = k;

  // Hash sin seno (Dave Hoskins): estable con coordenadas de mundo grandes.
  const gyeRoadHash = Fn(([p]: Node[]) => {
    const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
    p3.addAssign(dot(p3, p3.yzx.add(33.33)));
    return fract(p3.x.add(p3.y).mul(p3.z));
  }, { p: 'vec2', return: 'float' });

  const gyeRoadNoise = Fn(([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(gyeRoadHash(i), gyeRoadHash(i.add(vec2(1.0, 0.0))), f.x), mix(gyeRoadHash(i.add(vec2(0.0, 1.0))), gyeRoadHash(i.add(vec2(1.0, 1.0))), f.x), f.y);
  }, { p: 'vec2', return: 'float' });

  // 1 dentro de una franja de medio ancho h alrededor de x = 0, con borde suavizado aa.
  const gyeBand = Fn(([x, h, aa]: Node[]) => {
    return sub(1.0, smoothstep(h.sub(aa), h.add(aa), abs(x)));
  }, { x: 'float', h: 'float', aa: 'float', return: 'float' });

  // Juntas de ancho w cada 'period' metros.
  const gyeJoint = Fn(([x, period, w, aa]: Node[]) => {
    const f = mod(x, period).toVar();
    return gyeBand(min(f, period.sub(f)), w.mul(0.5), aa);
  }, { x: 'float', period: 'float', w: 'float', aa: 'float', return: 'float' });

  // Un patrón de período p se apaga cuando el píxel cubre más de medio período (evita moiré).
  const gyeFine = Fn(([p, aa]: Node[]) => {
    return sub(1.0, smoothstep(0.25, 0.5, aa.div(p)));
  }, { p: 'float', aa: 'float', return: 'float' });

  const gyePaverShade = Fn(([uv, aa]: Node[]) => {
    const row = floor(uv.y.div(uRoadPavers.y)).toVar();
    const u = uv.x.add(mod(row, 2.0).mul(uRoadPavers.x).mul(0.5)).toVar();
    const joint = max(gyeJoint(u, uRoadPavers.x, uRoadPavers.z, aa), gyeJoint(uv.y, uRoadPavers.y, uRoadPavers.z, aa)).toVar();
    const fine = gyeFine(uRoadPavers.y, aa).toVar();
    const brick = gyeRoadHash(vec2(floor(u.div(uRoadPavers.x)), row)).toVar();
    return sub(1.0, uRoadPavers.w.mul(joint).mul(fine)).mul(add(1.0, brick.sub(0.5).mul(uRoadPaverVariation).mul(fine)));
  }, { uv: 'vec2', aa: 'float', return: 'float' });

  // Color de la calzada del canal k: base * tono de la foto, grano, manchas y el patrón del material.
  const gyeRoadSurface = Fn(([k, world, along, across, frame, tone, aa]: Node[]) => {
    const g = uRoadGrain.element(k).toVar();
    const grain = mix(0.5, gyeRoadNoise(world.div(g.y)), gyeFine(g.y, aa)).toVar();
    const patches = gyeRoadNoise(world.div(g.w)).toVar();
    const c = uRoadColor.element(k).mul(tone).mul(add(1.0, grain.sub(0.5).mul(g.x))).mul(add(1.0, patches.sub(0.5).mul(g.z))).toVar();
    const style = uRoadStyle.element(k).toVar();
    If(style.greaterThan(0.5).and(style.lessThan(1.5)), () => {
      // Losas de hormigón: juntas transversales y una longitudinal en el eje.
      const joints = max(gyeJoint(along, uRoadSlabs.x, uRoadSlabs.y, aa), gyeBand(across, uRoadSlabs.y.mul(0.5), aa)).toVar();
      c.mulAssign(sub(1.0, uRoadSlabs.z.mul(joints).mul(frame).mul(gyeFine(uRoadSlabs.x, aa))));
    }).ElseIf(style.greaterThan(1.5).and(style.lessThan(2.5)), () => {
      // Adoquines alineados a la calle; lejos de las calles (plazas), a los ejes del mundo.
      c.mulAssign(mix(gyePaverShade(world, aa), gyePaverShade(vec2(along, across), aa), frame));
    }).ElseIf(style.greaterThan(2.5), () => {
      // Tierra: huellas de llantas a ambos lados del eje y piedritas.
      c.mulAssign(sub(1.0, uRoadDirt.z.mul(gyeBand(abs(across).sub(uRoadDirt.x), uRoadDirt.y.mul(0.5), aa)).mul(frame)));
      // Piedritas: manchas redondeadas donde el ruido pasa un umbral (borde suavizado por píxel).
      const pebbleNoise = gyeRoadNoise(world.div(uRoadDirt.w)).toVar();
      const pebbleEdge = aa.div(uRoadDirt.w).toVar();
      const pebble = smoothstep(sub(1.0, uRoadPebbles.x).sub(pebbleEdge), sub(1.0, uRoadPebbles.x).add(pebbleEdge), pebbleNoise).toVar();
      c.mulAssign(sub(1.0, uRoadPebbles.y.mul(pebble).mul(gyeFine(uRoadDirt.w, aa))));
    });
    return c;
  });

  return { k, gyeRoadHash, gyeRoadNoise, gyeBand, gyeJoint, gyeFine, gyeRoadSurface };
});
