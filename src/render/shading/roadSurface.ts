import type { RoadShading } from '../materials';
import { bake, type Node, once, tsl } from '../tsl';

const { Fn, If, abs, dot, float, floor, fract, max, min, mix, mod, mul, smoothstep, sub, vec2, vec3 } = tsl;

/** Guardia numérica para divisiones (no es un parámetro visual). */
export const GYE_ROAD_EPS = float(1e-4);

type RoadValues = RoadShading['surface'];

/**
 * Superficie de una calzada: color, juntas y huellas de cada material (asfalto, losas, adoquines,
 * tierra). La comparten el terreno y los tableros de los puentes; los valores son los de
 * `roadSurfaceUniforms` (render/materials.ts).
 */
export const roadSurface = once((values: RoadValues) => {
  const k = bake(values as never) as Record<string, Node>;
  const { uRoadColor, uRoadDirt, uRoadSlabs, uRoadStyle } = k;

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

  // Color de la calzada del canal k: base por el tono de la foto, y las juntas o huellas del material (el grano lo pone la textura).
  const gyeRoadSurface = Fn(([k, along, across, frame, tone, aa]: Node[]) => {
    const c = uRoadColor.element(k).mul(tone).toVar();
    const style = uRoadStyle.element(k).toVar();
    If(style.greaterThan(0.5).and(style.lessThan(1.5)), () => {
      // Losas de hormigón: juntas transversales y una longitudinal en el eje.
      const joints = max(gyeJoint(along, uRoadSlabs.x, uRoadSlabs.y, aa), gyeBand(across, uRoadSlabs.y.mul(0.5), aa)).toVar();
      c.mulAssign(sub(1.0, uRoadSlabs.z.mul(joints).mul(frame).mul(gyeFine(uRoadSlabs.x, aa))));
    }).ElseIf(style.greaterThan(2.5), () => {
      // Tierra: huellas de llantas a ambos lados del eje y piedritas.
      c.mulAssign(sub(1.0, uRoadDirt.z.mul(gyeBand(abs(across).sub(uRoadDirt.x), uRoadDirt.y.mul(0.5), aa)).mul(frame)));
    });
    return c;
  });

  return { k, gyeRoadHash, gyeRoadNoise, gyeBand, gyeJoint, gyeFine, gyeRoadSurface };
});
