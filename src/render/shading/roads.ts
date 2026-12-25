import type { RoadShading } from '../materials';
import { EARTH_WALK, HEXED, PITCH_CODE_STRIDE, PITCH_SPORT, PITCH_SURFACE } from '../../world/groundFormat';
import { bake, type Node, once, own, ownTexture, tsl } from '../tsl';
import config from '../../../config/pavement.json';
import { look as vergeLook } from '../../../config/avenues/samborondon-verge.json';
import { PATCH, PATCH_CODE } from '../../world/streets/patches';
import { GRID_AT, GRID_CODE, GRID_STRIDE } from '../../world/streets/grids';
import { VERGE } from '../../world/streets/verge';
import { materialLayer, sampleMaterial } from '../materialArray';
import { type Finish, finishLayer, finishLook, linear, pick, type Skin } from './pavement';
import { GYE_ROAD_EPS, roadSurface } from './roadSurface';

const { Fn, If, Loop, PI, abs, add, atan, clamp, dFdx, dFdy, dot, exp, float, floor, fract, fwidth, int, ivec2, length, max, min, mix, mod, mul, positionWorld, select, sign, smoothstep, sqrt, step, sub, vec2, vec3, vec4 } = tsl;

const GYE_PITCH_STRIDE = float(PITCH_CODE_STRIDE);
const GYE_SPORT_SOCCER = float(PITCH_SPORT.soccer);
const GYE_SPORT_BASKETBALL = float(PITCH_SPORT.basketball);
const GYE_SPORT_VOLLEYBALL = float(PITCH_SPORT.volleyball);
const GYE_SPORT_TENNIS = float(PITCH_SPORT.tennis);
const GYE_SURFACE_PHOTO = float(PITCH_SURFACE.photo);
const GYE_SURFACE_GRASS = float(PITCH_SURFACE.grass);
const GYE_SURFACE_TURF = float(PITCH_SURFACE.turf);
const GYE_SURFACE_BLUE = float(PITCH_SURFACE.blue);
const GYE_SURFACE_TEAL = float(PITCH_SURFACE.teal);
const GYE_LAST_SPORT = Object.keys(PITCH_SPORT).length - 1;

/** Cuánto entra la calzada bajo el bordillo (m): el contorno de la vereda levantada pasa por ahí. */
export const CURB_INSET = 0.06;

/** Texturas de calles y canchas del tramo (ver world/roadWorker.ts, T0…T4) y dónde está. */
const [uRoad0, uRoad1, uRoad2, uRoad3, uRoad4] = [0, 1, 2, 3, 4].map((n) => ownTexture(`road${n}`));
const uRoadOn = own('roadOn', 'float');
const uRoadRect = own('roadRect', 'vec4');

/** Sobre la foto: parques y canchas, y encima calzadas, veredas con bordillo, líneas y pasos cebra. */
export const roadShading = once((roads: RoadShading) => {
  const { k, gyeRoadHash, gyeRoadNoise, gyeBand, gyeJoint, gyeFine, gyeRoadSurface } = roadSurface(roads.surface);
  const { uRoadColor, uRoadMark, uRoadMarkMisc, uRoadMarkMisc2, uRoadMarkRules, uRoadWalk, uRoadWhite, uRoadYellow } = k;
  const { drawOrder } = roads;
  const { uParkColor, uParkFade, uParkMix, uParkTile, uPitchBlue, uPitchLawn, uPitchLineColor, uPitchLineW, uPitchScales, uPitchSurface, uPitchTeal, uPitchTurf, uRoadCross, uRoadFade, uRoadFeather, uRoadGrid } = bake(roads.layout);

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

  /** Lo que las calles saben del suelo en un punto: T3, T4 y la pieza de la que es parte (streets/pieces.ts; −1 = no se sabe). */
  const groundRead = (xz: Node): { t3: Node; t4: Node; piece: Node } => {
    const at = xz.sub(uRoadRect.xy).div(uRoadRect.z).mul(uRoadGrid.x).add(1.0).div(uRoadGrid.y).toVar();
    const t3 = uRoad3.sample(at).level(0).toVar();
    const t4 = uRoad4.sample(at).level(0).toVar();
    const known = uRoadOn.greaterThan(0.5).and(t3.y.greaterThan(float(roads.influence - 0.1)));
    return { t3, t4, piece: select(known, t4.x, float(-1)).toVar() };
  };

  const groundAreas = Fn(([t3, t4, gyeLocal, gyeAA, gyeDist, gyeGreen, gyeGround, gyeTone, gyeNear, gyeCover]: Node[]) => {
    If(uRoadOn.greaterThan(0.5), () => {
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
        const light = dot(gyeTone, vec3(0.2126, 0.7152, 0.0722)).toVar();
        const soccer = gyeIs(sport, GYE_SPORT_SOCCER).toVar();
        // El césped sintético sale casi negro en la foto: en una cancha de fútbol, lo oscuro es césped.
        const untold = gyeIs(kind, GYE_SURFACE_PHOTO).or(gyeIs(kind, GYE_SURFACE_GRASS)).toVar();
        const turf = gyeIs(kind, GYE_SURFACE_TURF).or(untold.and(soccer).and(light.lessThan(uPitchTurf.w)).and(gyeTone.g.greaterThan(gyeTone.b))).toVar();
        const lawn = turf.not().and(gyeIs(kind, GYE_SURFACE_GRASS).or(gyeIs(kind, GYE_SURFACE_PHOTO).and(gyeGreen.greaterThan(0.5)))).toVar();
        If(turf.or(lawn), () => {
          // Franjas de corte del césped, a lo ancho de la cancha.
          const stripe = mod(floor(t4.x.div(uPitchSurface.x)), 2.0).toVar();
          surf.assign(select(turf, uPitchTurf.xyz, uPitchLawn.xyz.mul(clamp(light.div(uPitchLawn.w), 0.85, 1.15))));
          surf.mulAssign(add(1.0, stripe.sub(0.5).mul(2.0).mul(uPitchSurface.y)));
          gyeCover.assign(mix(gyeCover, 1.0, pitch));
        }).Else(() => {
          // El piso pintado o de tierra: su color es el de la foto, también de cerca.
          surf.assign(mix(gyeGround, gyeTone, gyeNear));
          // Las pintadas van en dos tonos: más claro dentro del triple.
          const [blue, teal] = [gyeIs(kind, GYE_SURFACE_BLUE), gyeIs(kind, GYE_SURFACE_TEAL)];
          If(blue.or(teal), () => {
            const k = t4.z.div(14.0).toVar();
            const hoop = length(vec2(t4.z.sub(k.mul(1.575)).sub(abs(t4.x)), t4.y)).toVar();
            const outer = smoothstep(gyeAA.negate(), gyeAA, hoop.sub(k.mul(6.75))).toVar();
            surf.assign(select(blue, mix(uPitchBlue.element(int(0)), uPitchBlue.element(int(1)), outer), mix(uPitchTeal.element(int(0)), uPitchTeal.element(int(1)), outer)));
          });
          surf.mulAssign(add(1.0, gyeRoadNoise(gyeLocal.div(uPitchScales.x)).sub(0.5).mul(uPitchSurface.z).mul(gyeFine(uPitchScales.x, gyeAA))));
          gyeCover.assign(mix(gyeCover, 2.0, pitch));
        });
        const width = uPitchLineW.element(int(clamp(sport, 0.0, float(GYE_LAST_SPORT)))).toVar();
        const lines = gyePitchLines(sport, t4.xy, t4.zw, width, gyeAA).toVar();
        const wear = sub(1.0, uPitchSurface.w.mul(gyeRoadNoise(gyeLocal.div(uPitchScales.y)))).toVar();
        surf.assign(mix(surf, uPitchLineColor, clamp(lines, 0.0, 1.0).mul(wear)));
        gyeGround.assign(mix(gyeGround, surf, pitch));
      });
    });
  }, 'void');

  const surfaces = config.surfaces as Record<string, Finish & { mottle: number }>;
  const byChannel = (value: (f: Finish & { mottle: number }) => Node) => (channel: Node): Node => pick(channel, drawOrder.map((name) => value(surfaces[name])));
  const channelLayer = byChannel((f) => int(finishLayer(f)));
  const channelLook = byChannel(finishLook);
  const { sidewalk, wear: W } = config;

  /** Distancia con signo al remiendo que dice `mark` (world/streets/patches.ts), en el punto (along, across) de su calle. */
  const patchDistance = (mark: Node, along: Node, across: Node): Node => {
    const { halfLength, halfWidth } = config.streets.patches;
    const code = floor(mark.sub(PATCH_CODE.from).mul(PATCH_CODE.steps).add(0.5)).toVar();
    const digit = (unit: number, levels: number): Node => mod(floor(code.div(unit)), float(levels));
    const nth = (k: Node, levels: number, [lo, hi]: number[]): Node => k.mul((hi - lo) / (levels - 1)).add(lo);
    const lengths = PATCH.period;
    const widths = lengths * PATCH.lengths;
    const sides = widths * PATCH.widths;
    const off = abs(mod(along.sub(digit(1, PATCH.period)).add(PATCH.period / 2), float(PATCH.period)).sub(PATCH.period / 2));
    const side = floor(code.div(sides)).sub((PATCH.sides - 1) / 2).mul(PATCH.sideStep);
    return max(off.sub(nth(digit(lengths, PATCH.lengths), PATCH.lengths, halfLength)), abs(across.sub(side)).sub(nth(digit(widths, PATCH.widths), PATCH.widths, halfWidth)));
  };
  const { plaza } = sidewalk;
  const plazaTurn = (plaza.angleDeg * Math.PI) / 180;
  const plazaAxis: [number, number] = [Math.cos(plazaTurn), Math.sin(plazaTurn)];

  /** Calzadas, veredas y marcas. Escribe color y cobertura, y en `skin` el material que se ve. */
  const roadMain = (gyeRoadRGB: Node, gyeRoadA: Node, skin: Skin, dist: Node, face: Node): void => {
    // Derivadas fuera de cualquier rama no uniforme.
    const world = positionWorld.xz.toVar();
    const aa = length(fwidth(world)).toVar();
    const wx = dFdx(world).toVar();
    const wy = dFdy(world).toVar();
    If(uRoadOn.greaterThan(0.5).and(dist.lessThan(uRoadFade.y)), () => {
      const cell = world.sub(uRoadRect.xy).div(uRoadRect.z).mul(uRoadGrid.x).toVar();
      const ruv = cell.add(1.0).div(uRoadGrid.y).toVar();
      const texel = float(1).div(uRoadGrid.y).toVar();
      const read = (map: Node, at: Node = ruv): Node => map.sample(at).level(0);
      const t0 = read(uRoad0).toVar();
      const t1 = read(uRoad1).toVar();
      const local = cell.mul(uRoadRect.z.div(uRoadGrid.x)).toVar();
      const fade = sub(1.0, smoothstep(uRoadFade.x, uRoadFade.y, dist)).toVar();
      const walkW = t1.x.toVar();
      const hasWalk = step(uRoadWalk.x, walkW).toVar();
      const t3 = read(uRoad3).toVar();
      const t4 = read(uRoad4).toVar();
      // Lejos de las canchas, T4 trae el estado de la calle (ver world/streetWear.ts).
      const known = step(float(roads.influence - 0.1), t3.y).toVar();
      // Barrios sin retiro: de cerca, la vereda sigue hasta las fachadas y tapa el pasto que inventa la foto.
      const { near } = config.ground;
      const paved = known.mul(hasWalk).mul(step(4.0, t4.y)).mul(sub(1.0, smoothstep(near.start, near.end, dist))).toVar();
      // El borde de la calzada va corrido hacia la vereda: ahí empieza el bordillo levantado.
      const sdMin = min(min(t0.x, t0.y), min(t0.z, t0.w)).sub(hasWalk.mul(CURB_INSET)).toVar();
      // La cara del bordillo levantado cae justo en el borde: se pinta entera como bordillo.
      sdMin.assign(select(face, float(0.05), sdMin));
      // El borde de un parterre: bordillo pintado y franja de grava (world/streets/verge.ts).
      const verge = known.mul(t3.z.negate()).toVar();
      const bedded = step(float((VERGE.paint + VERGE.bed) / 2), verge).toVar();
      const painted = max(step(float(VERGE.paint / 2), verge).sub(bedded), step(float((VERGE.bed + VERGE.both) / 2 + 1), verge)).toVar();
      const bedW = bedded.mul(vergeLook.depth).toVar();
      If(sdMin.lessThan(max(max(walkW, bedW), 0.0).add(aa).add(uRoadFeather)).or(paved.greaterThan(0.0)).and(aa.greaterThan(0.0)), () => {
        const t2 = read(uRoad2).toVar();
        // Gradientes en metros de mundo, medidos entre texeles: dentro de una misma calle |∇(distancia al eje)| = 1 y
        // |∇(posición a lo largo)| <= 1. Donde el texel mezcla dos calles distintas no se cumple,
        // y ahí se apagan los patrones que dependen del eje (líneas, cebras, juntas). Tampoco donde las dos no van en escuadra (`markings.square`).
        const ex = read(uRoad1, ruv.add(vec2(texel, 0))).toVar();
        const ez = read(uRoad1, ruv.add(vec2(0, texel))).toVar();
        const metre = uRoadRect.z.div(uRoadGrid.x).toVar();
        const gradient = vec2(ex.y.sub(t1.y), ez.y.sub(t1.y)).div(metre).toVar();
        const gradAcross = length(gradient).toVar();
        const turn = (e: Node): Node => atan(t1.w.mul(e.z).sub(t1.z.mul(e.w)), t1.w.mul(e.w).add(t1.z.mul(e.z)));
        const turns = vec2(turn(ex), turn(ez)).mul(uRoadMarkMisc.x).div(mul(2.0, PI)).div(metre).toVar();
        const gradAlong = length(turns).toVar();
        const codeChange = abs(read(uRoad2, ruv.add(vec2(texel, 0))).x.sub(t2.x)).add(abs(read(uRoad2, ruv.add(vec2(0, texel))).x.sub(t2.x))).toVar();
        const tol = uRoadMarkRules.w.toVar();
        const normal = gradient.div(max(gradAcross, GYE_ROAD_EPS)).toVar();
        const frameOK = sub(1.0, smoothstep(tol, tol.mul(2.0), abs(gradAcross.sub(1.0)))).mul(sub(1.0, smoothstep(add(1.0, tol), add(1.0, tol.mul(2.0)), gradAlong))).mul(sub(1.0, step(config.markings.square, abs(dot(normal, turns))))).toVar();
        const period = uRoadMarkMisc.x.toVar();
        const reach = length(t1.zw).toVar();
        const owned = clamp(reach, 0.0, 1.0).toVar();
        // El largo de este vector trae lo que el worker sabe de la calzada: 1, más 1 si del cruce se sigue derecho y más 2 si
        // es media avenida. Entre dos texeles se acorta hasta 0,88.
        const divided = step(2.3, reach).toVar();
        const onward = step(1.4, reach).sub(divided).add(step(3.25, reach));
        const frame = owned.mul(frameOK).toVar();
        const framed = frame.greaterThan(0.5).toVar();
        const along = mod(atan(t1.z, t1.w.add(step(owned, 0.0))).div(mul(2.0, PI)).mul(period), period).toVar();
        const across = t1.y.toVar();
        const earthen = smoothstep(EARTH_WALK * 0.6, EARTH_WALK * 0.95, t3.w).toVar();
        const wear = clamp(t3.w.sub(earthen.mul(EARTH_WALK)), 0.0, 1.0).toVar();
        const patch = float(3.0).toVar();
        // Estos dos datos no se mezclan entre texeles: se lee el que toca.
        const here = uRoad4.load(ivec2(cell.add(1.0))).toVar();
        const mark = here.y;
        If(known.greaterThan(0.5).and(mark.lessThan(2.0)), () => {
          patch.assign(patchDistance(mark, along, across));
        });
        // Vector a la tapa, a lo largo y a lo ancho: el del texel y lo que falta desde su centro. Con filtro, entre
        // «cerca de una tapa» y «sin tapa» (64) pasaba por cero y dejaba una fila de puntos negros.
        const inCell = fract(cell).sub(0.5).mul(metre).toVar();
        const coverAt = mix(vec2(8.0), here.zw.add(vec2(dot(inCell, vec2(normal.y, normal.x.negate())), dot(inCell, normal))), known).toVar();
        // En un cruce con rombos, ese lugar dice dónde cae el texel dentro de él (world/streets/grids.ts): ahí no van tapas.
        const latticed = known.greaterThan(0.5).and(here.z.greaterThan(GRID_AT / 2)).and(here.z.lessThan(GRID_AT * 4)).toVar();
        coverAt.assign(select(latticed, vec2(64.0), coverAt));
        const big = gyeRoadNoise(local.div(9.0)).toVar();
        const mid = gyeRoadNoise(local.div(2.3).add(31.0)).toVar();
        const small = gyeRoadNoise(local.div(0.42).add(7.0)).toVar();
        const speck = mix(0.5, gyeRoadNoise(local.div(0.075)), gyeFine(float(0.075), aa)).toVar();

        // Calzada: el primer canal que cubre el punto es el que se ve (orden de dibujo).
        const soft = uRoadFeather.mul(sub(1.0, hasWalk)).toVar();
        const covered = float(0.0).toVar();
        const markable = float(0.0).toVar();
        const surf = vec3(0.0).toVar();
        const channel = float(0.0).toVar();
        const most = float(0.0).toVar();
        const inset = hasWalk.mul(CURB_INSET).toVar();
        // El adoquín va de borde recto; lo demás se deshace un poco contra el suelo.
        const paving = float(drawOrder.indexOf('paving'));
        const ragged = small.sub(0.5).mul(soft).mul(0.9).toVar();
        Loop({ start: 0, end: 4, name: 'k' }, ({ k }: Node) => {
          const loose = select(float(k).equal(paving), float(0.0), float(1.0));
          const cov = sub(1.0, smoothstep(aa.negate().sub(soft.mul(0.25).mul(loose)), aa, select(face, float(1.0), t0.element(k).sub(inset).add(ragged.mul(loose))))).mul(sub(1.0, covered)).toVar();
          If(cov.greaterThan(0.0), () => {
            surf.addAssign(cov.mul(gyeRoadSurface(k, along, across, frame, t2.w, aa)));
            markable.addAssign(cov.mul(pick(float(k), drawOrder.map((_, c) => float(roads.surface.uRoadMarkable.value[c])))));
            If(cov.greaterThan(most), () => {
              most.assign(cov);
              channel.assign(float(k));
            });
          });
          covered.addAssign(cov);
        });
        const road = surf.div(max(covered, GYE_ROAD_EPS)).toVar();
        markable.divAssign(max(covered, GYE_ROAD_EPS));
        const hard = step(channel, 1.5).toVar();
        road.mulAssign(add(1.0, big.sub(0.5).mul(pick(channel, drawOrder.map((name) => float(surfaces[name].mottle)))).mul(2.0)).mul(add(1.0, mid.sub(0.5).mul(0.16))));

        // El estacionamiento de adoquín hexagonal: piezas de concreto trabadas, alineadas a la calle, cada una de su tono.
        const hexed = channel.equal(paving).and(t0.w.greaterThan(roads.influence + HEXED / 2)).toVar();
        If(hexed.and(framed), () => {
          const { size, joint, shade, tone, tint } = config.pavers;
          const across1 = Math.round(roads.period / size);
          const wide = roads.period / across1;
          const lattice = vec2(1, Math.sqrt(3));
          const p = vec2(along, across).div(wide).toVar();
          const [a, b] = [mod(p, lattice).sub(lattice.mul(0.5)).toVar(), mod(p.add(lattice.mul(0.5)), lattice).sub(lattice.mul(0.5)).toVar()];
          // La pieza que toca: la del centro más cercano de las dos redes.
          const off = select(dot(a, a).lessThan(dot(b, b)), a, b).toVar();
          const own = floor(p.sub(off).mul(vec2(2, 2 / Math.sqrt(3))).add(0.5)).toVar();
          const rim = sub(0.5, max(abs(off.x), abs(off.x).mul(0.5).add(abs(off.y).mul(Math.sqrt(3) / 2)))).mul(wide);
          const fine = gyeFine(float(wide), aa).toVar();
          road.mulAssign(linear(tint));
          road.mulAssign(add(1.0, gyeRoadHash(vec2(mod(own.x, float(across1 * 2)), own.y.add(200))).sub(0.5).mul(tone).mul(fine)));
          road.mulAssign(sub(1.0, sub(1.0, smoothstep(float(joint / 2).sub(aa), float(joint / 2).add(aa), rim)).mul(shade).mul(fine)));
        });

        // Hormigón: cada losa se vació otro día, y la brea de sus juntas va desigual y a tramos.
        If(abs(channel.sub(drawOrder.indexOf('concrete'))).lessThan(0.5).and(framed), () => {
          const { slabs } = W;
          const long = k.uRoadSlabs.x;
          const inSlab = mod(along, long).sub(long.mul(0.5)).toVar();
          const ahead = vec2(normal.y, normal.x.negate());
          // El centro de la losa en el mundo: el ruido leído ahí es uno solo para toda ella.
          const middle = local.sub(ahead.mul(inSlab)).sub(normal.mul(across.sub(sign(across).mul(long.mul(0.4)))));
          road.mulAssign(add(1.0, gyeRoadNoise(middle.div(slabs.patch)).sub(0.5).mul(slabs.tone).mul(frame)));
          const joint = min(long.mul(0.5).sub(abs(inSlab)), abs(across)).add(small.sub(0.5).mul(slabs.wander)).toVar();
          const tar = gyeBand(joint, float(slabs.width / 2), aa).mul(smoothstep(0.3, 0.45, mid.add(speck.sub(0.5).mul(0.2)))).mul(gyeFine(long, aa));
          road.mulAssign(sub(1.0, tar.mul(slabs.tar).mul(frame)));
        });

        // Huella: las llantas pulen dos franjas y entre ellas gotea el aceite.
        const code = t2.x.toVar();
        const lanes = floor(abs(code).div(uRoadMarkMisc.y)).toVar();
        // Entre dos calles el código interpolado pasa por cualquier valor: un ancho cero daría puntos negros.
        const laneW = max(select(lanes.greaterThan(0.5), abs(code).sub(lanes.mul(uRoadMarkMisc.y)), abs(across).sub(sdMin)), 1.0).toVar();
        // En la intersección cada carro va por su lado: la huella se borra.
        const steady = frame.mul(step(codeChange, uRoadMarkMisc2.y)).mul(smoothstep(-W.trackFade, W.trackFade, t2.y)).toVar();
        const lanePos = select(lanes.greaterThan(0.5).and(mod(lanes, 2.0).greaterThan(0.5)), across.add(laneW.mul(0.5)), across).toVar();
        const laneOff = abs(mod(lanePos, laneW).sub(laneW.mul(0.5))).toVar();
        const oil = exp(laneOff.div(W.oilWidth).pow(2.0).negate()).mul(smoothstep(0.35, 0.75, mid)).mul(add(0.55, small.mul(0.9))).toVar();
        const tyre = exp(laneOff.sub(0.78).div(0.24).pow(2.0).negate()).toVar();
        road.mulAssign(sub(1.0, oil.mul(W.oil).mul(steady).mul(hard)));
        road.mulAssign(sub(1.0, tyre.mul(0.09).mul(steady).mul(hard)));

        // Remiendos: asfalto más nuevo, con la junta de brea alrededor.
        const inPatch = sub(1.0, smoothstep(aa.negate(), aa, patch.add(small.sub(0.5).mul(0.08)))).mul(hard).mul(smoothstep(0.0, 0.15, frame)).toVar();
        const seam = gyeBand(patch, float(W.seam), aa).mul(hard).mul(smoothstep(0.0, 0.15, frame)).mul(add(0.4, small.mul(0.6)));
        road.assign(mix(road, uRoadColor.element(int(0)).mul(W.patchShade).mul(add(0.9, small.mul(0.2))), inPatch.mul(0.85)));
        road.mulAssign(sub(1.0, seam.mul(W.seamShade)));

        // Grietas: una malla fina donde la calle está peor, y alguna larga que la cruza.
        const tired = smoothstep(W.cracks.from, float(W.cracks.from + 0.14), mix(big, mid, 0.35).add(wear.mul(0.3))).mul(hard).mul(sub(1.0, inPatch)).toVar();
        const near = sub(1.0, smoothstep(35.0, 70.0, dist)).toVar();
        const crack = float(0.0).toVar();
        If(near.greaterThan(0.0).and(hard.greaterThan(0.5)).and(covered.greaterThan(0.0)), () => {
          const scale = float(4.0 / W.cracks.metres);
          const net = sampleMaterial(materialLayer('dirt'), local.mul(scale), { dx: wx.mul(scale), dy: wy.mul(scale) }, false);
          crack.assign(smoothstep(0.62, 0.3, net.tint.g).mul(tired).mul(sub(1.0, step(0.5, channel).mul(0.8))));
          // Una curva de nivel del ruido, con el ancho en metros (se divide por su pendiente).
          const level = (at: Node): Node => gyeRoadNoise(at.div(W.cracks.lineScale)).add(gyeRoadNoise(at.div(0.9)).mul(0.22)).add(gyeRoadNoise(at.div(0.21)).mul(0.05));
          const line = level(local).toVar();
          const slope = length(vec2(level(local.add(vec2(0.05, 0.0))).sub(line), level(local.add(vec2(0.0, 0.05))).sub(line))).div(0.05).toVar();
          const off = abs(line.sub(0.635)).div(max(slope, 0.12)).toVar();
          const long = gyeBand(off, float(W.cracks.line), max(aa.mul(0.7), 0.004)).mul(clamp(float(W.cracks.line * 3).div(aa), 0.25, 1.0)).mul(smoothstep(0.35, 0.7, big.add(wear.mul(0.35)).sub(0.2))).mul(sub(1.0, inPatch));
          crack.assign(max(crack, long.mul(0.8)).mul(near));
        });
        road.mulAssign(sub(1.0, crack.mul(W.cracks.shade)));

        // La línea de pare va antes del paso cebra, en la mitad de la calle por donde se llega. Su centro, medido desde el del paso.
        const { stopLine } = config;
        const { arrow } = stopLine;
        const halt = uRoadCross.x.mul(0.5).add(stopLine.gap).toVar();
        const arriving = float(0.0).toVar();
        If(lanes.greaterThan(0.5).and(framed).and(t2.z.lessThan(halt.add(stopLine.solid))).and(codeChange.lessThan(uRoadMarkMisc2.y)), () => {
          const ahead = read(uRoad2, ruv.add(vec2(normal.y, normal.x.negate()).mul(texel))).toVar();
          // Hacia adelante se acerca la intersección: llega quien va en el sentido del eje. Y el paso cebra también tiene que
          // quedar adelante: entre él y la intersección no se para nadie.
          const coming = step(ahead.y, t2.y).toVar();
          const crossing = step(ahead.z, t2.z).toVar();
          const lane = select(code.lessThan(0.0), coming.mul(crossing), select(coming.greaterThan(0.5), step(0.15, across).mul(crossing), step(across, -0.15).mul(crossing.oneMinus())));
          const beyond = t2.y.sub(t2.z).toVar();
          arriving.assign(lane.mul(smoothstep(0.0, 0.3, beyond)).mul(step(beyond, 17.0)).mul(step(abs(across), lanes.mul(laneW).mul(0.5))).mul(frame));
        });
        // Líneas: el código trae carriles, ancho de carril y sentido de la calle dueña del punto.
        const halfW = lanes.mul(laneW).mul(0.5).toVar();
        const white = float(0.0).toVar();
        const yellow = float(0.0).toVar();
        // La raya del borde de la calzada (`from` = su distancia al eje) termina entera en la boca de otra calle: el cambio de
        // calle se mira media celda hacia el bordillo, y corta si ahí todavía hay calzada; donde empieza justo bajo la raya,
        // quedaba un hilo de puntos. `joined`: más allá de la raya sigue la calzada, dos medias avenidas que se tocan.
        const joined = float(0.0).toVar();
        const edgeLine = (from: Node, lh: Node): Node => {
          const line = gyeBand(from, lh, aa).toVar();
          If(line.greaterThan(0.0), () => {
            const out = ruv.add(normal.mul(sign(across)).mul(texel).mul(0.5)).toVar();
            const own = read(uRoad2, out).x.toVar();
            const change = abs(read(uRoad2, out.add(vec2(texel, 0))).x.sub(own)).add(abs(read(uRoad2, out.add(vec2(0, texel))).x.sub(own)));
            const beside = read(uRoad0, out).toVar();
            const kerbed = step(0.0, min(min(beside.x, beside.y), min(beside.z, beside.w))).toVar();
            joined.assign(sub(1.0, kerbed).mul(step(abs(across).add(0.3), abs(read(uRoad1, out).y))));
            line.mulAssign(max(step(change, uRoadMarkMisc2.y), kerbed));
          });
          return line;
        };
        If(lanes.greaterThan(0.5).and(codeChange.lessThan(uRoadMarkMisc2.y)).and(abs(across).lessThan(halfW)), () => {
          const lh = uRoadMark.x.mul(0.5).toVar();
          const dash = smoothstep(aa.negate(), aa, along).mul(sub(1.0, smoothstep(uRoadMark.z.sub(aa), uRoadMark.z.add(aa), along))).toVar();
          // Al llegar a la línea de pare ya no se cambia de carril: la raya es continua.
          const parting = max(dash, arriving).toVar();
          const ad = abs(across).toVar();
          If(code.greaterThan(0.0), () => {
            const wide = lanes.greaterThanEqual(uRoadMarkRules.x).toVar();
            yellow.assign(select(wide, gyeBand(ad.sub(uRoadMark.y.mul(0.5).add(lh)), lh, aa), gyeBand(across, lh, aa).mul(dash)));
            const k = floor(ad.div(laneW).add(0.5)).toVar();
            If(k.greaterThan(0.5).and(k.lessThan(floor(lanes.mul(0.5)).sub(0.5))), () => {
              white.assign(gyeBand(ad.sub(k.mul(laneW)), lh, aa).mul(parting));
            });
            If(lanes.greaterThanEqual(uRoadMarkRules.y), () => {
              white.assign(max(white, edgeLine(ad.sub(halfW.sub(uRoadMark.w)), lh)));
            });
          }).Else(() => {
            const k = floor(across.add(halfW).div(laneW).add(0.5)).toVar();
            If(k.greaterThan(0.5).and(k.lessThan(lanes.sub(0.5))), () => {
              white.assign(gyeBand(across.add(halfW).sub(k.mul(laneW)), lh, aa).mul(parting));
            });
            If(lanes.greaterThanEqual(uRoadMarkRules.z), () => {
              // A la izquierda de quien va, la del medio de la avenida, amarilla; la que bordea un parterre se pinta más abajo.
              const edge = edgeLine(ad.sub(halfW.sub(uRoadMark.w)), lh).toVar();
              const middle = edge.mul(divided).mul(step(across, 0.0)).toVar();
              yellow.assign(middle.mul(joined));
              white.assign(max(white, edge.sub(middle)));
            });
          });
          // Toda raya acaba en la línea de pare: ni la cruza ni se mete en el paso cebra.
          const open = smoothstep(0.0, uRoadMarkMisc.z, t2.y).mul(smoothstep(aa.negate(), aa, t2.z.sub(halt))).mul(frame).toVar();
          white.mulAssign(open);
          yellow.mulAssign(open);
        });
        // La raya amarilla del parterre sigue su bordillo, si de verdad lo hay al lado. Va con los datos del texel, sin mezclar:
        // en uno angosto, la mezcla ya trae los de la otra calzada.
        const edgeAt = (at: Node): Node => {
          const s = read(uRoad0, at).toVar();
          return min(min(s.x, s.y), min(s.z, s.w));
        };
        const inner = gyeBand(min(min(t0.x, t0.y), min(t0.z, t0.w)).add(uRoadMark.w), uRoadMark.x.mul(0.5), aa).toVar();
        If(inner.greaterThan(0.0), () => {
          const at = ivec2(cell.add(1.0));
          const own = uRoad1.load(at).toVar();
          const lined = step(own.y, 0.0).mul(step(2.3, length(own.zw))).mul(step(uRoad2.load(at).x, uRoadMarkRules.z.mul(uRoadMarkMisc.y).negate())).toVar();
          If(lined.greaterThan(0.0), () => {
            const [dx, dz] = [vec2(texel.mul(0.75), 0.0), vec2(0.0, texel.mul(0.75))];
            const beside = max(max(edgeAt(ruv.add(dx)), edgeAt(ruv.sub(dx))), max(edgeAt(ruv.add(dz)), edgeAt(ruv.sub(dz))));
            const open = smoothstep(0.0, uRoadMarkMisc.z, t2.y).mul(smoothstep(aa.negate(), aa, t2.z.sub(halt)));
            yellow.assign(max(yellow, inner.mul(step(0.05, beside)).mul(open)));
          });
        });
        // Paso cebra: franjas paralelas a la calle alrededor de cada cruce.
        const zebraBand = sub(1.0, smoothstep(uRoadCross.x.mul(0.5).sub(aa), uRoadCross.x.mul(0.5).add(aa), t2.z)).toVar();
        const stripe = fract(across.div(uRoadCross.y)).toVar();
        const stripeAA = aa.div(uRoadCross.y).toVar();
        const zebra = smoothstep(0.0, stripeAA, stripe).mul(sub(1.0, smoothstep(uRoadCross.z.sub(stripeAA), uRoadCross.z.add(stripeAA), stripe))).toVar();
        white.assign(max(white, zebraBand.mul(zebra).mul(frame)));
        // Línea de pare y, antes de ella, la flecha de cada carril en las avenidas: solo donde de verdad se puede seguir derecho.
        If(arriving.greaterThan(0.0), () => {
          white.assign(max(white, gyeBand(t2.z.sub(halt), float(stopLine.width / 2), aa).mul(arriving)));
          const avenue = lanes.greaterThanEqual(select(code.lessThan(0.0), uRoadMarkRules.z, uRoadMarkRules.y));
          If(onward.greaterThan(0.5).and(avenue), () => {
            const { head } = arrow;
            const y = t2.z.sub(halt).sub(arrow.gap).toVar();
            const side = laneOff.sub(y.mul(head.halfWidth / head.length)).mul(head.length / Math.hypot(head.length, head.halfWidth));
            const barb = y.sub(head.length).add(float(head.halfWidth).sub(laneOff).mul(head.barb / (head.halfWidth - arrow.halfWidth)));
            const shaft = max(laneOff.sub(arrow.halfWidth), max(y.sub(arrow.length), float(head.length / 2).sub(y)));
            white.assign(max(white, sub(1.0, smoothstep(aa.negate(), aa, min(max(side, barb), shaft))).mul(arriving)));
          });
        });
        // Rombos de «no bloquear»: un borde y dos familias de diagonales que se encuentran en él.
        If(latticed, () => {
          const { cell: size, width } = config.streets.grid;
          const cells = here.y.sub(GRID_CODE);
          const [n, m] = [mod(cells, GRID_STRIDE), floor(cells.div(GRID_STRIDE))];
          const fromEdge = (u: Node, v: Node): Node => min(min(u, n.sub(u)), min(v, m.sub(v))).mul(size);
          const [u, v] = [t4.z.sub(GRID_AT).toVar(), t4.w];
          const inside = fromEdge(u, v).toVar();
          const line = (e: Node): Node => abs(fract(e.add(0.5)).sub(0.5)).mul(size / Math.SQRT2);
          const cross = gyeBand(min(line(u.add(v)), line(u.sub(v))), float(width / 2), aa).mul(step(0.0, inside));
          // Más allá del texel que toca el borde, el lugar se mezcla con el de lo que hay afuera: ahí no se pinta.
          white.assign(max(white, max(cross, gyeBand(inside, float(width / 2), aa)).mul(step(fromEdge(here.z.sub(GRID_AT), here.w).negate(), 1.0))));
        });
        // Al pie del bordillo pintado de una franja de grava, su línea.
        yellow.assign(max(yellow, painted.mul(bedded).mul(gyeBand(sdMin.add(vergeLook.paint.line.at), float(vergeLook.paint.line.width / 2), aa))));
        // La pintura se va primero donde pisan las llantas y a manchas. La amarilla va por el medio o junto al parterre: no las pisa.
        const blotch = small.mul(0.55).add(mid.mul(0.45)).add(speck.sub(0.5).mul(0.5)).toVar();
        const left = (worn: Node): Node => sub(1.0, smoothstep(sub(1.0, mul(W.paint, wear)), sub(1.25, mul(W.paint, wear)), clamp(worn, 0.0, 1.0)).mul(0.9));
        const paint = markable.mul(sub(1.0, inPatch)).mul(sub(1.0, crack.mul(0.7))).toVar();
        road.assign(mix(road, uRoadWhite.mul(0.78), clamp(white, 0.0, 1.0).mul(paint).mul(left(blotch.add(tyre.mul(0.22))))));
        road.assign(mix(road, uRoadYellow.mul(0.8), clamp(yellow, 0.0, 1.0).mul(paint).mul(left(blotch))));

        // Tierra y maleza contra el bordillo.
        const gutter = hasWalk.mul(smoothstep(float(W.dirt.width), 0.0, sdMin.negate())).toVar();
        const grime = smoothstep(0.25, 0.85, gutter.mul(add(0.35, mid.mul(1.1))).mul(add(0.4, wear.mul(0.7)))).toVar();
        const dirtColor = linear(W.dirt.color);
        road.assign(mix(road, dirtColor.mul(add(0.75, small.mul(0.5))), grime.mul(W.dirt.amount)));
        const weedAt = hasWalk.mul(gyeBand(sdMin, float(0.07), aa)).mul(smoothstep(0.62, 0.72, small.mul(0.55).add(mid.mul(0.45)).add(wear.mul(0.12)))).toVar();
        road.assign(mix(road, linear(W.weeds.color).mul(add(0.5, speck)), weedAt.mul(W.weeds.amount)));

        // El escalón deja la cuneta en sombra.
        road.mulAssign(sub(1.0, exp(min(sdMin, 0.0).div(0.09)).mul(hasWalk).mul(0.4)));

        // Tapas de alcantarilla.
        const coverR = length(coverAt).toVar();
        // En una calle angosta caería sobre la rejilla del sumidero: ahí no va. Del centro de la tapa al bordillo de este lado.
        const beside = coverAt.y.mul(sign(across)).sub(sdMin);
        const room = hasWalk.mul(step(beside, W.drain.width + W.cover.radius + W.cover.ring + 0.15)).oneMinus();
        const lidOn = hard.mul(framed.select(1.0, 0.0)).mul(room).toVar();
        const lid = sub(1.0, smoothstep(sub(W.cover.radius, aa), add(W.cover.radius, aa), coverR)).mul(lidOn).toVar();
        const rim = sub(1.0, smoothstep(sub(W.cover.radius + W.cover.ring, aa), add(W.cover.radius + W.cover.ring, aa), coverR)).mul(lidOn).toVar();
        const studs = smoothstep(0.35, 0.65, abs(fract(coverAt.x.add(coverAt.y).div(0.09)).sub(0.5)).add(abs(fract(coverAt.x.sub(coverAt.y).div(0.09)).sub(0.5)))).mul(gyeFine(float(0.09), aa));
        road.assign(mix(road, linear(sidewalk.curb.color).mul(0.7), rim.mul(0.8)));
        road.assign(mix(road, linear(W.cover.color).mul(add(0.75, studs.mul(0.7))).mul(smoothstep(0.0, 0.035, abs(coverR.sub(W.cover.radius))).mul(0.7).add(0.3)), lid));

        // Sumideros: una rejilla contra el bordillo, a la altura de cada tapa, y su boca en la cara del bordillo.
        const { drain } = W;
        const gap = abs(coverAt.x).sub(drain.half).toVar();
        const grateAt = hasWalk.mul(framed.select(1.0, 0.0)).mul(sub(1.0, smoothstep(aa.negate(), aa, gap))).mul(step(abs(coverAt.y), 25.0)).toVar();
        const grate = grateAt.mul(smoothstep(aa.negate(), aa, sdMin.add(drain.width + 0.06))).toVar();
        const slots = smoothstep(0.3, 0.7, abs(fract(coverAt.x.div(drain.bar)).sub(0.5)).mul(2.0)).toVar();
        road.assign(mix(road, linear(drain.color).mul(mix(0.45, mix(0.16, 1.1, slots), gyeFine(float(drain.bar), aa))), grate));

        // Humedad que no termina de secarse: junto al bordillo y en lo hundido de las calles gastadas.
        const low = gyeRoadNoise(local.div(W.damp.scale).add(3.7)).add(gutter.mul(0.16)).add(small.sub(0.5).mul(0.07)).add(wear.sub(1.0).mul(0.1)).toVar();
        const moist = smoothstep(float(W.damp.from - 0.07), float(W.damp.from + 0.01), low).mul(hard).mul(smoothstep(0.35, 0.8, gutter)).toVar();
        // Si llovió (`wetSkin`), charcos: en lo hundido, en las huellas de las llantas y contra el bordillo.
        const { film, puddle } = config.rain;
        const sunk = low.add(mid.sub(0.5).mul(puddle.ragged)).add(tyre.mul(steady).mul(puddle.ruts)).toVar();
        const holds = pick(channel, drawOrder.map((name) => float((puddle.on as Record<string, number>)[name])));
        const pool = smoothstep(puddle.from, float(puddle.from + puddle.edge), sunk).mul(holds).mul(sub(1.0, inPatch)).toVar();
        // Alrededor, el suelo empapado: más oscuro y más liso que el resto.
        const shore = smoothstep(float(puddle.from - puddle.shore), puddle.from, sunk).mul(holds).mul(sub(1.0, inPatch)).mul(puddle.soaked).toVar();
        road.mulAssign(mix(1.0, W.damp.shade, moist));

        // Vereda: paños de cemento o baldosa según el lote, y el bordillo.
        const inWalk = hasWalk.mul(smoothstep(aa.negate(), aa, sdMin)).mul(sub(1.0, smoothstep(walkW.sub(float(0.05)), walkW.add(aa), sdMin.add(small.sub(0.5).mul(0.1))).mul(sub(1.0, paved)))).toVar();
        const curbW = float(sidewalk.curb.width);
        // En la punta de la manzana se mezclan las medidas de dos calles: ahí las losas no siguen a ninguna, o saldrían torcidas.
        const laid = frame.mul(step(abs(gradAcross.sub(1.0)), float(sidewalk.laid.across))).mul(step(abs(gradAlong.sub(1.0)), float(sidewalk.laid.along))).toVar();
        // Paños arreglados: cortes rectos por las juntas, con cemento de otro día.
        const cellId = vec2(floor(along.div(sidewalk.slab)).add(floor(sdMin.sub(curbW).div(sidewalk.slab)).mul(17.0)), floor(local.x.add(local.y).div(period.mul(2.0))));
        const fixed = step(float(1 - sidewalk.repairs), gyeRoadHash(cellId.add(vec2(5.3, 9.1)))).mul(laid).mul(step(1.5, t2.y)).toVar();
        const tiled = smoothstep(aa.negate(), aa, mix(-3.0, t4.x, known)).toVar();
        const slab = max(gyeJoint(along, float(sidewalk.slab), float(sidewalk.joint), aa).mul(laid), gyeJoint(sdMin.sub(curbW), float(sidewalk.slab), float(sidewalk.joint), aa)).mul(gyeFine(float(sidewalk.slab), aa)).toVar();
        const slabTone = gyeRoadHash(cellId).sub(0.5).mul(sidewalk.tone).mul(laid).add(fixed.mul(0.12).mul(sub(1.0, tiled))).toVar();
        const stain = smoothstep(0.5, 0.95, mid.mul(0.6).add(small.mul(0.25)).add(big.mul(0.3))).toVar();
        const cement = linear(sidewalk.cement.color).mul(sub(1.0, slab.mul(sidewalk.jointShade))).mul(add(1.0, slabTone)).toVar();
        const walk = mix(cement, linear(sidewalk.tiles.color), tiled).toVar();
        walk.mulAssign(add(1.0, big.sub(0.5).mul(sidewalk.mottle)).mul(sub(1.0, stain.mul(0.22).mul(add(0.4, wear.mul(0.7))))));
        // Al pie de las casas y en las juntas se junta tierra.
        const foot = smoothstep(0.7, 0.0, walkW.sub(sdMin)).mul(smoothstep(0.3, 0.75, mid.add(small.sub(0.5).mul(0.4)))).mul(add(0.3, wear.mul(0.6))).mul(sub(1.0, paved)).mul(select(abs(abs(t4.x).sub(2.0)).lessThan(0.5), 0.2, 1.0)).toVar();
        walk.assign(mix(walk, dirtColor, foot.mul(0.6)));
        const sprout = slab.mul(sub(1.0, tiled)).mul(smoothstep(0.66, 0.74, small.mul(0.5).add(mid.mul(0.5)).add(wear.mul(0.08))));
        walk.assign(mix(walk, linear(W.weeds.color).mul(add(0.5, speck)), max(sprout, foot.mul(smoothstep(0.6, 0.75, small))).mul(W.weeds.amount)));
        // Vereda sin cemento: tierra pisada con manchones de hierba seca, y algún paño que alguien sí vació.
        const soil = earthen.mul(sub(1.0, step(float(1 - sidewalk.earth.slabs), gyeRoadHash(cellId.add(vec2(2.7, 4.1)))).mul(laid))).toVar();
        If(soil.greaterThan(0.0).and(hasWalk.greaterThan(0.5)), () => {
          const { color, dry, dryShare, greenShare } = sidewalk.earth;
          const tuft = gyeRoadNoise(local.div(0.9).add(53.0)).toVar();
          const growth = mid.mul(0.4).add(tuft.mul(0.42)).add(small.mul(0.18)).toVar();
          const bed = linear(color).mul(add(0.7, small.mul(0.3).add(big.mul(0.3)))).toVar();
          bed.assign(mix(bed, linear(dry).mul(add(0.5, speck.mul(0.95))), smoothstep(dryShare[0], dryShare[1], growth).mul(0.85)));
          bed.assign(mix(bed, linear(W.weeds.color).mul(add(0.45, speck)), smoothstep(greenShare[0], greenShare[1], growth).mul(0.8)));
          walk.assign(mix(walk, bed, soil));
        });
        const edge = sub(1.0, smoothstep(curbW.sub(aa), curbW.add(aa), sdMin)).toVar();
        const chip = smoothstep(0.55, 0.8, small.mul(0.7).add(speck.mul(0.3))).mul(sidewalk.curb.chips).toVar();
        const curb = linear(sidewalk.curb.color).mul(add(0.92, mid.sub(0.5).mul(0.3))).mul(sub(1.0, chip)).mul(sub(1.0, gyeJoint(along, float(1.0), float(0.015), aa).mul(frame).mul(gyeFine(float(1.0), aa)).mul(0.4))).toVar();
        curb.assign(mix(curb, linear(vergeLook.paint.color).mul(add(0.85, mid.mul(0.3))), painted.mul(sub(1.0, chip.mul(vergeLook.paint.chips)))));
        walk.assign(mix(walk, curb, edge));

        // Grava del parterre: roja, con medias lunas blancas contra el bordillo.
        const rough = small.sub(0.5).mul(0.3).toVar();
        const bedA = bedded.mul(smoothstep(curbW.sub(aa), curbW.add(aa), sdMin)).mul(sub(1.0, smoothstep(bedW.sub(0.12).sub(aa), bedW.add(0.12).add(aa), sdMin.add(rough)))).toVar();
        If(bedA.greaterThan(0.0), () => {
          const moon = verge.sub(select(painted.greaterThan(0.5), float(VERGE.both), float(VERGE.bed))).toVar();
          // Entre dos tramos el código se mezcla y da medias lunas imposibles: ahí, roja.
          const pale = step(0.05, moon).mul(step(moon, float(vergeLook.depth))).mul(sub(1.0, smoothstep(aa.negate().sub(0.06), aa.add(0.06), sdMin.sub(moon).add(rough)))).toVar();
          const { grain } = vergeLook;
          const stones = mix(0.5, gyeRoadNoise(local.div(grain.size)), gyeFine(float(grain.size), aa)).toVar();
          const chunk = mix(0.5, gyeRoadNoise(local.div(grain.size * 2.7).add(17.0)), gyeFine(float(grain.size * 2.7), aa)).toVar();
          const gravel = mix(linear(vergeLook.red), linear(vergeLook.white), pale).mul(add(1 - grain.contrast, stones.mul(0.65).add(chunk.mul(0.35)).mul(2 * grain.contrast))).mul(add(0.88, big.mul(0.24)));
          walk.assign(mix(walk, gravel, bedA));
        });

        // La baldosa sigue a la calle en la franja junto al bordillo. Más adentro, y en la punta de la manzana (hasta `corner`
        // metros de la otra calle), sigue la cuadrícula del centro. Entre las dos, una hilera de cemento.
        const beyond = max(sdMin.sub(plaza.from), sub(plaza.corner, t2.y)).toVar();
        const row = gyeBand(beyond, float(plaza.border / 2), aa).toVar();
        walk.assign(mix(walk, cement, tiled.mul(row)));

        const walkA = select(face, float(1.0), max(inWalk, bedA).mul(sub(1.0, covered))).toVar();
        // Abajo la cara está más sucia.
        walk.mulAssign(select(face, add(0.72, small.mul(0.35)).mul(sub(1.0, grateAt.mul(0.85))), float(1.0)));
        const alpha = covered.add(walkA).toVar();
        gyeRoadRGB.assign(road.mul(covered).add(walk.mul(walkA)).div(max(alpha, GYE_ROAD_EPS)));
        gyeRoadA.assign(alpha.mul(fade));

        // El material que se lee: el de lo que más cubre el punto, alineado a la calle si tiene dibujo.
        If(alpha.greaterThan(0.5), () => {
          const onWalk = walkA.greaterThan(covered).toVar();
          const tile = onWalk.and(tiled.greaterThan(0.5)).and(edge.lessThan(0.5)).and(row.lessThan(0.5)).toVar();
          const loose = soil.greaterThan(0.5).and(edge.lessThan(0.5)).toVar();
          skin.layer.assign(select(onWalk, select(loose, int(finishLayer(surfaces.unpaved)), select(tile, int(finishLayer(sidewalk.tiles)), int(finishLayer(sidewalk.cement)))), select(hexed, int(finishLayer(surfaces.concrete)), channelLayer(channel))));
          skin.look.assign(select(onWalk, select(loose, finishLook(surfaces.unpaved), select(tile, finishLook(sidewalk.tiles), finishLook(sidewalk.cement))), select(hexed, finishLook(surfaces.concrete), channelLook(channel))));
          skin.at.assign(local);
          If(framed.and(face.not()).and(tile.or(onWalk.not().and(channel.greaterThan(1.5)).and(channel.lessThan(2.5)))), () => {
            skin.at.assign(vec2(along, select(tile, sdMin.sub(curbW).mul(select(across.lessThan(0.0), -1.0, 1.0)), across)));
            skin.axis.assign(vec2(normal.y, normal.x.negate()));
          });
          // Un sendero o una explanada, sin carriles ni bordillo: el adoquín va derecho aunque se crucen dos.
          If(onWalk.not().and(channel.equal(paving)).and(abs(code).lessThan(0.5)).and(hasWalk.lessThan(0.5)), () => {
            skin.at.assign(vec2(dot(local, vec2(...plazaAxis)), dot(local, vec2(-plazaAxis[1], plazaAxis[0]))));
            skin.axis.assign(vec2(...plazaAxis));
          });
          // Plazas y esquinas: ahí la baldosa no cambia de ángulo con la calle más cercana.
          If(tile.and(face.not()).and(beyond.greaterThan(0.0).or(laid.lessThan(0.5))), () => {
            skin.at.assign(vec2(dot(local, vec2(...plazaAxis)), dot(local, vec2(-plazaAxis[1], plazaAxis[0]))));
            skin.axis.assign(vec2(...plazaAxis));
          });
          skin.film.assign(select(onWalk, float(film.sidewalk), pick(channel, drawOrder.map((name) => float((film.on as Record<string, number>)[name]))).add(shore)));
          skin.damp.assign(pool.mul(covered).mul(select(onWalk, 0.0, 1.0)));
          const iron = lid.mul(covered).toVar();
          skin.look.assign(mix(skin.look, vec4(0.3, 0.2, W.cover.roughness, 1.0), iron));
          // La pintura tapa el grano.
          skin.look.y.mulAssign(sub(1.0, clamp(white.add(yellow), 0.0, 1.0).mul(paint).mul(0.5)));
        });
      });
    });
  };

  return { groundRead, groundAreas, roadMain };
});
