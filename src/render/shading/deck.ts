import { Color } from 'three/webgpu';
import pavement from '../../../config/pavement.json';
import { footprint, materialLayer, sampleMaterial } from '../materialArray';
import type { RoadShading } from '../materials';
import { nightLight } from '../nightLight';
import { type Node, once, tsl } from '../tsl';
import { GYE_ROAD_EPS, roadSurface } from './roadSurface';

const { BRDF_Lambert, Fn, If, abs, attribute, cameraPosition, cameraViewMatrix, clamp, diffuseContribution, dot, exp, floor, float, fract, fwidth, int, max, min, mix, mod, normalViewGeometry, normalWorldGeometry, normalize, positionWorld, round, select, smoothstep, sub, vec2, vec3, vec4 } = tsl;

/** Tablero: coordenadas en metros (a lo ancho desde el eje, a lo largo). Barandas: a lo largo y altura. */
const aSurfaceUv = attribute('aSurfaceUv', 'vec2');
/** Medio ancho de calzada, código de carriles, canal del material (-1 = concreto) y si le queda una franja entre la calzada y el borde (con un cuarto más, está en el aire y lleva juntas). En el costado de un vano (canal -5): de qué lado va. En la panza (canal -6): hacia dónde queda su derecha (x, z) y el medio ancho del tablero. */
const aDeck = attribute('aDeck', 'vec4');

/** La luz que los postes dejan en el tablero (irradiancia precalculada por vértice), solo de noche. */
export const deckLamps: Node = attribute('aLamp', 'vec4').xyz.mul(nightLight.uLightsOn);
/** La misma, ya reflejada por la superficie: se suma como luz propia del material. */
export const deckLampLight: Node = deckLamps.mul(BRDF_Lambert({ diffuseColor: diffuseContribution }));

/** Color de la calzada de un tablero, con las marcas de carril y las veredas; 1 en lo que es concreto. */
export const deckSurface = once((values: RoadShading['surface']) => {
  const { k, gyeRoadNoise, gyeBand, gyeFine, gyeRoadSurface } = roadSurface(values);
  const { uRoadMark, uRoadMarkMisc, uRoadMarkRules, uRoadMarkable, uRoadWhite, uRoadYellow } = k;
  const { deck: { age, tone, joint }, surfaces: { asphalt }, wear: W } = pavement;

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
      surf.assign(gyeRoadSurface(channel, along, across, float(1), float(tone), aa));
      // El código trae los carriles (negativo = un solo sentido).
      const lanes = abs(code).toVar();
      const ad = abs(across).toVar();
      // El mismo desgaste que la calle de donde viene (shading/roads.ts): manchas grandes, aceite en medio de cada carril y dos franjas pulidas por las llantas.
      const big = gyeRoadNoise(world.div(9));
      const mid = gyeRoadNoise(world.div(2.3).add(31)).toVar();
      const small = gyeRoadNoise(world.div(0.42).add(7)).toVar();
      surf.mulAssign(big.sub(0.5).mul(2 * asphalt.mottle).add(1).mul(mid.sub(0.5).mul(0.16).add(1)));
      const wide = halfC.mul(2).div(max(lanes, 1)).toVar();
      const off = abs(mod(across.add(halfC), wide).sub(wide.mul(0.5))).toVar();
      const driven = select(lanes.greaterThan(0.5).and(ad.lessThan(halfC)), float(1), float(0)).toVar();
      const oil = exp(off.div(W.oilWidth).pow(2).negate()).mul(smoothstep(0.35, 0.75, mid)).mul(small.mul(0.9).add(0.55));
      const tyre = exp(off.sub(0.78).div(0.24).pow(2).negate()).mul(driven).toVar();
      surf.mulAssign(sub(1, oil.mul(W.oil).mul(driven)).mul(sub(1, tyre.mul(0.09))));
      // La tierra que se junta al pie del borde.
      const outside = ad.sub(halfC).toVar();
      const gutter = select(aDeck.w.greaterThan(0.5), smoothstep(0.1, 0.85, outside), smoothstep(-W.dirt.width, 0, outside));
      const grime = smoothstep(0.25, 0.85, gutter.mul(mid.mul(1.1).add(0.35)).mul(0.4 + age * 0.7));
      surf.assign(mix(surf, vec3(...new Color(W.dirt.color).toArray()).mul(small.mul(0.5).add(0.75)), grime.mul(W.dirt.amount)));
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
            // A la izquierda de quien va, junto al parterre o al vacío, la raya del borde es amarilla, como en la calle (shading/roads.ts).
            const edge = gyeBand(ad.sub(halfC.sub(uRoadMark.w)), lh, aa).toVar();
            yellow.assign(edge.mul(select(across.lessThan(0), float(1), float(0))));
            white.assign(max(white, edge.sub(yellow)));
          });
        });
        // La pintura se va primero donde pisan las llantas y a manchas.
        const lost = smoothstep(1 - W.paint * age, 1.25 - W.paint * age, small.mul(0.55).add(mid.mul(0.45)).add(tyre.mul(0.22)));
        const paint = uRoadMarkable.element(channel).mul(sub(1, lost.mul(0.9))).toVar();
        surf.assign(mix(surf, uRoadWhite.mul(0.78), clamp(white, 0, 1).mul(paint)));
        surf.assign(mix(surf, uRoadYellow.mul(0.8), clamp(yellow, 0, 1).mul(paint)));
      });
      // Juntas de dilatación: goma acanalada de borde a borde, tapada a pedazos por el recapeo, donde la calle nueva se raja. Caen en la junta de la barrera.
      const turn = along.sub(joint.at).div(joint.every).add(0.5).toVar();
      const gap = fract(turn).sub(0.5).mul(joint.every).toVar();
      If(lanes.greaterThan(0.5).and(aDeck.w.sub(round(aDeck.w)).greaterThan(0.1)).and(abs(gap).lessThan(joint.width)), () => {
        const soft = fw.y.mul(0.75).add(GYE_ROAD_EPS).toVar();
        const paved = smoothstep(0.5, 0.56, gyeRoadNoise(vec2(across.div(joint.piece), floor(turn).mul(7.3))).add(small.sub(0.5).mul(0.12))).toVar();
        const ribs = abs(fract(gap.div(joint.rib)).sub(0.5)).mul(2);
        const rubber = vec3(...new Color(joint.color).toArray()).mul(mix(1, smoothstep(0.2, 0.7, ribs).mul(1.3).add(0.35), gyeFine(float(joint.rib), soft)));
        surf.assign(mix(surf, rubber, gyeBand(gap, float(joint.width / 2), soft).mul(sub(1, paved))));
        const crack = gyeBand(gap.add(mid.sub(0.5).mul(0.1)), float(0.012), soft).mul(clamp(float(0.024).div(soft), 0, 1));
        surf.mulAssign(sub(1, crack.mul(paved).mul(0.6)));
      });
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
    const beam = aDeck.z.lessThan(-3.5).and(aDeck.z.greaterThan(-4.5)).toVar();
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

/** Concreto a la intemperie en los bordes de un puente: el color de la mugre, cuánto tiñen los chorreados y las manchas, hasta dónde bajan (m) desde el tope, cuánto se nota el grano, y las juntas (cada cuánto y de qué ancho, m). */
export interface EdgeStain {
  color: string;
  streaks: number;
  patches: number;
  reach: number;
  grain: number;
  joint: readonly number[];
}

/** Lo que lleva debajo un tablero (m): grueso de la losa, cuánto vuela a cada lado, alto y ancho de las vigas y cada cuánto van; los diafragmas entre ellas (cada cuánto, grueso y cuánto más arriba acaban que las vigas); cuánta luz del cielo llega al fondo entre dos vigas y al pie del vuelo; y con qué parte de la separación por píxel el dibujo se funde en su medio. */
export interface Girders {
  slab: number;
  overhang: number;
  depth: number;
  width: number;
  every: number;
  diaphragm: readonly number[];
  shade: readonly number[];
  fade: readonly number[];
}

/** Qué se ve en un punto del costado (canal -5) o de la panza (canal -6) de un tablero: dónde da la mirada en el concreto (m a lo largo, y alto o a lo ancho), la normal en la vista, cuánta luz del cielo le llega y cuánto sol. */
export interface Underside {
  at: Node;
  /** Alto desde el que chorrea el agua. */
  top: Node;
  normal: Node;
  open: Node;
  sunlit: (direction: Node) => Node;
}

/**
 * La losa que vuela y las vigas de un tablero, sin más triángulos que su caja: desde el punto de la caja se sigue la
 * mirada hacia adentro hasta la viga, el diafragma o la losa que toca primero. La caja es la de siempre (costado a
 * ras del borde y panza al pie de las vigas), así que las siluetas no cambian.
 */
export function underside(g: Girders, top: number): Underside {
  const uv = aSurfaceUv;
  // Derivadas fuera de las ramas.
  const px = max(fwidth(uv.y), 1e-4).toVar();
  const side = aDeck.z.lessThan(-4.5).and(aDeck.z.greaterThan(-5.5)).toVar();
  const belly = aDeck.z.lessThan(-5.5).toVar();
  const at = uv.toVar();
  const from = float(top).toVar();
  const open = float(1).toVar();
  const normal = vec3(0, -1, 0).toVar();
  /** Metros bajo la losa que vuela: hasta ahí llega su sombra. */
  const hang = float(-1).toVar();
  const ray = positionWorld.sub(cameraPosition).toVar();
  // Fuera de la rama: three.js la calcula donde se lee por primera vez, y dentro quedaría en cero para el resto del dibujo.
  const n = normalWorldGeometry.toVar();
  If(side, () => {
    normal.assign(n);
    const inward = max(dot(ray.xz, n.xz).negate(), 1e-4).toVar();
    const rise = ray.y.div(inward).toVar();
    // Bajo el canto de la losa: el alma de la primera viga, o la losa por debajo si se mira muy de abajo.
    const y = uv.y.add(rise.mul(g.overhang)).toVar();
    const drop = float(-g.slab).sub(y).toVar();
    const soffit = drop.lessThan(0).toVar();
    const below = clamp(float(-g.slab).sub(uv.y).div(px).add(0.5), 0, 1).toVar();
    const run = min(g.overhang, float(-g.slab).sub(uv.y).div(max(rise, 1e-3)).max(0)).toVar();
    const reach = select(soffit, run, float(g.overhang)).toVar();
    const shift = dot(ray.xz, vec2(n.z, n.x.negate())).mul(aDeck.x).div(inward).mul(reach);
    const seen = select(soffit, float(g.shade[1]), mix(g.shade[1], 1, smoothstep(0, g.overhang * 1.4, drop)));
    If(below.greaterThan(0), () => {
      at.assign(vec2(uv.x.add(shift), select(soffit, reach.negate().sub(g.slab), y)));
      // Por debajo de la losa el agua no chorrea.
      from.assign(select(soffit, float(1e3), mix(float(top), float(-g.slab), below)));
      open.assign(mix(1, seen, below));
      normal.assign(normalize(mix(n, select(soffit, vec3(0, -1, 0), n), below)));
      hang.assign(select(below.greaterThan(0.5), max(drop, 0), float(-1)));
    });
  });
  If(belly, () => {
    const right = vec3(aDeck.x, 0, aDeck.y).toVar();
    const ahead = vec3(aDeck.y, 0, aDeck.x.negate()).toVar();
    const up = max(ray.y, 1e-3).toVar();
    // Metros a lo ancho y a lo largo por cada metro que sube la mirada.
    const across = dot(ray, right).div(up).toVar();
    const along = dot(ray, ahead).div(up).toVar();
    const wide = aDeck.w.sub(g.overhang).mul(2).toVar();
    const gaps = max(round(wide.sub(g.width).div(g.every)), 1).toVar();
    const step = wide.sub(g.width).div(gaps).toVar();
    const q = uv.y.add(wide.div(2)).toVar();
    const within = q.greaterThan(0).and(q.lessThan(wide)).toVar();
    const m = mod(q, step).toVar();
    // Cuánto del píxel es el pie de una viga.
    const foot = select(within, clamp(min(m, float(g.width).sub(m)).div(px).add(0.5), 0, 1).max(clamp(m.sub(step).div(px).add(0.5), 0, 1)), float(0)).toVar();
    const far = float(1e4);
    const toWeb = select(
      within,
      select(across.greaterThan(0), step.sub(m), m.sub(g.width)),
      select(q.lessThan(0), select(across.greaterThan(0), q.negate(), far), select(across.lessThan(0), q.sub(wide), far)),
    ).max(0);
    const web = toWeb.div(max(abs(across), 1e-4)).toVar();
    const [every, thick, lift] = g.diaphragm;
    const s = mod(uv.x.add(along.mul(lift)), every).toVar();
    const toWall = select(along.greaterThan(0), float(every).sub(s), s.sub(thick)).max(0);
    const wall = select(within, toWall.div(max(abs(along), 1e-4)).add(lift), far).toVar();
    const t = min(min(web, wall), g.depth).toVar();
    const inner = vec3(0, -1, 0).toVar();
    If(web.lessThan(g.depth).and(web.lessThanEqual(wall)), () => {
      inner.assign(right.mul(select(across.greaterThan(0), float(-1), float(1))));
    }).ElseIf(wall.lessThan(g.depth).and(s.greaterThan(thick)), () => {
      inner.assign(ahead.mul(select(along.greaterThan(0), float(-1), float(1))));
    });
    const deep = mix(1, g.shade[0], smoothstep(0, g.depth, t)).toVar();
    // De lejos, cuando varias vigas caben en un píxel, queda el medio.
    const lost = smoothstep(step.mul(g.fade[0]), step.mul(g.fade[1]), px).toVar();
    const share = mix(foot, float(g.width).div(step), lost).toVar();
    at.assign(uv.add(vec2(along, across).mul(t).mul(share.oneMinus())));
    from.assign(1e3);
    open.assign(mix(mix(deep, float((1 + g.shade[0]) / 2), lost), 1, share));
    normal.assign(normalize(mix(inner, vec3(0, -1, 0), max(share, lost)).add(vec3(0, -1e-3, 0))));
  });
  const own = side.or(belly).toVar();
  const view = cameraViewMatrix.mul(vec4(normal, 0)).xyz.normalize();
  return {
    at,
    top: from,
    normal: select(own, view, normalViewGeometry).normalize(),
    open,
    // Con el sol alto, el vuelo de la losa da sombra a lo alto de la viga; a la panza no le da.
    sunlit: (direction) => {
      const world = vec4(direction, 0).mul(cameraViewMatrix).xyz.toVar();
      const shadow = world.y.div(max(dot(world, normal), 1e-3)).mul(g.overhang).toVar();
      const lit = smoothstep(shadow.sub(0.03), shadow.add(0.03), hang);
      return select(belly, float(0), select(hang.greaterThanEqual(0), lit, float(1)));
    },
  };
}

/** Por cuánto se multiplica el color de un borde (canales -2, -3 y -5), de una pila (-3,25) o de la panza (-6): el agua que chorrea desde el tope, las manchas y el grano; 1 en lo demás. */
export const edgeStain = (values: RoadShading['surface'], s: EdgeStain, under: Pick<Underside, 'at' | 'top'>): Node => {
  const { gyeRoadNoise } = roadSurface(values);
  const dirt = vec3(...new Color(s.color).toArray());
  return Fn(() => {
    const at = under.at.toVar();
    // Derivadas fuera de la rama, y las de la caja: en el canto de una viga las del punto que se ve saltan.
    const { dx, dy } = footprint(aSurfaceUv);
    const out = vec3(1).toVar();
    If(aDeck.z.lessThan(-1.5).and(aDeck.z.greaterThan(-3.5).or(aDeck.z.lessThan(-4.5))), () => {
      const down = max(under.top.sub(at.y), 0);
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
      const joint = sub(1, smoothstep(width / 2, float(width / 2).add(px), abs(mod(at.x, every).sub(every / 2)))).mul(clamp(float(width).div(px), 0, 1)).mul(select(aDeck.z.greaterThan(-3.1).or(aDeck.z.lessThan(-4.5).and(aDeck.z.greaterThan(-5.5))), float(1), float(0)));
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
