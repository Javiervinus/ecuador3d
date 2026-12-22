import { bake, type Node, tsl } from '../tsl';
import type { PatternValues } from '../surfacePatterns';

const { Fn, If, Loop, abs, add, clamp, cross, dFdx, dFdy, dot, float, floor, fract, fwidth, int, length, max, min, mix, mod, mul, normalize, select, sign, sin, smoothstep, sqrt, step, sub, vec2, vec3, vec4 } = tsl;

/**
 * Cuánto llenan de un píxel de lado `aa` (m) unos hilos de ancho `width` cada `period`, a `g` del más
 * cercano: nítidos de cerca y, cuando ya no se separan, su parte llena.
 */
const thread = (g: Node, width: Node, period: Node, aa: Node): Node => {
  const size = max(aa, 1e-5).toVar();
  const one = clamp(width.mul(0.5).sub(g).div(size).add(0.5), 0, 1).mul(min(1, width.div(size)));
  return mix(one, width.div(period), smoothstep(0.4, 1, size.div(period)));
};

/**
 * Dibujos de los monumentos (ver world/monumentParts.ts → PATTERN): cada uno devuelve cuánto tiñe
 * el color y un relieve (m) del que sale la normal (bump mapping de Mikkelsen, igual que el de
 * three.js). `gyeMask` es cuánto de la luz propia deja pasar (la carpintería de una ventana
 * encendida no brilla) y `gyeGlowTint`, el color de esa luz además del de la pieza (un letrero se
 * enciende del color de sus letras).
 */
export function patternShading(values: PatternValues, uSigns: Node, vGyeFoot: Node, vGyeTone: Node) {
  const { uBalusters, uBars, uBlocks, uBlocks2, uBlocksWarm, uChainLink, uCorrugated, uCorrugated2, uDiamonds, uDiamondsBump, uFoot, uGlazing, uHoops, uMarble, uMarbleCloud, uMarbleTint, uMosaic, uMosaic2, uMosaicA, uMosaicB, uMosaicC, uPavers, uPaversTone, uRoofTiles, uRoofTiles2, uRubble, uRubble2, uRubbleTint, uScales, uShutter, uSlabs, uSlabsTone, uSoil, uSoil2, uSoilGrass, uStreaks, uStripes, uStucco, uTerrazzo, uTerrazzoA, uTerrazzoB, uTiles, uWires, uPatternBump, uAoSpecular } = bake(values);

  // Color de la luz propia además del de la pieza (un letrero se enciende del color de sus letras).
  const gyeHash3 = Fn(([p_immutable]: Node[]) => {
    const p = p_immutable.toVar();
    p.assign(fract(p.mul(0.3183099).add(0.1)));
    p.mulAssign(17.0);
    return fract(p.x.mul(p.y).mul(p.z).mul(p.x.add(p.y).add(p.z)));
  }, { p: 'vec3', return: 'float' });

  const gyeNoise3 = Fn(([x]: Node[]) => {
    const i = floor(x).toVar();
    const f = fract(x).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(mix(gyeHash3(i), gyeHash3(i.add(vec3(1.0, 0.0, 0.0))), f.x), mix(gyeHash3(i.add(vec3(0.0, 1.0, 0.0))), gyeHash3(i.add(vec3(1.0, 1.0, 0.0))), f.x), f.y), mix(mix(gyeHash3(i.add(vec3(0.0, 0.0, 1.0))), gyeHash3(i.add(vec3(1.0, 0.0, 1.0))), f.x), mix(gyeHash3(i.add(vec3(0.0, 1.0, 1.0))), gyeHash3(i.add(vec3(1.0, 1.0, 1.0))), f.x), f.y), f.z);
  }, { x: 'vec3', return: 'float' });

  // Tinte (rgb) y relieve (a, en m) del dibujo de la pieza: d = (uv del dibujo, tipo), w = posición
  // en el mundo, l = posición desde el origen de la malla orientada como el mundo (vGyeLocal) y n =
  // la normal de la cara en la vista (vNormal: three la declara después de este código, así que
  // entra como argumento).
  const gyePattern = Fn(([d, w, l, fnW, gyeMask, gyeGlowTint]: Node[]) => {
    const res = vec4(1.0, 1.0, 1.0, 0.0).toVar();
    const kind = int(d.z.add(0.5)).toVar();
    If(kind.equal(1), () => {
      // Revoque: manchas grandes de la pintura gastada, chorreado vertical de la humedad (más
      // fuerte al pie) y grano fino.
      const blot = gyeNoise3(w.div(uStucco.x)).mul(0.65).add(gyeNoise3(w.div(uStucco.x.mul(0.37))).mul(0.35)).toVar();
      const streak = gyeNoise3(vec3(w.x.add(w.z).div(uStreaks.x), w.y.div(uStreaks.y), w.x.sub(w.z).div(uStreaks.x))).toVar();
      const foot = sub(1.0, smoothstep(0.0, uFoot.x, vGyeFoot)).toVar();
      const tint = add(1.0, blot.sub(0.5).mul(uStucco.y)).sub(max(streak.sub(uStreaks.w), 0.0).mul(uStreaks.z)).sub(foot.mul(uFoot.y)).toVar();
      res.assign(vec4(vec3(tint), gyeNoise3(w.div(uStucco.z)).mul(uStucco.w)));
    }).ElseIf(kind.equal(2), () => {
      // Escamas: filas desfasadas de medio ancho; cada escama es la mitad de abajo de un disco
      // colgado del borde de arriba de su celda y tapa a las de la fila de abajo.
      const cell = d.xy.div(uScales.xy).toVar();
      const row = floor(cell.y).toVar();
      cell.x.addAssign(mul(0.5, mod(row, 2.0)));
      const f = fract(cell).sub(vec2(0.5, 1.0)).mul(uScales.xy).toVar();
      const R = uScales.x.mul(0.5).toVar();
      const r = length(f).toVar();
      const id = vec2(floor(cell.x), row).toVar();
      If(r.greaterThan(R), () => {
        const fl = fract(cell).sub(vec2(0.0, 0.0)).mul(uScales.xy).toVar();
        const fr = fract(cell).sub(vec2(1.0, 0.0)).mul(uScales.xy).toVar();
        r.assign(min(length(fl), length(fr)));
        id.addAssign(vec2(select(length(fl).lessThan(length(fr)), 0.0, 1.0), -1.0));
      });
      const t = clamp(r.div(R), 0.0, 1.0).toVar();
      const shade = sub(1.0, smoothstep(0.78, 1.0, t).mul(uScales.z)).add(gyeHash3(vec3(id, 3.0)).sub(0.5).mul(0.08)).toVar();
      res.assign(vec4(vec3(shade), t.mul(uScales.w)));
    }).ElseIf(kind.equal(3), () => {
      // Cortina metálica enrollable: lamas horizontales y mugre abajo.
      const s = sin(d.y.div(uShutter.x).mul(6.2831853)).toVar();
      const grime = sub(1.0, sub(1.0, smoothstep(0.0, 1.2, d.y)).mul(uShutter.w)).toVar();
      res.assign(vec4(vec3(add(1.0, s.mul(uShutter.y)).mul(grime)), s.mul(uShutter.z)));
    }).ElseIf(kind.equal(4), () => {
      // Terrazo: franjas de dos colores en rombos sobre el fondo, con su grano de piedritas.
      const q = vec2(d.x.add(d.y), d.x.sub(d.y)).mul(0.70710678).div(uTerrazzo.x).toVar();
      const g = abs(fract(q).sub(0.5)).toVar();
      const line = min(g.x, g.y).mul(uTerrazzo.x).toVar();
      const band = sub(1.0, smoothstep(uTerrazzo.y.mul(0.5).sub(0.01), uTerrazzo.y.mul(0.5), line)).toVar();
      const which = mod(floor(q.x).add(floor(q.y)), 2.0).toVar();
      const chip = step(sub(1.0, uTerrazzo.z), gyeHash3(floor(vec3(d.xy.div(0.012), 1.0)))).toVar();
      const base = mix(vec3(1.0), select(which.greaterThan(0.5), uTerrazzoA, uTerrazzoB), band).toVar();
      res.assign(vec4(base.mul(sub(1.0, chip.mul(uTerrazzo.w))), 0.0));
    }).ElseIf(kind.equal(5), () => {
      // Baldosas: juntas oscuras y hundidas, y cada baldosa con su tono.
      const cell = d.xy.div(uTiles.x).toVar();
      const g = abs(fract(cell).sub(0.5)).mul(uTiles.x).toVar();
      const joint = smoothstep(uTiles.x.mul(0.5).sub(uTiles.y), uTiles.x.mul(0.5).sub(uTiles.y.mul(0.5)), max(g.x, g.y)).toVar();
      const tone = add(1.0, gyeHash3(vec3(floor(cell), 5.0)).sub(0.5).mul(uTiles.w)).toVar();
      res.assign(vec4(vec3(tone.mul(sub(1.0, joint.mul(uTiles.z)))), joint.negate().mul(0.002)));
    }).ElseIf(kind.equal(6), () => {
      // Carpintería: una junta (marco, parteluz, travesaño) en cada entero de las uv, que van en
      // hojas; el marco es más claro u oscuro que el vidrio según el tono, y cada hoja refleja un
      // poco distinto. Las juntas no brillan de noche.
      const g = abs(fract(d.xy.add(0.5)).sub(0.5)).toVar();
      const aa = fwidth(d.xy).toVar();
      const frame = max(sub(1.0, smoothstep(uGlazing.x.sub(aa.x), uGlazing.x.add(aa.x), g.x)), sub(1.0, smoothstep(uGlazing.x.sub(aa.y), uGlazing.x.add(aa.y), g.y))).toVar();
      const pane = add(1.0, gyeHash3(vec3(floor(d.xy), 11.0).add(floor(w.mul(0.37)))).sub(0.5).mul(uGlazing.z)).toVar();
      gyeMask.assign(sub(1.0, frame));
      res.assign(vec4(vec3(mix(pane, vGyeTone.mul(uGlazing.w), frame)), frame.mul(uGlazing.y)));
    }).ElseIf(kind.equal(7), () => {
      // Adoquines de vereda en hileras trabadas (medio adoquín de corrimiento por hilera), con su
      // junta hundida y el tono de cada pieza.
      const cell = d.xy.div(uPavers.xy).toVar();
      const row = floor(cell.y).toVar();
      cell.x.addAssign(mul(0.5, mod(row, 2.0)));
      const g = abs(fract(cell).sub(0.5)).mul(uPavers.xy).toVar();
      const edge = uPavers.xy.mul(0.5).sub(g).toVar();
      const joint = sub(1.0, smoothstep(uPavers.z.mul(0.5), uPavers.z, min(edge.x, edge.y))).toVar();
      const tone = add(1.0, gyeHash3(vec3(floor(cell.x), row, 7.0)).sub(0.5).mul(uPaversTone.x)).toVar();
      res.assign(vec4(vec3(tone.mul(sub(1.0, joint.mul(uPavers.w)))), joint.negate().mul(uPaversTone.y)));
    }).ElseIf(kind.equal(8), () => {
      // Baranda de barrotes (uv en m): un barrote cada tanto y la pletina de abajo; lo demás es
      // hueco (el material con recorte lo descarta, ver GYE_CUTOUT).
      const g = abs(fract(d.x.div(uBars.x).add(0.5)).sub(0.5)).mul(uBars.x).toVar();
      gyeMask.assign(max(thread(g, uBars.y, uBars.x, fwidth(d.x)), thread(d.y.sub(uBars.y.mul(0.5)).abs(), uBars.y, 1, fwidth(d.y))));
      res.assign(vec4(vec3(1.0), 0.0));
    }).ElseIf(kind.equal(9), () => {
      // Balaustrada (uv en m, v desde el pie): zócalo lleno abajo, pasamanos lleno arriba y entre
      // ellos un balaustre por celda con silueta de jarrón (panza abajo, cuello y collar arriba; el
      // mismo perfil que world/classical.ts → baluster), sombreado como si fuera torneado.
      const x = abs(fract(d.x.div(uBalusters.x)).sub(0.5)).mul(uBalusters.x).toVar();
      const t = clamp(d.y.sub(uBalusters.z).div(uBalusters.w), 0.0, 1.0).toVar();
      const belly = sin(mul(3.14159, clamp(t.div(0.55), 0.0, 1.0))).toVar();
      const collar = smoothstep(0.72, 0.8, t).mul(sub(1.0, smoothstep(0.88, 0.96, t))).toVar();
      const r = uBalusters.y.mul(add(0.2, mul(0.26, belly)).add(mul(0.1, collar))).toVar();
      const solid = step(d.y, uBalusters.z).add(step(uBalusters.z.add(uBalusters.w), d.y)).toVar();
      gyeMask.assign(max(min(solid, 1.0), step(x, r)));
      const turned = sqrt(max(sub(1.0, x.mul(x).div(max(r.mul(r), 1e-6))), 0.0)).toVar();
      res.assign(vec4(vec3(mix(add(0.7, mul(0.3, turned)), 1.0, min(solid, 1.0))), 0.0));
    }).ElseIf(kind.equal(10), () => {
      // Letrero: su pedazo del atlas de letreros (las uv van en el atlas). El alfa es cuánto se
      // enciende de noche (las letras más que el fondo), y se enciende de su color.
      const t = uSigns.sample(d.xy).toVar();
      gyeMask.assign(t.a);
      gyeGlowTint.assign(t.rgb);
      res.assign(vec4(t.rgb, 0.0));
    }).ElseIf(kind.equal(11), () => {
      // Cerca de arquitos (uv en m, v desde el pie): un arco de media vuelta cada tanto, montados
      // unos sobre otros; lo demás es hueco (con GYE_CUTOUT).
      const k0 = floor(d.x.div(uHoops.y)).toVar();
      const hit = float(0.0).toVar();
      Loop({ start: int(-1), end: 2, condition: '<=' }, ({ i }: Node) => {
        const r = length(vec2(d.x.sub(k0.add(float(i)).mul(uHoops.y)), d.y)).toVar();
        hit.assign(max(hit, sub(1.0, step(uHoops.z.mul(0.5), abs(r.sub(uHoops.x))))));
      });
      gyeMask.assign(hit.mul(step(0.0, d.y)));
      res.assign(vec4(vec3(1.0), 0.0));
    }).ElseIf(kind.equal(12), () => {
      // Losas de hormigón (calzadas, parqueaderos): juntas rectas y hundidas, cada losa con su tono
      // y un grano fino.
      const cell = d.xy.div(uSlabs.xy).toVar();
      const g = abs(fract(cell).sub(0.5)).mul(uSlabs.xy).toVar();
      const edge = uSlabs.xy.mul(0.5).sub(g).toVar();
      const joint = sub(1.0, smoothstep(uSlabs.z.mul(0.5), uSlabs.z, min(edge.x, edge.y))).toVar();
      const tone = add(1.0, gyeHash3(vec3(floor(cell), 12.0)).sub(0.5).mul(uSlabsTone.x)).toVar();
      const grain = add(1.0, gyeNoise3(w.div(uSlabsTone.y)).sub(0.5).mul(uSlabsTone.z)).toVar();
      res.assign(vec4(vec3(tone.mul(grain).mul(sub(1.0, joint.mul(uSlabs.w)))), joint.negate().mul(uSlabsTone.w)));
    }).ElseIf(kind.equal(13), () => {
      // Tierra con hierba (parterres, jardineras): manchas de pasto (el color de la pieza por el
      // tinte del pasto) sobre la tierra, con su grano.
      const n = gyeNoise3(w.div(uSoil.x)).mul(0.6).add(gyeNoise3(w.div(uSoil.x.mul(0.31))).mul(0.4)).toVar();
      const grass = smoothstep(sub(1.0, uSoil.y).sub(uSoil2.x), sub(1.0, uSoil.y).add(uSoil2.x), n).toVar();
      const grain = gyeNoise3(w.div(uSoil.z)).toVar();
      res.assign(vec4(mix(vec3(1.0), uSoilGrass, grass).mul(add(1.0, grain.sub(0.5).mul(uSoil.w))), grain.mul(uSoil2.y)));
    }).ElseIf(kind.equal(14), () => {
      // Teja criolla (uv en m: u a lo ancho del faldón, v bajando por la pendiente): canales de
      // media caña, más claros en la cresta; cada hilera monta sobre la de abajo con su sombra, y
      // cada teja con su tono.
      const cell = d.xy.div(uRoofTiles.xy).toVar();
      const crest = sin(fract(cell.x).mul(3.14159)).toVar();
      const lap = smoothstep(0.0, uRoofTiles.z, fract(cell.y)).toVar();
      const tone = add(1.0, gyeHash3(vec3(floor(cell), 14.0)).sub(0.5).mul(uRoofTiles.w)).toVar();
      const shade = sub(1.0, uRoofTiles2.y).add(uRoofTiles2.y.mul(crest)).mul(mix(sub(1.0, uRoofTiles2.x), 1.0, lap)).toVar();
      res.assign(vec4(vec3(tone.mul(shade)), crest.mul(uRoofTiles2.z)));
    }).ElseIf(kind.equal(15), () => {
      // Piedra rústica (mampostería de piedra irregular, uv en m): cada celda de un Voronoi es una
      // piedra con su tono, su tinte y su abombado; entre ellas, la junta de mortero hundida.
      const p = d.xy.div(uRubble.x).toVar();
      const ip = floor(p).toVar();
      const fp = fract(p).toVar();
      const f1 = float(8.0).toVar();
      const f2 = float(8.0).toVar();
      const id = ip.toVar();
      Loop({ start: int(-1), end: 1, name: 'j', condition: '<=' }, ({ j }: Node) => {
        Loop({ start: int(-1), end: 1, condition: '<=' }, ({ i }: Node) => {
          const g = vec2(float(i), float(j)).toVar();
          const o = vec2(gyeHash3(vec3(ip.add(g), 15.0)), gyeHash3(vec3(ip.add(g), 16.0))).mul(0.8).add(0.1).toVar();
          const dd = length(g.add(o).sub(fp)).toVar();
          If(dd.lessThan(f1), () => {
            f2.assign(f1);
            f1.assign(dd);
            id.assign(ip.add(g));
          }).ElseIf(dd.lessThan(f2), () => {
            f2.assign(dd);
          });
        });
      });
      // Distancia (m, aproximada) al borde de la piedra.
      const edge = f2.sub(f1).mul(0.5).mul(uRubble.x).toVar();
      const joint = sub(1.0, smoothstep(uRubble.y.mul(0.5), uRubble.y, edge)).toVar();
      const tone = add(1.0, gyeHash3(vec3(id, 17.0)).sub(0.5).mul(uRubble.w)).toVar();
      const tint = mix(vec3(1.0), uRubbleTint, gyeHash3(vec3(id, 18.0)).mul(uRubble2.x)).toVar();
      const dome = min(edge, uRubble.x.mul(0.25)).toVar();
      res.assign(vec4(tint.mul(tone).mul(sub(1.0, joint.mul(uRubble.z))), dome.sub(joint.mul(uRubble.y)).mul(uRubble2.y).div(uRubble.x)));
    }).ElseIf(kind.equal(16), () => {
      // Relieve de rombos (uv en m): una retícula de ranuras en diagonal, cada rombo de
      // uDiamonds.xy de ancho y alto, con su ranura hundida y en sombra.
      const q = vec2(d.x.div(uDiamonds.x).add(d.y.div(uDiamonds.y)), d.x.div(uDiamonds.x).sub(d.y.div(uDiamonds.y))).toVar();
      const g = abs(fract(q).sub(0.5)).toVar();
      const line = sub(0.5, max(g.x, g.y)).toVar();
      const groove = sub(1.0, smoothstep(uDiamonds.z.mul(0.5), uDiamonds.z, line)).toVar();
      res.assign(vec4(vec3(sub(1.0, groove.mul(uDiamonds.w))), groove.negate().mul(uDiamondsBump)));
    }).ElseIf(kind.equal(17), () => {
      // Mosaico de placas (uv en m): cada placa de uMosaic.xy toma uno de los tres colores de la
      // config según sus pesos acumulados (uMosaic2.zw; el color de la pieza los tiñe: blanco = tal
      // cual), con su tono y su junta hundida.
      const cell = d.xy.div(uMosaic.xy).toVar();
      const g = abs(fract(cell).sub(0.5)).mul(uMosaic.xy).toVar();
      const edge = uMosaic.xy.mul(0.5).sub(g).toVar();
      const joint = sub(1.0, smoothstep(uMosaic.z.mul(0.5), uMosaic.z, min(edge.x, edge.y))).toVar();
      const pick = gyeHash3(vec3(floor(cell), 17.0)).toVar();
      const plate = select(pick.lessThan(uMosaic2.z), uMosaicA, select(pick.lessThan(uMosaic2.w), uMosaicB, uMosaicC)).toVar();
      const tone = add(1.0, gyeHash3(vec3(floor(cell), 19.0)).sub(0.5).mul(uMosaic2.x)).toVar();
      res.assign(vec4(plate.mul(tone).mul(sub(1.0, joint.mul(uMosaic.w))), joint.negate().mul(uMosaic2.y)));
    }).ElseIf(kind.equal(18), () => {
      // Franjas pintadas a lo largo de u (un bordillo amarillo y negro): cada período (x), una
      // franja de la parte y del período teñida por z. De lejos, cuando el período ya cabe en un
      // píxel, el tono promedio (sin muaré).
      const t = fract(d.x.div(uStripes.x)).toVar();
      const aa = fwidth(d.x).div(uStripes.x).toVar();
      // Distancia con signo al borde más cercano de la franja (positiva adentro).
      const edge = select(t.lessThanEqual(uStripes.y), min(t, uStripes.y.sub(t)), min(t.sub(uStripes.y), sub(1.0, t)).negate()).toVar();
      const band = smoothstep(aa.negate(), aa, edge).toVar();
      band.assign(mix(band, uStripes.y, smoothstep(0.25, 0.5, aa)));
      res.assign(vec4(vec3(mix(1.0, uStripes.z, band)), 0.0));
    }).ElseIf(kind.equal(20), () => {
      // Plancha ondulada (fibrocemento, zinc): ondas que bajan por la pendiente, medidas de través
      // (la dirección sale de la normal de la cara: sirve igual en una pieza instanciada y
      // escalada), la cresta más clara que el valle y chorreados de mugre que bajan. De lejos,
      // cuando una onda ya no llega a un par de píxeles, se apaga (sin muaré).
      // Se mide desde el origen de la malla (l) y con la normal de sus vértices, no con la posición
      // del mundo ni sus derivadas: a kilómetros del origen, el float de la GPU redondea la
      // posición al milímetro y la dirección sacada de sus derivadas sale ruido de píxel a píxel.
      // Todas las instancias de una malla miden desde el mismo origen: las ondas siguen de una
      // pieza a la de al lado como en el mundo. La normal viene en 8 bits (monumentParts.ts →
      // compact): exacta en una cara alineada con los ejes de su pieza (las casas, los techos de un
      // mall); en un faldón horneado en diagonal, las ondas pueden torcerse ~1° (a 11° de pendiente).
      const fn = fnW.toVar();
      const hl = length(fn.xz).toVar();
      const down = select(hl.greaterThan(0.02), fn.xz.div(hl), vec2(0.0, 1.0)).toVar();
      const across = dot(l.xz, vec2(down.y.negate(), down.x)).toVar();
      const along = dot(l.xz, down).toVar();
      const ph = across.div(uCorrugated.x).toVar();
      const wave = sin(ph.mul(6.2831853)).toVar();
      const fade = sub(1.0, smoothstep(0.2, 0.5, fwidth(ph))).toVar();
      const streak = gyeNoise3(vec3(across.div(uCorrugated2.x), along.div(uCorrugated2.y), 20.0)).toVar();
      const tint = add(1.0, wave.mul(uCorrugated.y).mul(fade)).sub(max(streak.sub(uCorrugated2.w), 0.0).mul(uCorrugated2.z)).toVar();
      res.assign(vec4(vec3(tint), wave.mul(uCorrugated.z).mul(fade)));
    }).ElseIf(kind.equal(21), () => {
      // Bloque, ladrillo o piedra en hiladas trabadas (medio largo de corrimiento por hilada),
      // medidos como la plancha ondulada (desde el origen de la malla, con la normal de sus
      // vértices): el largo a lo largo del muro (su dirección sale de la normal de la cara) y las
      // hiladas por altura; en una cara horizontal, en planta. La pieza trae sus uv en 1 y su escala
      // en d: cuánto mide cada pieza respecto del bloque de la config. Junta hundida, y cada pieza
      // con su tono y su tinte cálido, tanto más cuanto más tono tenga la pieza (0 = bloque parejo,
      // 1 = piedra).
      const fn = fnW.toVar();
      const hl = length(fn.xz).toVar();
      const p = select(hl.greaterThan(0.5), vec2(dot(l.xz, vec2(fn.z.negate(), fn.x)).div(hl), l.y), l.xz).toVar();
      const size = uBlocks.xy.mul(max(d.xy, vec2(0.05))).toVar();
      const cell = p.div(size).toVar();
      const row = floor(cell.y).toVar();
      cell.x.addAssign(mul(0.5, mod(row, 2.0)));
      const g = abs(fract(cell).sub(0.5)).mul(size).toVar();
      const edge = size.mul(0.5).sub(g).toVar();
      const joint = sub(1.0, smoothstep(uBlocks.z.mul(0.5), uBlocks.z, min(edge.x, edge.y))).toVar();
      const h1 = gyeHash3(vec3(floor(cell.x), row, 21.0)).toVar();
      const h2 = gyeHash3(vec3(floor(cell.x), row, 22.0)).toVar();
      const tint = vec3(add(1.0, h1.sub(0.5).mul(uBlocks2.x).mul(vGyeTone))).mul(mix(vec3(1.0), uBlocksWarm, h2.mul(vGyeTone))).toVar();
      res.assign(vec4(tint.mul(sub(1.0, joint.mul(uBlocks.w))), joint.negate().mul(uBlocks2.y)));
    }).ElseIf(kind.equal(22), () => {
      // Malla de alambre en rombos (uv en m): dos juegos de alambres a 45°, separados spacing; lo
      // demás es hueco (con GYE_CUTOUT).
      const q = vec2(d.x.add(d.y), d.x.sub(d.y)).mul(0.70710678).div(uChainLink.x).toVar();
      const g = abs(fract(q.add(0.5)).sub(0.5)).mul(uChainLink.x).toVar();
      gyeMask.assign(thread(min(g.x, g.y), uChainLink.y, uChainLink.x.mul(0.5), fwidth(d.x)));
      res.assign(vec4(vec3(1.0), 0.0));
    }).ElseIf(kind.equal(23), () => {
      // Hilos horizontales (cerco eléctrico, alambre; uv en m, v desde el pie): uno cada spacing,
      // el primero a spacing del pie; lo demás es hueco (con GYE_CUTOUT).
      const g = abs(fract(d.y.div(uWires.x).add(0.5)).sub(0.5)).mul(uWires.x).toVar();
      gyeMask.assign(thread(g, uWires.y, uWires.x, fwidth(d.y)).mul(step(uWires.x.mul(0.5), d.y)));
      res.assign(vec4(vec3(1.0), 0.0));
    }).ElseIf(kind.equal(19), () => {
      // Mármol: vetas finas donde un ruido estirado en diagonal pasa por su medio, torcidas por otro más
      // grande que además apaga tramos enteros, y nubes suaves. El tono corre el dibujo de cada pieza.
      const q = w.add(vGyeTone.mul(41.0)).mul(uMarble.x).toVar();
      const bend = gyeNoise3(q.mul(0.8)).toVar();
      const fine = gyeNoise3(vec3(q.x.add(q.y.mul(0.6)), q.y.mul(1.3), q.z.sub(q.y.mul(0.5))).mul(2.3).add(bend.mul(uMarble.y).mul(4.0))).toVar();
      const soft = fwidth(fine).mul(0.7).toVar();
      const crack = abs(fine.sub(0.5)).toVar();
      const line = sub(1.0, smoothstep(0.0, uMarble.z.add(soft), crack)).mul(uMarble.z.div(uMarble.z.add(soft))).mul(smoothstep(0.42, 0.68, bend)).toVar();
      const halo = sub(1.0, smoothstep(0.0, uMarble.z.mul(5.0), crack)).mul(0.3).toVar();
      res.assign(vec4(mix(vec3(1.0), uMarbleTint, max(line, halo.mul(bend)).mul(uMarble.w)).mul(sub(1.0, bend.mul(uMarbleCloud))), 0.0));
      gyeGlowTint.assign(res.rgb);
    });
    return res;
  });

  // Sin normalizar las derivadas de la posición: la inclinación es la pendiente real del relieve.
  const gyePerturbNormal = Fn(([surfPos, surfNorm, dHdxy, faceDir]: Node[]) => {
    const sigmaX = dFdx(surfPos).toVar();
    const sigmaY = dFdy(surfPos).toVar();
    const r1 = cross(sigmaY, surfNorm).toVar();
    const r2 = cross(surfNorm, sigmaX).toVar();
    const det = dot(sigmaX, r1).mul(faceDir).toVar();
    const grad = sign(det).mul(dHdxy.x.mul(r1).add(dHdxy.y.mul(r2))).toVar();
    return normalize(abs(det).mul(surfNorm).sub(grad));
  }, { surfPos: 'vec3', surfNorm: 'vec3', dHdxy: 'vec2', faceDir: 'float', return: 'vec3' });

  return { gyePattern, gyePerturbNormal, uPatternBump, uAoSpecular };
}
