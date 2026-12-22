import type { RoadShading } from '../materials';
import { PITCH_CODE_STRIDE, PITCH_SPORT, PITCH_SURFACE } from '../../world/groundFormat';
import { bake, type Node, once, own, ownTexture, tsl } from '../tsl';
import { GYE_ROAD_EPS, roadSurface } from './roadSurface';

const { Fn, If, Loop, PI, abs, add, atan, clamp, dFdx, dFdy, determinant, dot, float, floor, fract, fwidth, int, inverse, length, mat2, max, min, mix, mod, mul, positionView, positionWorld, select, smoothstep, sqrt, step, sub, vec2, vec3 } = tsl;

const GYE_PITCH_STRIDE = float(PITCH_CODE_STRIDE);
const GYE_SPORT_SOCCER = float(PITCH_SPORT.soccer);
const GYE_SPORT_BASKETBALL = float(PITCH_SPORT.basketball);
const GYE_SPORT_VOLLEYBALL = float(PITCH_SPORT.volleyball);
const GYE_SPORT_TENNIS = float(PITCH_SPORT.tennis);
const GYE_SURFACE_PHOTO = float(PITCH_SURFACE.photo);
const GYE_SURFACE_GRASS = float(PITCH_SURFACE.grass);
const GYE_SURFACE_TURF = float(PITCH_SURFACE.turf);
const GYE_SURFACE_HARD = float(PITCH_SURFACE.hard);
const GYE_LAST_SPORT = Object.keys(PITCH_SPORT).length - 1;

/** Texturas de calles y canchas del tramo (ver world/roadWorker.ts, T0…T4) y dónde está. */
const [uRoad0, uRoad1, uRoad2, uRoad3, uRoad4] = [0, 1, 2, 3, 4].map((n) => ownTexture(`road${n}`));
const uRoadOn = own('roadOn', 'float');
const uRoadRect = own('roadRect', 'vec4');

/** Sobre la foto: parques y canchas, y encima calzadas, veredas con bordillo, líneas y pasos cebra. */
export const roadShading = once((roads: RoadShading) => {
  const { k, gyeRoadHash, gyeRoadNoise, gyeBand, gyeJoint, gyeFine, gyeRoadSurface } = roadSurface(roads.surface);
  const { uRoadCurb, uRoadMark, uRoadMarkMisc, uRoadMarkMisc2, uRoadMarkRules, uRoadMarkable, uRoadSidewalk, uRoadWalk, uRoadWalk2, uRoadWhite, uRoadYellow } = k;
  const { uParkColor, uParkFade, uParkMix, uParkTile, uPitchLineColor, uPitchLineW, uPitchScales, uPitchSurface, uRoadCross, uRoadFade, uRoadFeather, uRoadGrid, uRoadLight } = bake(roads.layout);

  const gyeLine = Fn(([d, w, aa]: Node[]) => {
    return gyeBand(d, w.mul(0.5), aa);
  }, { d: 'float', w: 'float', aa: 'float', return: 'float' });

  // Contorno de un rectángulo centrado de medio largo/ancho e.
  const gyeOutline = Fn(([p, e, w, aa]: Node[]) => {
    const a = abs(p).toVar();
    return max(gyeLine(a.x.sub(e.x), w, aa).mul(step(a.y, e.y.add(w.mul(0.5)))), gyeLine(a.y.sub(e.y), w, aa).mul(step(a.x, e.x.add(w.mul(0.5)))));
  }, { p: 'vec2', e: 'vec2', w: 'float', aa: 'float', return: 'float' });

  const gyeIs = Fn(([a, b]: Node[]) => {
    return abs(a.sub(b)).lessThan(0.5);
  }, { a: 'float', b: 'float', return: 'bool' });

  // Líneas reglamentarias escaladas a la cancha (p: a lo largo y a lo ancho desde el centro,
  // H: medio largo y medio ancho). Proporciones de las medidas oficiales de cada deporte.
  const gyePitchLines = Fn(([sport, p, H, w, aa]: Node[]) => {
    const e = H.sub(w.mul(0.5)).toVar();
    const a = abs(p).toVar();
    const L = mul(2.0, e.x).toVar();
    const W = mul(2.0, e.y).toVar();
    const l = gyeOutline(p, e, w, aa).toVar();
    const mid = gyeLine(p.x, w, aa).mul(step(a.y, e.y)).toVar();
    l.assign(max(l, mid));
    If(gyeIs(sport, GYE_SPORT_SOCCER), () => {
      // Círculo central 9,15 m, áreas 16,5 × 40,3 m y 5,5 × 18,3 m, punto penal a 11 m (cancha de 105 × 68).
      l.assign(max(l, gyeLine(length(p).sub(mul(0.0871, L)), w, aa)));
      l.assign(max(l, sub(1.0, smoothstep(w.sub(aa), w.add(aa), length(p)))));
      const box = vec2(mul(0.157, L), mul(0.2965, W)).toVar();
      l.assign(max(l, gyeLine(a.x.sub(e.x.sub(box.x)), w, aa).mul(step(a.y, box.y))));
      l.assign(max(l, gyeLine(a.y.sub(box.y), w, aa).mul(step(e.x.sub(box.x), a.x))));
      const goal = vec2(mul(0.0524, L), mul(0.1346, W)).toVar();
      l.assign(max(l, gyeLine(a.x.sub(e.x.sub(goal.x)), w, aa).mul(step(a.y, goal.y))));
      l.assign(max(l, gyeLine(a.y.sub(goal.y), w, aa).mul(step(e.x.sub(goal.x), a.x))));
      const spot = vec2(a.x.sub(e.x.sub(mul(0.1048, L))), p.y).toVar();
      l.assign(max(l, sub(1.0, smoothstep(w.sub(aa), w.add(aa), length(spot)))));
      l.assign(max(l, gyeLine(length(spot).sub(mul(0.0871, L)), w, aa).mul(step(a.x, e.x.sub(box.x)))));
    }).ElseIf(gyeIs(sport, GYE_SPORT_BASKETBALL), () => {
      // Círculo 1,8 m, zona 5,8 × 4,9 m y triple a 6,75 m del aro, con rectas a 6,6 m del eje (cancha de 28 × 15).
      l.assign(max(l, gyeLine(length(p).sub(mul(0.0643, L)), w, aa)));
      const key = vec2(mul(0.2071, L), mul(0.1633, W)).toVar();
      l.assign(max(l, gyeLine(a.x.sub(e.x.sub(key.x)), w, aa).mul(step(a.y, key.y))));
      l.assign(max(l, gyeLine(a.y.sub(key.y), w, aa).mul(step(e.x.sub(key.x), a.x))));
      l.assign(max(l, gyeLine(length(vec2(a.x.sub(e.x.sub(key.x)), p.y)).sub(mul(0.0643, L)), w, aa).mul(step(a.x, e.x.sub(key.x)))));
      const hoop = e.x.sub(mul(0.0563, L)).toVar();
      const r3 = mul(0.2411, L).toVar();
      const side = mul(0.44, W).toVar();
      const cut = sqrt(max(r3.mul(r3).sub(side.mul(side)), 0.0)).toVar();
      l.assign(max(l, gyeLine(length(vec2(a.x.sub(hoop), p.y)).sub(r3), w, aa).mul(step(a.y, side)).mul(step(a.x, hoop))));
      l.assign(max(l, gyeLine(a.y.sub(side), w, aa).mul(step(hoop.sub(cut), a.x))));
    }).ElseIf(gyeIs(sport, GYE_SPORT_VOLLEYBALL), () => {
      // Líneas de ataque a 3 m de la red (cancha de 18 × 9).
      l.assign(max(l, gyeLine(a.x.sub(e.x.div(3.0)), w, aa).mul(step(a.y, e.y))));
    }).ElseIf(gyeIs(sport, GYE_SPORT_TENNIS), () => {
      // Laterales de singles, líneas de saque a 6,4 m de la red y central (cancha de 23,77 × 10,97).
      const singles = mul(0.75, e.y).toVar();
      const service = mul(0.5385, e.x).toVar();
      l.assign(max(l, gyeLine(a.y.sub(singles), w, aa).mul(step(a.x, e.x))));
      l.assign(max(l, gyeLine(a.x.sub(service), w, aa).mul(step(a.y, singles))));
      l.assign(max(l, gyeLine(p.y, w, aa).mul(step(a.x, service))));
    });
    return l;
  }, { sport: 'float', p: 'vec2', H: 'vec2', w: 'float', aa: 'float', return: 'float' });

  const groundAreas = Fn(([xz, gyeLocal, gyeAA, gyeDist, gyeGreen, gyeGround]: Node[]) => {
    If(uRoadOn.greaterThan(0.5), () => {
      const gCell = xz.sub(uRoadRect.xy).div(uRoadRect.z).mul(uRoadGrid.x).toVar();
      const gUV = gCell.add(1.0).div(uRoadGrid.y).toVar();
      const t3 = uRoad3.sample(gUV).toVar();
      const t4 = uRoad4.sample(gUV).toVar();
      const pitch = sub(1.0, smoothstep(gyeAA.negate(), gyeAA, t3.y)).toVar();
      // Las canchas dentro de un parque tapan sus baldosas.
      const park = sub(1.0, smoothstep(gyeAA.negate(), gyeAA, t3.x)).mul(sub(1.0, gyeGreen)).mul(sub(1.0, pitch)).toVar();
      park.mulAssign(sub(1.0, smoothstep(uParkFade.x, uParkFade.y, gyeDist)));
      If(park.greaterThan(0.0), () => {
        const fine = gyeFine(uParkTile.x, gyeAA).toVar();
        const joint = max(gyeJoint(gyeLocal.x, uParkTile.x, uParkTile.y, gyeAA), gyeJoint(gyeLocal.y, uParkTile.x, uParkTile.y, gyeAA)).toVar();
        const tile = gyeRoadHash(floor(gyeLocal.div(uParkTile.x))).toVar();
        const paved = mix(gyeGround, uParkColor, uParkMix).toVar();
        paved.mulAssign(sub(1.0, uParkTile.z.mul(joint).mul(fine)).mul(add(1.0, tile.sub(0.5).mul(uParkTile.w).mul(fine))));
        gyeGround.assign(mix(gyeGround, paved, park));
      });
      If(pitch.greaterThan(0.0), () => {
        const code = floor(t3.z.add(0.5)).toVar();
        const sport = floor(code.add(0.5).div(GYE_PITCH_STRIDE)).toVar();
        const kind = code.sub(sport.mul(GYE_PITCH_STRIDE)).toVar();
        const surf = gyeGround.toVar();
        const grassy = gyeIs(kind, GYE_SURFACE_GRASS).or(gyeIs(kind, GYE_SURFACE_TURF)).or(gyeIs(kind, GYE_SURFACE_PHOTO).and(gyeGreen.greaterThan(0.5))).toVar();
        If(grassy, () => {
          // Franjas de corte del césped, a lo ancho de la cancha.
          const stripe = mod(floor(t4.x.div(uPitchSurface.x)), 2.0).toVar();
          surf.mulAssign(add(1.0, stripe.sub(0.5).mul(2.0).mul(uPitchSurface.y)));
        }).ElseIf(gyeIs(kind, GYE_SURFACE_HARD), () => {
          surf.mulAssign(add(1.0, gyeRoadNoise(gyeLocal.div(uPitchScales.x)).sub(0.5).mul(uPitchSurface.z).mul(gyeFine(uPitchScales.x, gyeAA))));
        });
        const width = uPitchLineW.element(int(clamp(sport, 0.0, float(GYE_LAST_SPORT)))).toVar();
        const lines = gyePitchLines(sport, t4.xy, t4.zw, width, gyeAA).toVar();
        const wear = sub(1.0, uPitchSurface.w.mul(gyeRoadNoise(gyeLocal.div(uPitchScales.y)))).toVar();
        surf.assign(mix(surf, uPitchLineColor, clamp(lines, 0.0, 1.0).mul(wear)));
        gyeGround.assign(mix(gyeGround, surf, pitch));
      });
    });
  }, 'void');

  const roadMain = Fn(([gyeBase, gyeRoadRGB, gyeRoadA]: Node[]) => {
    If(uRoadOn.greaterThan(0.5), () => {
      const world = positionWorld.xz.toVar();
      const cell = world.sub(uRoadRect.xy).div(uRoadRect.z).mul(uRoadGrid.x).toVar();
      const ruv = cell.add(1.0).div(uRoadGrid.y).toVar();
      const t0 = uRoad0.sample(ruv).toVar();
      const t1 = uRoad1.sample(ruv).toVar();
      const t2 = uRoad2.sample(ruv).toVar();
      // Derivadas fuera de cualquier rama no uniforme.
      const aa = length(fwidth(world)).toVar();
      const codeChange = fwidth(t2.x).div(max(length(fwidth(cell)), GYE_ROAD_EPS)).toVar();
      // Gradientes en metros de mundo: dentro de una misma calle |∇(distancia al eje)| = 1 y
      // |∇(posición a lo largo)| <= 1. Donde el texel mezcla dos calles distintas no se cumple,
      // y ahí se apagan los patrones que dependen del eje (líneas, cebras, juntas).
      const wx = dFdx(world).toVar();
      const wy = dFdy(world).toVar();
      const screenToWorld = mat2(wx.x, wy.x, wx.y, wy.y).toVar();
      const areaPx = abs(determinant(screenToWorld)).toVar();
      const worldGrad = select(areaPx.greaterThan(GYE_ROAD_EPS.mul(length(wx)).mul(length(wy))), inverse(screenToWorld), mat2(0.0)).toVar();
      const gradAcross = length(worldGrad.mul(vec2(dFdx(t1.y), dFdy(t1.y)))).toVar();
      const phase2 = max(dot(t1.zw, t1.zw), GYE_ROAD_EPS).toVar();
      const dPhase = vec2(t1.w.mul(dFdx(t1.z)).sub(t1.z.mul(dFdx(t1.w))), t1.w.mul(dFdy(t1.z)).sub(t1.z.mul(dFdy(t1.w)))).div(phase2).toVar();
      const gradAlong = length(worldGrad.mul(dPhase)).mul(uRoadMarkMisc.x).div(mul(2.0, PI)).toVar();
      const tol = uRoadMarkRules.w.toVar();
      const frameOK = sub(1.0, smoothstep(tol, tol.mul(2.0), abs(gradAcross.sub(1.0)))).mul(sub(1.0, smoothstep(add(1.0, tol), add(1.0, tol.mul(2.0)), gradAlong))).toVar();
      const fade = sub(1.0, smoothstep(uRoadFade.x, uRoadFade.y, length(positionView))).toVar();
      If(fade.greaterThan(0.0).and(aa.greaterThan(0.0)), () => {
        const period = uRoadMarkMisc.x.toVar();
        const owned = clamp(length(t1.zw), 0.0, 1.0).toVar();
        const frame = owned.mul(frameOK).toVar();
        const along = mod(atan(t1.z, t1.w.add(step(owned, 0.0))).div(mul(2.0, PI)).mul(period), period).toVar();
        const across = t1.y.toVar();
        const walkW = t1.x.toVar();
        const hasWalk = step(uRoadWalk.x, walkW).toVar();
        const sdMin = min(min(t0.x, t0.y), min(t0.z, t0.w)).toVar();
        // Calzada: el primer canal que cubre el punto es el que se ve (orden de dibujo).
        const soft = uRoadFeather.mul(sub(1.0, hasWalk)).toVar();
        const covered = float(0.0).toVar();
        const markable = float(0.0).toVar();
        const surf = vec3(0.0).toVar();
        Loop({ start: 0, end: 4, name: 'k' }, ({ k }: Node) => {
          const cov = sub(1.0, smoothstep(aa.negate().sub(soft), aa, t0.element(k))).mul(sub(1.0, covered)).toVar();
          If(cov.greaterThan(0.0), () => {
            surf.addAssign(cov.mul(gyeRoadSurface(k, world, along, across, frame, t2.w, aa)));
            markable.addAssign(cov.mul(uRoadMarkable.element(k)));
          });
          covered.addAssign(cov);
        });
        const road = surf.div(max(covered, GYE_ROAD_EPS)).toVar();
        markable.divAssign(max(covered, GYE_ROAD_EPS));
        road.mulAssign(sub(1.0, uRoadWalk2.w.mul(hasWalk).mul(sub(1.0, smoothstep(0.0, uRoadWalk2.z, sdMin.negate())))));
        // Líneas: el código trae carriles, ancho de carril y sentido de la calle dueña del punto.
        const code = t2.x.toVar();
        const lanes = floor(abs(code).div(uRoadMarkMisc.y)).toVar();
        const laneW = abs(code).sub(lanes.mul(uRoadMarkMisc.y)).toVar();
        const halfW = lanes.mul(laneW).mul(0.5).toVar();
        const white = float(0.0).toVar();
        const yellow = float(0.0).toVar();
        If(lanes.greaterThan(0.5).and(codeChange.lessThan(uRoadMarkMisc2.y)).and(abs(across).lessThan(halfW)), () => {
          const lh = uRoadMark.x.mul(0.5).toVar();
          const dash = smoothstep(aa.negate(), aa, along).mul(sub(1.0, smoothstep(uRoadMark.z.sub(aa), uRoadMark.z.add(aa), along))).toVar();
          const ad = abs(across).toVar();
          If(code.greaterThan(0.0), () => {
            const wide = lanes.greaterThanEqual(uRoadMarkRules.x).toVar();
            yellow.assign(select(wide, gyeBand(ad.sub(uRoadMark.y.mul(0.5).add(lh)), lh, aa), gyeBand(across, lh, aa).mul(dash)));
            const k = floor(ad.div(laneW).add(0.5)).toVar();
            If(k.greaterThan(0.5).and(k.lessThan(floor(lanes.mul(0.5)).sub(0.5))), () => {
              white.assign(gyeBand(ad.sub(k.mul(laneW)), lh, aa).mul(dash));
            });
            If(lanes.greaterThanEqual(uRoadMarkRules.y), () => {
              white.assign(max(white, gyeBand(ad.sub(halfW.sub(uRoadMark.w)), lh, aa)));
            });
          }).Else(() => {
            const k = floor(across.add(halfW).div(laneW).add(0.5)).toVar();
            If(k.greaterThan(0.5).and(k.lessThan(lanes.sub(0.5))), () => {
              white.assign(gyeBand(across.add(halfW).sub(k.mul(laneW)), lh, aa).mul(dash));
            });
            If(lanes.greaterThanEqual(uRoadMarkRules.z), () => {
              white.assign(max(white, gyeBand(ad.sub(halfW.sub(uRoadMark.w)), lh, aa)));
            });
          });
          const open = smoothstep(0.0, uRoadMarkMisc.z, t2.y).mul(frame).toVar();
          white.mulAssign(open);
          yellow.mulAssign(open);
        });
        // Paso cebra: franjas paralelas a la calle alrededor de cada cruce.
        const zebraBand = sub(1.0, smoothstep(uRoadCross.x.mul(0.5).sub(aa), uRoadCross.x.mul(0.5).add(aa), t2.z)).toVar();
        const stripe = fract(across.div(uRoadCross.y)).toVar();
        const stripeAA = aa.div(uRoadCross.y).toVar();
        const zebra = smoothstep(0.0, stripeAA, stripe).mul(sub(1.0, smoothstep(uRoadCross.z.sub(stripeAA), uRoadCross.z.add(stripeAA), stripe))).toVar();
        white.assign(max(white, zebraBand.mul(zebra).mul(frame)));
        const wear = sub(1.0, uRoadMarkMisc.w.mul(gyeRoadNoise(world.div(uRoadMarkMisc2.x)))).toVar();
        road.assign(mix(road, uRoadWhite, clamp(white, 0.0, 1.0).mul(wear).mul(markable)));
        road.assign(mix(road, uRoadYellow, clamp(yellow, 0.0, 1.0).mul(wear).mul(markable)));
        // Vereda con baldosas y bordillo, entre el borde de la calzada y su ancho.
        const walkA = hasWalk.mul(smoothstep(aa.negate(), aa, sdMin)).mul(sub(1.0, smoothstep(walkW.sub(uRoadFeather), walkW.add(aa), sdMin))).toVar();
        const walkGrain = mix(0.5, gyeRoadNoise(world.div(uRoadWalk2.y)), gyeFine(uRoadWalk2.y, aa)).toVar();
        const walk = uRoadSidewalk.mul(add(1.0, walkGrain.sub(0.5).mul(uRoadWalk2.x))).toVar();
        const tiles = max(gyeJoint(along, uRoadWalk.y, uRoadWalk.z, aa).mul(frame), gyeJoint(sdMin.sub(uRoadWalk.x), uRoadWalk.y, uRoadWalk.z, aa)).toVar();
        walk.mulAssign(sub(1.0, uRoadWalk.w.mul(tiles).mul(gyeFine(uRoadWalk.y, aa))));
        const curb = smoothstep(aa.negate(), aa, sdMin).mul(sub(1.0, smoothstep(uRoadWalk.x.sub(aa), uRoadWalk.x.add(aa), sdMin))).toVar();
        walk.assign(mix(walk, uRoadCurb, curb));
        walkA.mulAssign(sub(1.0, covered));
        const alpha = covered.add(walkA).toVar();
        gyeRoadRGB.assign(road.mul(covered).add(walk.mul(walkA)).div(max(alpha, GYE_ROAD_EPS)));
        gyeRoadA.assign(alpha.mul(fade));
        gyeBase.assign(mix(gyeBase, gyeRoadRGB.mul(uRoadLight.x), gyeRoadA));
      });
    });
  }, 'void');

  return { groundAreas, roadMain, uRoadLight };
});
