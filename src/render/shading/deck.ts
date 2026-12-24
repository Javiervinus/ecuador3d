import { Color } from 'three/webgpu';
import pavement from '../../../config/pavement.json';
import { footprint, materialLayer, sampleMaterial } from '../materialArray';
import type { RoadShading } from '../materials';
import { nightLight } from '../nightLight';
import { type Node, once, tsl } from '../tsl';
import { GYE_ROAD_EPS, roadSurface } from './roadSurface';

const { BRDF_Lambert, Fn, If, abs, attribute, clamp, diffuseContribution, exp, floor, float, fwidth, int, max, min, mix, mod, positionWorld, select, smoothstep, sub, vec2, vec3, vec4 } = tsl;

/** Tablero: coordenadas en metros (a lo ancho desde el eje, a lo largo). Barandas: a lo largo y altura. */
const aSurfaceUv = attribute('aSurfaceUv', 'vec2');
/** Medio ancho de calzada, código de carriles, canal del material (-1 = concreto) y si tiene veredas. */
const aDeck = attribute('aDeck', 'vec4');

/**
 * Luz de los postes del tablero (irradiancia precalculada por vértice), solo de noche. Es luz
 * difusa ya reflejada por la superficie: se suma como luz propia del material.
 */
export const deckLampLight: Node = attribute('aLamp', 'vec4').xyz
  .mul(nightLight.uLightsOn)
  .mul(BRDF_Lambert({ diffuseColor: diffuseContribution }));

/** Color de la calzada de un tablero, con las marcas de carril y las veredas; 1 en lo que es concreto. */
export const deckSurface = once((values: RoadShading['surface']) => {
  const { k, gyeRoadNoise, gyeBand, gyeJoint, gyeFine, gyeRoadSurface } = roadSurface(values);
  const { uRoadCurb, uRoadMark, uRoadMarkMisc, uRoadMarkMisc2, uRoadMarkRules, uRoadMarkable, uRoadSidewalk, uRoadWalk, uRoadWhite, uRoadYellow } = k;

  return Fn(() => {
    const world = positionWorld.xz.toVar();
    const across = aSurfaceUv.x.toVar();
    const along = aSurfaceUv.y.toVar();
    // Derivadas fuera de cualquier rama no uniforme.
    const fw = fwidth(aSurfaceUv).toVar();
    const { dx, dy } = footprint(world);
    const surf = vec3(1).toVar();
    If(aDeck.z.greaterThan(-0.5), () => {
      const aa = max(fw.x, fw.y).mul(0.75).add(GYE_ROAD_EPS).toVar();
      const halfC = aDeck.x.toVar();
      // Entero: interpolado entre vértices llega como 1,9999 o 2,0001, y las líneas que piden «2 o más» salían picadas.
      const code = aDeck.y.round().toVar();
      const channel = int(aDeck.z.add(0.5)).toVar();
      surf.assign(gyeRoadSurface(channel, along, across, float(1), float(1), aa));
      // Marcas: el código trae los carriles (negativo = un solo sentido).
      const lanes = abs(code).toVar();
      const ad = abs(across).toVar();
      If(lanes.greaterThan(0.5).and(ad.lessThan(halfC)), () => {
        const white = float(0).toVar();
        const yellow = float(0).toVar();
        const laneW = halfC.mul(2).div(lanes).toVar();
        const lh = uRoadMark.x.mul(0.5).toVar();
        const period = mod(along, uRoadMarkMisc.x).toVar();
        const dash = smoothstep(aa.negate(), aa, period).mul(sub(1, smoothstep(uRoadMark.z.sub(aa), uRoadMark.z.add(aa), period))).toVar();
        If(code.greaterThan(0), () => {
          const wide = lanes.greaterThanEqual(uRoadMarkRules.x);
          yellow.assign(select(wide, gyeBand(ad.sub(uRoadMark.y.mul(0.5).add(lh)), lh, aa), gyeBand(across, lh, aa).mul(dash)));
          const j = floor(ad.div(laneW).add(0.5)).toVar();
          If(j.greaterThan(0.5).and(j.lessThan(floor(lanes.mul(0.5)).sub(0.5))), () => {
            white.assign(gyeBand(ad.sub(j.mul(laneW)), lh, aa).mul(dash));
          });
          If(lanes.greaterThanEqual(uRoadMarkRules.y), () => {
            white.assign(max(white, gyeBand(ad.sub(halfC.sub(uRoadMark.w)), lh, aa)));
          });
        }).Else(() => {
          const j = floor(across.add(halfC).div(laneW).add(0.5)).toVar();
          If(j.greaterThan(0.5).and(j.lessThan(lanes.sub(0.5))), () => {
            white.assign(gyeBand(across.add(halfC).sub(j.mul(laneW)), lh, aa).mul(dash));
          });
          If(lanes.greaterThanEqual(uRoadMarkRules.z), () => {
            white.assign(max(white, gyeBand(ad.sub(halfC.sub(uRoadMark.w)), lh, aa)));
          });
        });
        const wear = sub(1, uRoadMarkMisc.w.mul(gyeRoadNoise(world.div(uRoadMarkMisc2.x))));
        const paint = wear.mul(uRoadMarkable.element(channel)).toVar();
        surf.assign(mix(surf, uRoadWhite, clamp(white, 0, 1).mul(paint)));
        surf.assign(mix(surf, uRoadYellow, clamp(yellow, 0, 1).mul(paint)));
      });
      // Veredas a los lados de la calzada, con baldosas y bordillo.
      const outside = ad.sub(halfC).toVar();
      If(aDeck.w.greaterThan(0.5).and(outside.greaterThan(0)), () => {
        const walk = uRoadSidewalk.toVar();
        const tiles = max(gyeJoint(along, uRoadWalk.y, uRoadWalk.z, aa), gyeJoint(outside.sub(uRoadWalk.x), uRoadWalk.y, uRoadWalk.z, aa));
        walk.mulAssign(sub(1, uRoadWalk.w.mul(tiles).mul(gyeFine(uRoadWalk.y, aa))));
        const curb = sub(1, smoothstep(uRoadWalk.x.sub(aa), uRoadWalk.x.add(aa), outside));
        surf.assign(mix(walk, uRoadCurb, curb));
      });
      const { asphalt } = pavement.surfaces;
      surf.mulAssign(mix(vec3(1), sampleMaterial(materialLayer('asphalt'), world, { dx, dy }).tint, asphalt.tint).max(0.05));
    });
    return surf;
  })();
});

/** Pintura de la punta de un muro de rampa (m): cuánto se pinta, el ancho de cada franja (en el muro y en un guardavía), cuánto se inclina por metro de alto, los colores y su desgaste. */
export interface EdgePaint {
  length: number;
  stripe: number;
  beam: number;
  lean: number;
  yellow: string;
  black: string;
  wear: number;
}

/** Franjas amarillas y negras, gastadas, en la punta de un muro (canal -2) y a todo lo largo de un guardavía (canal -4): color, y cuánto cubren de lo de abajo. */
export const edgePaint = (values: RoadShading['surface'], p: EdgePaint): Node => {
  const { gyeRoadNoise } = roadSurface(values);
  const [yellow, black] = [p.yellow, p.black].map((c) => vec3(...new Color(c).toArray()));
  return Fn(() => {
    const at = aSurfaceUv.toVar();
    const across = at.x.add(at.y.mul(p.lean)).toVar();
    // Derivadas fuera de la rama.
    const fw = max(fwidth(across), 1e-3).toVar();
    const fwAt = max(fwidth(at), vec2(1e-3)).toVar();
    const out = vec4(0).toVar();
    const beam = aDeck.z.lessThan(-3.5).toVar();
    If(beam.or(aDeck.z.lessThan(-1.5).and(aDeck.z.greaterThan(-2.5))), () => {
      // De lejos, cuando una franja mide menos que un píxel, queda el color medio.
      const stripe = select(beam, float(p.beam), float(p.stripe)).toVar();
      const edge = abs(mod(across, stripe.mul(2)).sub(stripe)).sub(stripe.div(2));
      const stripes = clamp(edge.div(fw).add(0.5), 0, 1);
      const wall = clamp(sub(p.length, at.x).div(fwAt.x).add(0.5), 0, 1).mul(clamp(at.y.div(fwAt.y).add(0.5), 0, 1));
      const inside = select(beam, float(1), wall);
      const seed = floor(positionWorld.xz.div(37)).mul(5.3);
      const chips = gyeRoadNoise(at.mul(vec2(5, 9)).add(seed)).mul(0.65).add(gyeRoadNoise(at.mul(vec2(23, 31)).add(seed)).mul(0.35));
      const worn = smoothstep(0.52, 0.72, chips.add(select(beam, float(0), at.x.div(p.length).mul(0.12)))).mul(p.wear);
      const dull = gyeRoadNoise(at.mul(vec2(1.1, 2)).add(seed)).mul(0.25).add(0.78);
      out.assign(vec4(mix(black, yellow, stripes).mul(dull), inside.mul(sub(1, worn))));
    });
    return out;
  })();
};

/** Concreto a la intemperie en los bordes de un puente: el color de la mugre, cuánto tiñen los chorreados y las manchas, hasta dónde bajan (m) desde el tope (m sobre la calzada), cuánto se nota el grano, y las juntas (cada cuánto y de qué ancho, m). */
export interface EdgeStain {
  color: string;
  streaks: number;
  patches: number;
  reach: number;
  top: number;
  grain: number;
  joint: readonly number[];
}

/** Por cuánto se multiplica el color de un borde (canales -2 y -3): el agua que chorrea desde el tope, las manchas y el grano; 1 en lo demás. */
export const edgeStain = (values: RoadShading['surface'], s: EdgeStain): Node => {
  const { gyeRoadNoise } = roadSurface(values);
  const dirt = vec3(...new Color(s.color).toArray());
  return Fn(() => {
    const at = aSurfaceUv.toVar();
    // Derivadas fuera de la rama.
    const { dx, dy } = footprint(at);
    const out = vec3(1).toVar();
    If(aDeck.z.lessThan(-1.5).and(aDeck.z.greaterThan(-3.5)), () => {
      const down = max(sub(s.top, at.y), 0);
      // De lejos el chorreado fino mide menos que un píxel: queda su medio.
      const px = max(abs(dx.x).add(abs(dy.x)), 1e-3).toVar();
      const near = clamp(float(0.08).div(px), 0, 1);
      const fine = gyeRoadNoise(at.mul(vec2(3.1, 0.1))).add(mix(float(0.5), gyeRoadNoise(at.mul(vec2(9.7, 0.22))), near)).mul(0.5);
      const run = smoothstep(0.25, 0.85, fine.mul(0.65).add(gyeRoadNoise(at.mul(vec2(0.45, 0.12))).mul(0.5)));
      // Cada chorreado baja hasta donde le toca.
      const reach = gyeRoadNoise(vec2(at.x.mul(2.3), 7)).mul(1.3).add(0.35).mul(s.reach);
      const streak = run.mul(exp(down.div(reach).negate())).mul(s.streaks);
      const patch = gyeRoadNoise(at.mul(vec2(0.21, 0.5))).mul(0.6).add(gyeRoadNoise(at.mul(vec2(1.7, 1.9))).mul(0.4)).mul(s.patches);
      const grain = sampleMaterial(materialLayer('concrete'), at, { dx, dy }).tint;
      // Junta entre dos tramos: una raya oscura; de lejos se pierde.
      const [every, width] = s.joint;
      const joint = sub(1, smoothstep(width / 2, float(width / 2).add(px), abs(mod(at.x, every).sub(every / 2)))).mul(clamp(float(width).div(px), 0, 1));
      out.assign(mix(vec3(1), dirt, clamp(max(streak.add(patch), joint.mul(0.95)), 0, 1)).mul(mix(vec3(1), grain, s.grain).max(0.05)));
    });
    return out;
  })();
};

/** Medidas de una baranda (m): barrotes y postes (cada cuánto y de qué ancho), alto y grosor del pasamanos. */
export interface Railing {
  barSpacing: number;
  bar: number;
  postSpacing: number;
  post: number;
  height: number;
  rail: number;
}

/** Cuánto de cada píxel cubre una baranda (filtro de caja exacto de sus barrotes, postes y pasamanos). */
export function railCover(r: Railing): Node {
  // Cuánto de [0, x] cubren franjas de ancho w cada p (integral del patrón).
  const sum = (x: Node, p: number, w: number): Node => floor(x.div(p)).mul(w).add(min(mod(x, p), w));
  const stripes = (x: Node, p: number, w: number, fw: Node): Node =>
    clamp(sum(x.add(fw.mul(0.5)), p, w).sub(sum(x.sub(fw.mul(0.5)), p, w)).div(fw), 0, 1);
  // Una franja entre las alturas y0 e y1.
  const band = (h: Node, y0: number, y1: number, fw: Node): Node =>
    clamp(min(h.add(fw.mul(0.5)), y1).sub(max(h.sub(fw.mul(0.5)), y0)).div(fw), 0, 1);
  return Fn(() => {
    const uv = aSurfaceUv.toVar();
    const fw = max(fwidth(aSurfaceUv), vec2(1e-4)).toVar();
    const bars = stripes(uv.x, r.barSpacing, r.bar, fw.x);
    const posts = stripes(uv.x, r.postSpacing, r.post, fw.x);
    // Pasamanos arriba y travesaño abajo: franjas en la altura.
    const top = band(uv.y, r.height - r.rail, r.height, fw.y);
    const low = band(uv.y, 0, r.rail, fw.y);
    return max(max(bars, posts), max(top, low));
  })();
}
