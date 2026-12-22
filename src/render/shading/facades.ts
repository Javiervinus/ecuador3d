import { SEED_SPAN, SHOP_RECORDS, SHOP_TABLE, BUILDING_STYLE, PORTAL_FLAG, SURFACE } from '../../world/buildingFormat';
import { shopTableTexture } from '../facade';
import type { BuildingValues } from '../materials';
import { lighting } from '../lightingUniforms';
import { gyeSkyAt } from './skyMap';
import { bake, type Node, once, own, ownTexture, tsl } from '../tsl';

const { Fn, If, Loop, abs, add, attribute, cameraPosition, cameraViewMatrix, clamp, cos, cross, dFdx, dFdy, div, dot, exp, float, floor, fract, fwidth, int, ivec2, length, max, min, mix, mod, mul, normalize, positionView, positionWorld, property, select, sin, smoothstep, sqrt, step, sub, uint, uvec4, varying, vec2, vec3, vec4 } = tsl;

const GYE_SEED_SPAN = float(SEED_SPAN);
const GYE_SHOP_RECORDS = float(SHOP_RECORDS);
const GYE_SHOP_TABLE_MASK = uint(SHOP_TABLE.width - 1);
const GYE_SHOP_TABLE_SHIFT = uint(Math.log2(SHOP_TABLE.width));
const GYE_SHOP_FULL = uint(SHOP_TABLE.full);
const GYE_SHOP_KIND_BITS = uint(SHOP_TABLE.kindBits);
const GYE_SHOP_KIND_MASK = uint((1 << SHOP_TABLE.kindBits) - 1);
const GYE_SHOP_SHARE_STEPS = float(SHOP_TABLE.shareSteps);
const GYE_SHOP_GLYPHS = int(SHOP_TABLE.glyphs);
const GYE_BAY_NONE = uint(SHOP_TABLE.bay.none);
const GYE_BAY_GENERIC = uint(SHOP_TABLE.bay.generic);
const GYE_BAY_NAMED = uint(SHOP_TABLE.bay.named);
const GYE_STYLE_HIGH = float(BUILDING_STYLE.high);
const GYE_STYLE_INDUSTRIAL = float(BUILDING_STYLE.industrial);
const GYE_STYLE_STAND = float(BUILDING_STYLE.stand);
const GYE_STYLE_GLASS = float(BUILDING_STYLE.glass);
const GYE_STYLE_HOUSE = float(BUILDING_STYLE.house);
const GYE_STYLE_FIXTURE = float(BUILDING_STYLE.fixture);
const GYE_STYLE_PORTAL = float(PORTAL_FLAG);
const GYE_SURFACE_TRIM = float(SURFACE.trim);
/** Cara de un cuarto que ve el rayo. */
const GYE_FACE_BACK = float(0);
const GYE_FACE_SIDE = float(1);
const GYE_FACE_FLOOR = float(2);
const GYE_FACE_CEILING = float(3);

/** (u perímetro, v altura, alto del muro, superficie + registro de locales y azar del edificio). */
const vFacade = attribute('aFacade', 'vec4');
/** `aFacade.w` tal cual (sin interpolar): el registro de locales y el azar del edificio van en sus bits. */
const vFacadeSeed = varying(attribute('aFacade', 'vec4').w).setInterpolation('flat', 'either');
/** (rgb, estilo). */
const vTint = attribute('aTint', 'vec4');

const uRoofMap = ownTexture('roofMap');
const uRoofMatrix = own('roofMatrix', 'mat3');
const uRoofRect = own('roofRect', 'vec4');
/** Tabla de locales del tramo (ver render/facade.ts → shopTableTexture). */
const uShopTable = ownTexture('shopTable', shopTableTexture(null));

/** De la vista al mundo (la rotación de la vista es ortonormal). */
const gyeToWorld = (v: Node): Node => vec4(v, 0).mul(cameraViewMatrix).xyz;

/**
 * Fachada procedural de un muro (edificios bajos, torres, muros cortina y casas): pisos con
 * losa a la vista, ventanas con marco, repisa y parteluz, un cuarto detrás de cada vidrio
 * (interior mapping), cortinas, rejas en los pisos bajos, aires acondicionados, locales en
 * la planta baja (letrero con su nombre, cortina metálica, frente abierto o vitrina iluminada)
 * donde el paso `shops` los puso, o portal (galería con columnas y los locales al fondo,
 * alumbrada de noche por sus lámparas), puerta, pretil y el chorreado de la humedad bajo las
 * repisas y desde el pretil. Todo filtrado por el ancho del píxel (sin centelleo de lejos).
 * `buildingSurface` deja el color, el vidrio, el hueco (sin brillo de fachada), la luz de noche,
 * lo que se ve adentro (con la luz del día) y los locales encendidos.
 */
export const facadeShading = once((building: BuildingValues) => {
  const { counts } = building;
  const GYE_SHOP_KINDS = int(counts.kinds);
  const GYE_INTERIOR_COUNTER = float(counts.interiorCounter);
  const GYE_INTERIOR_DESK = float(counts.interiorDesk);
  const GYE_FAC_FRAMES = int(counts.frames);
  const GYE_FAC_WALLS = int(counts.walls);
  const GYE_FAC_FLOORS = int(counts.floors);
  const GYE_FAC_CURTAINS = int(counts.curtains);
  const GYE_FAC_GLYPH_ROWS = int(counts.glyphRows);
  const GYE_FAC_GLYPH_COLUMNS = int(counts.glyphColumns);
  const GYE_FAC_GLYPH_CELL = int(counts.glyphCell);
  const GYE_FAC_GOODS = int(counts.goods);
  const uShopFallback = uint(building.shopFallback);
  const { uShopHour, uSkyFacade, uWindowCool, uWindowCoolShare, uWindowGlow, uWindowLit, uWindowWarm } = lighting;
  const { uAO, uFacAC, uFacACColor, uFacACFan, uFacBarColor, uFacBars, uFacCounter, uFacCounterColor, uFacCurtain, uFacCurtains, uFacDeskColor, uFacDetail, uFacDoor, uFacFrames, uFacGlass, uFacGlassFrame, uFacGlassRoom, uFacGoods, uFacGoodsMean, uFacGoodsRun, uFacGoodsShape, uFacGrime, uFacGrimeScale, uFacLod, uFacPortal, uFacPortal2, uFacPortal3, uFacPortalCeiling, uFacPortalFloor, uFacPortalLamp, uFacPortalLight, uFacRoom, uGlassRough, uFacRoomCeiling, uFacRoomFloors, uFacRoomWalls, uFacShop, uFacShop2, uFacShop3, uFacShopGoods, uFacShopWidth, uFacShutter, uFacSpandrel, uFacText, uFacTextLook, uFacWin, uFacWin2, uFacWin3, uFloorH, uGlassColor, uRoofShade, uRoofTrim, uShedA, uShedB, uShedC, uShedSlat, uShopHours, uShopKind, uShopLight, uShopLook, uShopSigns, uShopSignsMean, uStand, uStandSeat, uWinW, uWindowColor } = bake(building.values);

  const gyeHash = Fn(([p]: Node[]) => {
    return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
  }, { p: 'vec2', return: 'float' });

  const gyeBox = Fn(([a, lo, hi]: Node[]) => {
    return step(lo, a).mul(step(a, hi));
  }, { a: 'float', lo: 'float', hi: 'float', return: 'float' });

  // Luz de una ventana de noche: encendida o no según su azar y la fracción encendida; tibia o
  // fría, con brillo distinto (cortinas, lámparas) para que la fachada no se vea uniforme.
  const gyeWindowLight = Fn(([id, fraction]: Node[]) => {
    const r = gyeHash(id.add(vec2(17.31, 91.7))).toVar();
    const on = step(r, fraction).toVar();
    const tint = mix(uWindowWarm, uWindowCool, step(sub(1.0, uWindowCoolShare), fract(r.mul(7.13).add(0.37)))).toVar();
    return tint.mul(on).mul(add(0.45, mul(0.55, fract(r.mul(13.7)))));
  });

  // Tres pseudoaleatorios en [0, 1) sin seno (Dave Hoskins): estables con índices grandes.
  const gyeFacHash = Fn(([p]: Node[]) => {
    const p3 = fract(vec3(p.xyx).mul(vec3(0.1031, 0.1030, 0.0973))).toVar();
    p3.addAssign(dot(p3, p3.yxz.add(33.33)));
    return fract(p3.xxy.add(p3.yzz).mul(p3.zyx));
  }, { p: 'vec2', return: 'vec3' });

  const gyeFacNoise = Fn(([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(gyeFacHash(i).x, gyeFacHash(i.add(vec2(1.0, 0.0))).x, f.x), mix(gyeFacHash(i.add(vec2(0.0, 1.0))).x, gyeFacHash(i.add(vec2(1.0, 1.0))).x, f.x), f.y);
  }, { p: 'vec2', return: 'float' });

  // Cuánto del píxel (de ancho aa, centrado en x) cae en [lo, hi]: filtro de caja exacto.
  const gyeSpan = Fn(([x, lo, hi, aa]: Node[]) => {
    return clamp(min(x.add(mul(0.5, aa)), hi).sub(max(x.sub(mul(0.5, aa)), lo)).div(aa), 0.0, 1.0);
  }, { x: 'float', lo: 'float', hi: 'float', aa: 'float', return: 'float' });

  const gyeRect = Fn(([p, r, aa]: Node[]) => {
    return gyeSpan(p.x, r.x, r.z, aa.x).mul(gyeSpan(p.y, r.y, r.w, aa.y));
  }, { p: 'vec2', r: 'vec4', aa: 'vec2', return: 'float' });

  // Franjas de ancho w cada 'period' (barrotes, nervios), filtradas: de lejos, su promedio.
  const gyeFacSum = Fn(([x, period, w]: Node[]) => {
    return floor(x.div(period)).mul(w).add(min(mod(x, period), w));
  }, { x: 'float', period: 'float', w: 'float', return: 'float' });

  const gyeStripes = Fn(([x, period, w, aa]: Node[]) => {
    return clamp(gyeFacSum(x.add(mul(0.5, aa)), period, w).sub(gyeFacSum(x.sub(mul(0.5, aa)), period, w)).div(aa), 0.0, 1.0);
  }, { x: 'float', period: 'float', w: 'float', aa: 'float', return: 'float' });

  const gyeRoom = Fn(([p, d, room, rnd, hit, face]: Node[]) => {
    const inv = div(1.0, max(abs(d), vec3(1e-4))).toVar();
    const tx = select(d.x.greaterThan(0.0), room.x.sub(p.x), p.x).mul(inv.x).toVar();
    const ty = select(d.y.greaterThan(0.0), room.y.sub(p.y), p.y).mul(inv.y).toVar();
    const tz = room.z.mul(inv.z).toVar();
    const walls = uFacRoomWalls.element(int(rnd.x.mul(float(GYE_FAC_WALLS)))).toVar();
    const c = property('vec3');
    const t = property('float');
    If(tz.lessThanEqual(tx).and(tz.lessThanEqual(ty)), () => {
      t.assign(tz);
      c.assign(walls);
      face.assign(GYE_FACE_BACK);
    }).ElseIf(tx.lessThanEqual(ty), () => {
      t.assign(tx);
      c.assign(walls.mul(0.82));
      face.assign(GYE_FACE_SIDE);
    }).ElseIf(d.y.lessThan(0.0), () => {
      t.assign(ty);
      c.assign(uFacRoomFloors.element(int(rnd.y.mul(float(GYE_FAC_FLOORS)))));
      face.assign(GYE_FACE_FLOOR);
    }).Else(() => {
      t.assign(ty);
      c.assign(uFacRoomCeiling);
      face.assign(GYE_FACE_CEILING);
    });
    hit.assign(vec3(p, 0.0).add(d.mul(t)));
    return vec4(c, clamp(hit.z.div(room.z), 0.0, 1.0));
  });

  // Un local por dentro: tubos de luz en el techo y, en las paredes, estantes con mercadería
  // (tiendas), un mostrador (comida, café, bar) o escritorios (bancos, salud, belleza). 'aa' es el
  // ancho del píxel ya estirado a la profundidad del punto visto: lo que no alcanza a verse se
  // promedia (sin centelleo).
  const gyeShopInside = Fn(([c, hit, face, rnd, aa, top, d, interior]: Node[]) => {
    // Vista de refilón: las paredes de los costados se comprimen a lo largo (más por píxel).
    const alongAA = select(face.equal(GYE_FACE_SIDE), aa.mul(abs(d.z)).div(max(abs(d.x), 0.05)), aa).toVar();
    const res = c.toVar();
    If(face.equal(GYE_FACE_CEILING), () => {
      res.assign(mix(c, vec3(1.0), gyeStripes(hit.x.add(rnd.x), uFacShopGoods.w, uFacShopGoods.w.mul(0.08), aa).mul(0.9)));
    }).ElseIf(face.notEqual(GYE_FACE_FLOOR), () => {
      If(interior.greaterThan(GYE_INTERIOR_COUNTER.sub(0.5)), () => {
        // Mostrador o escritorios: franja baja de otro color, con su canto claro.
        const counter = interior.lessThan(GYE_INTERIOR_DESK.sub(0.5)).toVar();
        const h = select(counter, uFacCounter.x, uFacCounter.y).toVar();
        const band = select(counter, uFacCounterColor, uFacDeskColor).toVar();
        const low = gyeSpan(hit.y, 0.0, h, aa).toVar();
        const edge = gyeSpan(hit.y, h.sub(0.05), h, aa).toVar();
        res.assign(mix(mix(c, band.mul(add(0.85, mul(0.3, rnd.z))), low), band.mul(1.25), edge));
      }).Else(() => {
        const along = select(face.equal(GYE_FACE_BACK), hit.x, hit.z).toVar();
        // Con volumen, cada local vende lo suyo: cajas grandes o chicas, repisas más altas y un color que manda.
        const own = fract(rnd.mul(vec3(5.3, 9.1, 13.7)).add(0.19)).toVar();
        const wide = uFacShopGoods.y.mul(mix(1.0, add(1.0, floor(own.x.mul(3.0)).mul(0.5)), uFacGoodsShape)).toVar();
        const tall = uFacShopGoods.x.mul(mix(1.0, add(0.85, own.y.mul(0.9)), uFacGoodsShape)).toVar();
        const upTo = mix(top, min(top, add(1.5, own.z.mul(1.3))), uFacGoodsShape).toVar();
        const shelf = gyeStripes(hit.y, tall, tall.mul(0.1), aa).mul(mix(1.0, step(hit.y, upTo.add(tall.mul(0.1))), uFacGoodsShape)).toVar();
        // El mismo producto en tandas de varios; cada unidad con su brillo.
        const shelfRow = floor(hit.y.div(tall)).add(face.mul(13.0)).toVar();
        const g = gyeFacHash(vec2(floor(along.div(wide)).add(rnd.y.mul(71.0)), shelfRow)).toVar();
        const kind = gyeFacHash(vec2(floor(along.div(wide.mul(uFacGoodsRun))).add(rnd.z.mul(53.0)), shelfRow)).toVar();
        const goods = uFacGoods.element(int(kind.x.mul(float(GYE_FAC_GOODS)))).mul(add(0.8, mul(0.35, g.y))).toVar();
        goods.assign(mix(goods, uFacGoods.element(int(own.z.mul(float(GYE_FAC_GOODS)))).mul(add(0.7, mul(0.5, g.x))), uFacGoodsShape.mul(0.5)));
        const blur = smoothstep(0.35, 0.8, alongAA.div(wide)).toVar();
        goods.assign(mix(goods, uFacGoodsMean, blur));
        const stocked = mix(step(g.z, uFacShopGoods.z), uFacShopGoods.z, blur).mul(step(hit.y, upTo)).toVar();
        // Cada unidad con su alto, un filo entre una y otra y la sombra de la repisa de arriba (fachadas con volumen).
        const cell = fract(vec2(along.div(wide), hit.y.div(tall))).toVar();
        const solid = step(cell.y, add(0.55, mul(0.35, kind.y))).mul(step(0.07, cell.x)).toVar();
        solid.assign(mix(1.0, mix(solid, 0.72, blur), uFacGoodsShape));
        const under = mix(1.0, sub(1.0, mul(0.5, smoothstep(0.35, 1.0, cell.y))), uFacGoodsShape);
        res.assign(mix(mix(c, mix(c.mul(0.3), goods, solid).mul(under), stocked), c.mul(0.55), shelf));
      });
    });
    return res;
  });

  // Texel i de la tabla de locales del chunk.
  const gyeShopTexel = Fn(([i]: Node[]) => {
    return uShopTable.load(ivec2(int(i.bitAnd(GYE_SHOP_TABLE_MASK)), int(i.shiftRight(GYE_SHOP_TABLE_SHIFT))));
  });

  // La crujía sc de un edificio (cabecera hdr): código, primer texel del letrero, letras y variante.
  const gyeShopBay = Fn(([hdr, sc]: Node[]) => {
    const count = hdr.y.bitAnd(GYE_SHOP_FULL.sub(1)).toVar();
    const res = uvec4(GYE_BAY_NONE, 0, 0, 0).toVar();
    If(count.equal(0), () => {
      res.assign(uvec4(GYE_BAY_GENERIC, 0, 0, 0));
    }).ElseIf(sc.greaterThanEqual(0.0).and(sc.lessThan(float(count))), () => {
      res.assign(gyeShopTexel(hdr.x.add(uint(sc))));
    });
    return res;
  });

  // Letra 'li' de un letrero: de un negocio (tabla del chunk, desde el texel 'start') o de una
  // palabra genérica (fila 'row' de uFacText).
  const gyeShopGlyph = Fn(([named, start, row, li]: Node[]) => {
    const res = uint(0).toVar();
    If(named.not(), () => {
      res.assign(uFacText.load(ivec2(add(1, li), row)).r);
    }).Else(() => {
      const t = gyeShopTexel(start.add(uint(li.div(GYE_SHOP_GLYPHS)))).toVar();
      const pair = li.mod(GYE_SHOP_GLYPHS).div(2).toVar();
      const two = select(pair.equal(0), t.x, select(pair.equal(1), t.y, select(pair.equal(2), t.z, t.w))).toVar();
      res.assign(select(li.mod(2).equal(0), two.bitAnd(255), two.shiftRight(8)));
    });
    return res;
  });

  // Un local en (u, v) de un muro con locales de alto shopH y crujías de ancho shopW: pilares,
  // letrero (el nombre del negocio o una palabra de su tipo) y cortina metálica, frente abierto o
  // vitrina con el local adentro, según su tipo y su horario. 'bay' = la crujía (ver gyeShopBay) y
  // 'mixBits' = los tipos de los genéricos. Pinta sobre c (el muro), suma la luz del local (glow) y la
  // del letrero de noche (night) y deja en glassM cuánto es vidrio. camDist: distancia de la cámara
  // al punto visto (lo de adentro se filtra según ella).
  const gyeShop = Fn(([u, v, shopH, shopW, bay, mixBits, fw, bseed, style, dirTS, rooms, farRoom, nightOn, camDist, c, glow, night, glassM]: Node[]) => {
    const sc = floor(u.div(shopW)).toVar();
    const su = u.sub(sc.mul(shopW)).toVar();
    const sr = gyeFacHash(vec2(sc.add(bseed.mul(97.0)), style.add(3.0))).toVar();
    const sq = gyeFacHash(vec2(sc.add(bseed.mul(59.0)), style.add(23.0))).toVar();
    // Si un píxel abarca varios locales (de lejos o de refilón), lo que cada uno elige al azar
    // (color del letrero, cortina o vitrina) se promedia: si no, centellea.
    const many = smoothstep(0.3, 0.8, fw.x.div(shopW)).toVar();
    const pil = uFacShop2.x.mul(0.5).toVar();
    const signTop = shopH.sub(0.15).toVar();
    const signBot = signTop.sub(uFacShop.y).toVar();
    const board = gyeRect(vec2(su, v), vec4(pil, signBot, shopW.sub(pil), signTop), fw).toVar();
    const front = gyeRect(vec2(su, v), vec4(pil.add(0.08), 0.0, shopW.sub(pil).sub(0.08), signBot.sub(0.12)), fw).toVar();
    // Tipo: el del negocio o, en los genéricos, uno de los dos de su cuadra.
    const named = bay.x.greaterThanEqual(GYE_BAY_NAMED).toVar();
    const shareA = float(mixBits.shiftRight(mul(2, GYE_SHOP_KIND_BITS))).div(GYE_SHOP_SHARE_STEPS).toVar();
    const pick = select(sq.x.lessThan(shareA), mixBits, mixBits.shiftRight(GYE_SHOP_KIND_BITS)).toVar();
    const kind = min(int(select(named, bay.x.sub(GYE_BAY_NAMED), pick.bitAnd(GYE_SHOP_KIND_MASK))), GYE_SHOP_KINDS.sub(1)).toVar();
    const look = uShopLook.element(kind).toVar();
    const hours = uShopHours.element(kind).toVar();
    // Abierto entre su hora de abrir y la de cerrar (cada local la suya, dentro de las de su tipo;
    // un cierre después de medianoche pasa de 24); algunos, todo el día. Los genéricos desocupados
    // (y las crujías de un portal sin local) tienen la cortina siempre abajo.
    const openAt = mix(hours.x, hours.y, sq.y).toVar();
    const closeAt = mix(hours.z, hours.w, sq.z).toVar();
    const open = uShopHour.greaterThanEqual(openAt).and(uShopHour.lessThan(closeAt)).or(uShopHour.add(24.0).lessThan(closeAt)).or(fract(sr.x.mul(3.71)).lessThan(look.z)).toVar();
    If(named.not().and(bay.x.equal(GYE_BAY_NONE).or(fract(sr.x.mul(5.37)).lessThan(uFacShop.w))), () => {
      open.assign(false);
    });
    // Letrero: los de un mismo negocio (cadena) comparten color; los genéricos, al azar.
    const kr = uShopKind.element(kind).toVar();
    const variant = select(named, fract(float(bay.w).mul(0.6180339)), sr.y).toVar();
    const signC = mix(uShopSigns.element(int(kr.x).add(min(int(variant.mul(kr.y)), int(kr.y).sub(1)))), uShopSignsMean, many).toVar();
    // Letras: el nombre del negocio o una palabra de su tipo (FARMACIA, CEVICHERIA…) en la fuente de
    // los letreros, centradas; del ancho que quepa y, si son muchas, también más bajas (no se
    // estiran más de uFacTextLook.y). De lejos, su promedio.
    const row = int(kr.z).add(min(int(sr.z.mul(kr.w)), int(kr.w).sub(1))).toVar();
    const letters = int(bay.z).toVar();
    If(named.not(), () => {
      letters.assign(int(uFacText.load(ivec2(0, row)).r));
    });
    letters.assign(max(letters, 1));
    const lw = min(uFacShop3.x, shopW.sub(mul(2.0, pil)).mul(uFacShop2.z).div(float(letters))).toVar();
    const cellSize = vec2(lw.div(float(GYE_FAC_GLYPH_CELL)), 0.0).toVar();
    cellSize.y.assign(min(uFacShop.y.mul(uFacShop2.w).div(float(GYE_FAC_GLYPH_ROWS)), cellSize.x.mul(uFacTextLook.y)));
    const textW = lw.mul(float(letters)).toVar();
    const textH = cellSize.y.mul(float(GYE_FAC_GLYPH_ROWS)).toVar();
    const tp = vec2(su.sub(mul(0.5, shopW.sub(textW))), v.sub(mul(0.5, signBot.add(signTop).sub(textH)))).toVar();
    const gpix = floor(tp.div(cellSize)).toVar();
    const glyph = float(0.0).toVar();
    If(gpix.x.greaterThanEqual(0.0).and(gpix.y.greaterThanEqual(0.0)).and(gpix.y.lessThan(float(GYE_FAC_GLYPH_ROWS))).and(tp.x.lessThan(textW)), () => {
      const letter = int(gpix.x).div(GYE_FAC_GLYPH_CELL).toVar();
      const col = int(gpix.x).sub(letter.mul(GYE_FAC_GLYPH_CELL)).toVar();
      // (letter < letters: por redondeo, el borde derecho puede caer en la celda siguiente)
      If(col.lessThan(GYE_FAC_GLYPH_COLUMNS).and(letter.lessThan(letters)), () => {
        const glyphIndex = gyeShopGlyph(named, bay.y, row, letter).toVar();
        const mask = uFacText.load(ivec2(int(glyphIndex), 0)).r.toVar();
        // Fila 0 de la letra = la de arriba.
        const gr = GYE_FAC_GLYPH_ROWS.sub(1).sub(int(gpix.y)).toVar();
        glyph.assign(float(mask.shiftRight(uint(gr.mul(GYE_FAC_GLYPH_COLUMNS).add(col))).bitAnd(1)));
      });
    });
    glyph.assign(mix(uFacTextLook.x, glyph, sub(1.0, smoothstep(0.35, 0.7, fw.x.div(cellSize.x)))));
    glyph.mulAssign(gyeRect(tp, vec4(0.0, 0.0, textW, textH), fw));
    const textC = select(dot(signC, vec3(0.2126, 0.7152, 0.0722)).greaterThan(0.35), vec3(0.06), vec3(0.92)).toVar();
    signC.assign(mix(signC, textC, glyph));
    If(open.not(), () => {
      const rib = gyeStripes(v, uFacShop2.y, uFacShop2.y.mul(0.35), fw.y).toVar();
      c.assign(mix(c, uFacShutter.mul(add(0.85, mul(0.3, sr.z))).mul(sub(1.0, mul(0.12, rib))), front));
    }).ElseIf(front.greaterThan(0.0), () => {
      const room = vec3(shopW.sub(mul(2.0, pil)), signBot, uFacShop3.w.mul(add(0.7, mul(0.6, sr.y)))).toVar();
      const hitP = property('vec3');
      const face = property('float');
      const hit = vec4(farRoom, 0.5).toVar();
      hitP.assign(vec3(0.0));
      face.assign(0.0);
      const inside = farRoom.toVar();
      If(rooms.greaterThan(0.0), () => {
        hit.assign(gyeRoom(vec2(su.sub(pil), v), dirTS, room, sr, hitP, face));
        // El píxel visto adentro es más grande: crece con lo que el rayo recorre en el local.
        const aaIn = max(fw.x, fw.y).mul(add(1.0, length(hitP.sub(vec3(su.sub(pil), v, 0.0))).div(max(camDist, 1.0)))).toVar();
        inside.assign(gyeShopInside(hit.rgb, hitP, face, sr, aaIn, room.y.sub(uFacShopGoods.x), dirTS, look.y));
      });
      const roomC = mix(farRoom, inside.mul(sub(1.0, mul(0.3, hit.a))), rooms).toVar();
      glow.assign(roomC.mul(uShopLight.element(kind).rgb).mul(uFacShop3.z).mul(front));
      c.assign(mix(c, uWindowColor, front));
      If(fract(variant.mul(7.13).add(sr.z)).lessThan(look.x), () => {
        // Frente abierto (ferretería, taller, tienda de barrio): sin vidrio, con la cortina
        // metálica enrollada arriba.
        const box = gyeRect(vec2(su, v), vec4(pil.add(0.08), signBot.sub(0.12).sub(uFacShop.z), shopW.sub(pil).sub(0.08), signBot.sub(0.12)), fw).toVar();
        const rib = gyeStripes(v, uFacShop2.y, uFacShop2.y.mul(0.35), fw.y).toVar();
        c.assign(mix(c, uFacShutter.mul(sub(1.0, mul(0.12, rib))), box));
        glow.mulAssign(sub(1.0, box));
      }).Else(() => {
        glassM.assign(front.mul(0.8));
      });
    });
    c.assign(mix(c, mix(uFacShutter, uWindowColor, 0.5), many.mul(front)));
    glow.mulAssign(sub(1.0, many));
    c.assign(mix(c, signC, board));
    // De noche alumbran los letreros iluminados mientras el local atiende (y algunos después).
    const lit = select(open, look.w, look.w.mul(uShopLight.element(kind).w)).toVar();
    If(nightOn, () => {
      night.addAssign(signC.mul(board).mul(uFacShop3.y).mul(mix(step(fract(sr.x.mul(9.73)), lit), lit, many)));
    });
  }, 'void');

  // Si la lámpara del vano b de un portal enciende (alguna está quemada).
  const gyePortalLamp = Fn(([b, bseed]: Node[]) => {
    return step(gyeFacHash(vec2(b.add(bseed.mul(131.0)), 29.0)).x, uFacPortalLight.z);
  }, { b: 'float', bseed: 'float', return: 'float' });

  const facadeWall = Fn(([wall, style, tall, glassy, house, portal, gyeBase, gyeGlass, gyeHole, gyeLit, gyeInside, gyeGlow]: Node[]) => {
    const u = vFacade.x.toVar();
    const v = vFacade.y.toVar();
    const h = vFacade.z.toVar();
    // Registro de locales y azar del edificio (ver buildingFormat.ts → SURFACE): exactos, son
    // potencias de 2 en un float32 que llega sin interpolar.
    const seedRecord = vFacadeSeed.mul(GYE_SHOP_RECORDS.div(GYE_SEED_SPAN)).toVar();
    const record = floor(seedRecord).toVar();
    const bseed = seedRecord.sub(record).toVar();
    const br = gyeFacHash(vec2(bseed.mul(1013.0), style.mul(17.0).add(3.0))).toVar();
    const fw = max(fwidth(vec2(u, v)), vec2(1e-3)).toVar();
    // Marco del muro: normal hacia la cámara, a lo largo del muro (+u) y arriba (+v). Se deriva
    // en el espacio de la cámara (números chicos cerca de ella) y se lleva al del mundo: con las
    // coordenadas del mundo (miles de metros) la derivada de un píxel cercano (milímetros) es
    // puro redondeo, y el cuarto falso, que agranda cualquier error con su fondo, se llena de ruido.
    const pdx = gyeToWorld(dFdx(positionView)).toVar();
    const pdy = gyeToWorld(dFdy(positionView)).toVar();
    const nW = normalize(cross(pdx, pdy)).toVar();
    const tW = cross(vec3(0.0, 1.0, 0.0), nW).toVar();
    const tLen = length(tW).toVar();
    tW.assign(select(tLen.greaterThan(1e-4), tW.div(tLen), vec3(1.0, 0.0, 0.0)));
    If(dFdx(u).mul(dot(pdx, tW)).add(dFdy(u).mul(dot(pdy, tW))).lessThan(0.0), () => {
      tW.assign(tW.negate());
    });
    const eye = normalize(gyeToWorld(positionView)).toVar();
    const dirTS = vec3(dot(eye, tW), eye.y, max(dot(eye, nW).negate(), 1e-3)).toVar();
    // Los cuartos se ven de cerca; de lejos, su color promedio (y nada que calcular). Los detalles
    // chicos (repisas, aires, rejas, cortinas, chorreado) se apagan cuando el píxel ya los tapa.
    // De refilón, lo de adentro cabe en muy pocos píxeles (centellearía): también su promedio.
    const rooms = sub(1.0, smoothstep(uFacLod.x, uFacLod.y, length(positionWorld.sub(cameraPosition)))).mul(smoothstep(uFacLod.z, uFacLod.w, dirTS.z)).toVar();
    const detail = sub(1.0, smoothstep(uFacDetail.x, uFacDetail.y, max(fw.x, fw.y))).toVar();
    const farRoom = uFacRoomWalls.element(0).mul(sub(1.0, mul(0.5, uFacRoom.w))).toVar();
    const c = wall.mul(add(0.96, mul(0.08, br.x))).toVar();
    const glassM = float(0.0).toVar();
    const inside = vec3(0.0).toVar();
    const night = vec3(0.0).toVar();
    const glow = vec3(0.0).toVar();
    const nightOn = uWindowGlow.greaterThan(0.0).toVar();
    const floorH = uFloorH.mul(add(0.94, mul(0.12, br.y))).toVar();
    // Locales en la planta baja solo donde el paso shops los puso (registro > 0). Si todas las
    // crujías son locales, la planta baja es más alta y los pisos van encima; si solo algunas
    // (un negocio en una cuadra residencial), el local ocupa el primer piso y las otras crujías son
    // un piso más, con su ventana o su puerta.
    const shops = record.greaterThan(0.5).toVar();
    const shopHdr = uvec4(0, 0, 0, uShopFallback).toVar();
    If(shops, () => {
      shopHdr.assign(gyeShopTexel(uint(record)));
    });
    const fullShops = shops.and(shopHdr.y.bitAnd(GYE_SHOP_FULL.sub(1)).equal(0).or(shopHdr.y.bitAnd(GYE_SHOP_FULL).notEqual(0))).toVar();
    const shopW = select(shops, float(shopHdr.z).mul(0.01), mix(uFacShopWidth.x, uFacShopWidth.y, br.x)).toVar();
    const shopH = select(shops.not(), 0.0, select(fullShops, min(uFacShop.x, h.sub(0.5)), min(floorH, select(house, h, h.sub(0.5))))).toVar();
    // Con portal, la planta baja es una galería más alta que un local.
    const portalH = select(portal, min(uFacPortal.x, h.sub(0.5)), 0.0).toVar();
    const baseH = max(select(fullShops, shopH, 0.0), portalH).toVar();
    const bayData = uvec4(GYE_BAY_NONE, 0, 0, 0).toVar();
    If(v.lessThan(shopH), () => {
      bayData.assign(gyeShopBay(shopHdr, floor(u.div(shopW))));
    });
    const shopBay = bayData.x.notEqual(GYE_BAY_NONE).toVar();
    If(glassy.and(shopBay.not()), () => {
      // Muro cortina: parteluces, antepecho opaco en cada losa y oficinas detrás.
      const mw = uFacGlass.x.toVar();
      const fl = floor(v.div(floorH)).toVar();
      const fv = v.sub(fl.mul(floorH)).toVar();
      const mu = u.sub(floor(u.div(mw)).mul(mw)).toVar();
      const halfM = uFacGlass.y.mul(0.5).toVar();
      const spandrel = gyeSpan(fv, 0.0, uFacGlass.z, fw.y).toVar();
      const pane = gyeSpan(mu, halfM, mw.sub(halfM), fw.x).mul(gyeSpan(fv, uFacGlass.z.add(halfM), floorH.sub(halfM), fw.y)).toVar();
      c.assign(mix(uFacGlassFrame, uFacSpandrel, spandrel));
      c.assign(mix(c, uGlassColor, pane));
      glassM.assign(max(pane, spandrel.mul(0.7)));
      If(pane.greaterThan(0.0), () => {
        const roomW = mw.mul(uFacGlassRoom).toVar();
        const rc = floor(u.div(roomW)).toVar();
        const rr = gyeFacHash(vec2(rc.add(bseed.mul(97.0)), fl.add(5.0))).toVar();
        const room = vec3(roomW, floorH, mix(uFacRoom.x, uFacRoom.y, rr.y)).toVar();
        const hitP = property('vec3');
        const face = property('float');
        const hit = vec4(farRoom, 0.5).toVar();
        If(rooms.greaterThan(0.0), () => {
          hit.assign(gyeRoom(vec2(u.sub(rc.mul(roomW)), fv), dirTS, room, rr, hitP, face));
        });
        const roomC = mix(farRoom, hit.rgb.mul(sub(1.0, uFacRoom.w.mul(hit.a))), rooms).toVar();
        inside.assign(roomC.mul(pane).mul(uFacGlass.w));
        If(nightOn, () => {
          night.assign(roomC.mul(gyeWindowLight(vec2(rc.add(bseed.mul(97.0)), fl), uWindowLit)).mul(pane).mul(sub(1.0, mul(0.4, hit.a))));
        });
      });
    }).ElseIf(v.lessThan(portalH), () => {
      // Portal: galería techada (columnas y viga al frente; por el vano, el corredor con su piso,
      // su cielo raso con lámparas y los locales en el muro del fondo). Lo de adentro está a la
      // sombra: se ve con una parte de la luz del día (como los cuartos) y con sus lámparas.
      const bay = mix(uFacPortal2.x, uFacPortal2.y, br.y).toVar();
      const bu = u.sub(floor(u.div(bay)).mul(bay)).toVar();
      const halfCol = uFacPortal.z.mul(0.5).toVar();
      const beamBot = portalH.sub(uFacPortal.y).toVar();
      const open = gyeSpan(bu, halfCol, bay.sub(halfCol), fw.x).mul(gyeSpan(v, 0.0, beamBot, fw.y)).toVar();
      gyeHole.assign(open);
      c.mulAssign(mix(1.0, uFacPortal3.w, gyeSpan(v, 0.0, uFacPortal.y, fw.y).mul(sub(1.0, open))));
      If(open.greaterThan(0.0), () => {
        const ceilH = portalH.sub(uFacPortal2.z).toVar();
        const depth = uFacPortal.w.toVar();
        const tb = depth.div(dirTS.z).toVar();
        const tf = select(dirTS.y.lessThan(0.0), v.div(dirTS.y.negate()), 1e9).toVar();
        const tc = select(dirTS.y.greaterThan(0.0), ceilH.sub(v).div(dirTS.y), 1e9).toVar();
        const t = min(tb, min(tf, tc)).toVar();
        const hitP = vec3(u, v, 0.0).add(dirTS.mul(t)).toVar();
        const camDist = length(positionWorld.sub(cameraPosition)).toVar();
        // El píxel visto adentro es más grande: crece con lo que el rayo recorre.
        const fwIn = fw.mul(add(1.0, t.div(max(camDist, 1.0)))).toVar();
        const seen = wall.mul(0.92).toVar();
        const seenGlow = vec3(0.0).toVar();
        const seenNight = vec3(0.0).toVar();
        const seenGlass = float(0.0).toVar();
        const back = clamp(hitP.z.div(depth), 0.0, 1.0).toVar();
        const lampBay = floor(hitP.x.div(bay)).toVar();
        If(t.equal(tb), () => {
          // Los locales del fondo: los de la tabla del edificio (o genéricos, si no tiene). (Medido:
          // juntar esta llamada y la del frente en una sola sale más caro, no más barato.)
          const backBay = gyeShopBay(shopHdr, floor(hitP.x.div(shopW))).toVar();
          gyeShop(hitP.x, hitP.y, ceilH, shopW, backBay, shopHdr.w, fwIn, bseed, style, dirTS, rooms, farRoom, nightOn, camDist.add(t), seen, seenGlow, seenNight, seenGlass);
        }).ElseIf(t.equal(tf), () => {
          const joints = max(gyeStripes(hitP.x, uFacPortal2.w, uFacPortal2.w.mul(0.06), fwIn.x), gyeStripes(hitP.z, uFacPortal2.w, uFacPortal2.w.mul(0.06), fwIn.x)).toVar();
          seen.assign(uFacPortalFloor.mul(sub(1.0, mul(0.2, joints).mul(rooms))).mul(sub(1.0, mul(0.3, back))));
        }).Else(() => {
          // Una lámpara en el medio de cada vano.
          const lampAt = vec2(lampBay.add(0.5).mul(bay), depth.mul(0.5)).toVar();
          const lamp = sub(1.0, smoothstep(uFacPortal3.z.sub(fwIn.x), uFacPortal3.z.add(fwIn.x), length(hitP.xz.sub(lampAt)))).toVar();
          seen.assign(mix(uFacPortalCeiling.mul(sub(1.0, mul(0.35, back))), uFacPortalLamp, lamp));
          If(nightOn, () => {
            seenNight.addAssign(uFacPortalLamp.mul(uFacPortal3.y).mul(lamp).mul(gyePortalLamp(lampBay, bseed)));
          });
        });
        // De noche, las lámparas alumbran el corredor: paneles que dan hacia abajo (I·cos de la
        // lámpara·cos de la superficie/d²), la del vano y la del vecino más cercano. El cielo raso
        // no les ve la cara: recibe lo que rebota del piso.
        If(nightOn, () => {
          const nrm = select(t.equal(tb), vec3(0.0, 0.0, -1.0), select(t.equal(tf), vec3(0.0, 1.0, 0.0), vec3(0.0, -1.0, 0.0))).toVar();
          const side = select(hitP.x.lessThan(lampBay.add(0.5).mul(bay)), -1.0, 1.0).toVar();
          const light = select(t.equal(tc), uFacPortalLight.y.mul(gyePortalLamp(lampBay, bseed)), 0.0).toVar();
          Loop({ start: 0, end: 2, name: 'k' }, ({ k }: Node) => {
            const b = lampBay.add(float(k).mul(side)).toVar();
            const l = vec3(b.add(0.5).mul(bay), ceilH, depth.mul(0.5)).sub(hitP).toVar();
            const d2 = max(dot(l, l), 0.25).toVar();
            light.addAssign(gyePortalLamp(b, bseed).mul(uFacPortalLight.x).mul(max(l.y, 0.0)).mul(max(dot(nrm, l), 0.0)).div(d2.mul(d2)));
          });
          seenNight.addAssign(seen.mul(uFacPortalLamp).mul(light));
        });
        // Emitido como los cuartos (gyeInside, que el material escala por uFacRoom.z): con la
        // fracción de luz del día que llega bajo el portal.
        inside.addAssign(seen.mul(open).mul(uFacPortal3.x).div(max(uFacRoom.z, 1e-3)));
        glow.addAssign(seenGlow.mul(open));
        night.addAssign(seenNight.mul(open));
        c.assign(mix(c, vec3(0.0), open));
      });
    }).ElseIf(shopBay, () => {
      // Locales: pilares, letrero con letras, y cortina metálica, frente abierto o vitrina.
      gyeShop(u, v, shopH, shopW, bayData, shopHdr.w, fw, bseed, style, dirTS, rooms, farRoom, nightOn, length(positionWorld.sub(cameraPosition)), c, glow, night, glassM);
    }).Else(() => {
      // Pisos con ventanas: una por crujía, con marco, repisa y un cuarto detrás. En la planta baja
      // de un edificio con locales solo en algunas crujías, una ventana (o la puerta) centrada en
      // cada crujía de local: así ninguna queda cortada por un local vecino.
      const ground = v.lessThan(shopH).toVar();
      const vu = v.sub(baseH).toVar();
      const fl = floor(vu.div(floorH)).toVar();
      const fv = vu.sub(fl.mul(floorH)).toVar();
      const storey = fl.add(select(baseH.greaterThan(0.0), 1.0, 0.0)).toVar();
      const bay = select(ground, shopW, uWinW.mul(select(tall, 1.0, add(0.85, mul(0.3, br.z))))).toVar();
      const cell = floor(u.div(bay)).toVar();
      const fu = u.sub(cell.mul(bay)).toVar();
      const wr = gyeFacHash(vec2(cell.add(bseed.mul(311.0)), fl.add(style.mul(7.0)).add(1.0))).toVar();
      const winW = min(bay.mul(uFacWin.x).mul(select(tall, 1.3, select(house, 0.85, 1.0))), bay.sub(0.5)).toVar();
      If(ground, () => {
        winW.assign(min(winW, uWinW.mul(uFacWin.x)));
      });
      const winH = uFacWin.y.mul(select(tall, 1.3, 1.0)).toVar();
      const sill = uFacWin.z.mul(select(tall, 0.6, 1.0)).toVar();
      const wrect = vec4(mul(0.5, bay.sub(winW)), sill, mul(0.5, bay.add(winW)), sill.add(winH)).toVar();
      const fits = step(baseH.add(fl.mul(floorH)).add(sill).add(winH).add(0.35), h).toVar();
      // Casas y edificios bajos: la puerta en una crujía de la planta baja; alguna ventana ciega.
      const doorCell = step(abs(cell.sub(floor(br.x.mul(3.0)))), 0.5).mul(step(storey, 0.5)).mul(select(tall, 0.0, 1.0)).toVar();
      const present = fits.mul(step(uFacWin3.x.mul(select(tall, 0.0, 1.0)), wr.x)).mul(sub(1.0, doorCell)).toVar();
      const wp = vec2(fu, fv).toVar();
      const fr = uFacWin.w.toVar();
      // Losa a la vista en cada piso y su sombra.
      c.mulAssign(mix(1.0, uFacWin2.w, gyeSpan(fv, floorH.sub(uFacWin2.z).sub(0.1), floorH.sub(uFacWin2.z), fw.y)));
      c.assign(mix(c, c.mul(1.06), gyeSpan(fv, floorH.sub(uFacWin2.z), floorH, fw.y)));
      If(detail.greaterThan(0.0), () => {
        const base = c.toVar();
        // Repisa, su sombra y el chorreado de la lluvia debajo.
        const ledgeR = vec4(wrect.x.sub(0.05), sill.sub(uFacWin2.y), wrect.z.add(0.05), sill).toVar();
        c.assign(mix(c, c.mul(1.1), gyeRect(wp, ledgeR, fw).mul(present)));
        c.mulAssign(sub(1.0, mul(0.18, gyeRect(wp, vec4(ledgeR.x, ledgeR.y.sub(0.1), ledgeR.z, ledgeR.y), fw)).mul(present)));
        const drop = ledgeR.y.sub(fv).toVar();
        const streak = gyeFacNoise(vec2(u.mul(6.0).div(uFacGrimeScale), v.mul(0.25))).toVar();
        c.mulAssign(sub(1.0, uFacGrime.x.mul(gyeSpan(fu, wrect.x, wrect.z, fw.x)).mul(present).mul(step(0.0, drop)).mul(streak).mul(exp(drop.negate().div(uFacGrime.y)))));
        // Aire acondicionado al lado de la ventana (si hay espacio en la crujía), con su sombra.
        const side = select(wr.z.lessThan(0.5), -1.0, 1.0).toVar();
        const acX = select(side.greaterThan(0.0), wrect.z.add(0.18), wrect.x.sub(0.18).sub(uFacAC.y)).toVar();
        const room = select(side.greaterThan(0.0), bay.sub(wrect.z), wrect.x).toVar();
        const hasAC = step(wr.y, uFacAC.x).mul(present).mul(step(uFacAC.y.add(0.3), room)).toVar();
        const acR = vec4(acX, sill.sub(0.25), acX.add(uFacAC.y), sill.sub(0.25).add(uFacAC.z)).toVar();
        const ac = gyeRect(wp, acR, fw).mul(hasAC).toVar();
        const fan = sub(1.0, smoothstep(uFacACFan.sub(fw.x), uFacACFan.add(fw.x), length(wp.sub(vec2(acR.x.add(uFacAC.y.mul(0.62)), acR.y.add(uFacAC.z.mul(0.5))))))).toVar();
        c.mulAssign(sub(1.0, sub(1.0, uFacAC.w).mul(gyeRect(wp, vec4(acR.x, acR.y.sub(0.18), acR.z, acR.y), fw)).mul(hasAC)));
        c.assign(mix(c, uFacACColor.mul(sub(1.0, mul(0.45, fan))), ac));
        // Puerta (madera o metal) en la planta baja.
        const door = gyeRect(wp, vec4(mul(0.5, bay.sub(uFacWin3.y)), 0.0, mul(0.5, bay.add(uFacWin3.y)), uFacWin3.z), fw).mul(doorCell).mul(fits).toVar();
        c.assign(mix(c, uFacDoor.mul(add(0.8, mul(0.4, br.y))), door));
        c.assign(mix(base, c, detail));
      });
      // Ventana: marco, parteluz si es ancha, vidrio y lo que se ve detrás.
      const opening = gyeRect(wp, wrect, fw).mul(present).toVar();
      const pane = gyeRect(wp, wrect.add(vec4(fr, fr, fr.negate(), fr.negate())), fw).mul(present).toVar();
      pane.mulAssign(sub(1.0, step(uFacWin2.x, winW).mul(gyeSpan(fu, mul(0.5, bay.sub(fr)), mul(0.5, bay.add(fr)), fw.x))));
      c.assign(mix(c, uFacFrames.element(int(br.y.mul(float(GYE_FAC_FRAMES)))), opening));
      If(pane.greaterThan(0.0), () => {
        const roomSize = vec3(bay, floorH, mix(uFacRoom.x, uFacRoom.y, wr.y)).toVar();
        const hitP = property('vec3');
        const face = property('float');
        const hit = vec4(farRoom, 0.5).toVar();
        If(rooms.greaterThan(0.0), () => {
          hit.assign(gyeRoom(wp, dirTS, roomSize, wr, hitP, face));
        });
        const roomC = mix(farRoom, hit.rgb.mul(sub(1.0, uFacRoom.w.mul(hit.a))), rooms).toVar();
        // Cortinas a los lados (o cerradas), del color de cada casa.
        const xin = fu.sub(wrect.x).div(max(winW, 1e-3)).toVar();
        const cover = mix(uFacCurtain.y, uFacCurtain.z, fract(wr.x.mul(7.31))).toVar();
        const curt = step(fract(wr.z.mul(3.17)), uFacCurtain.x).mul(max(step(xin, cover.mul(0.5)), step(sub(1.0, cover.mul(0.5)), xin))).toVar();
        // De lejos, la cortina es su parte promedio de la ventana.
        curt.assign(mix(step(fract(wr.z.mul(3.17)), uFacCurtain.x).mul(cover), curt, detail));
        const curtC = uFacCurtains.element(int(fract(wr.y.mul(5.13)).mul(float(GYE_FAC_CURTAINS)))).toVar();
        roomC.assign(mix(roomC, curtC.mul(0.8), curt));
        // Rejas en los pisos bajos de casas y edificios bajos.
        const barsOn = select(tall, 0.0, 1.0).mul(step(storey, uFacBars.w.sub(1.0))).mul(step(br.x, uFacBars.x)).toVar();
        const bar = select(detail.greaterThan(0.0), barsOn.mul(gyeStripes(fu, uFacBars.y, uFacBars.z, fw.x)), barsOn.mul(uFacBars.z).div(uFacBars.y)).toVar();
        inside.assign(roomC.mul(pane).mul(sub(1.0, bar)));
        If(nightOn, () => {
          const lamp = gyeWindowLight(vec2(cell.add(bseed.mul(311.0)), fl), uWindowLit).toVar();
          night.assign(roomC.add(curt.mul(curtC).mul(uFacCurtain.w)).mul(lamp).mul(pane).mul(sub(1.0, bar)).mul(sub(1.0, mul(0.4, hit.a))));
        });
        c.assign(mix(c, uWindowColor, pane));
        c.assign(mix(c, uFacBarColor, bar.mul(pane)));
        glassM.assign(pane.mul(sub(1.0, bar)));
      });
    });
    // Pretil y la humedad que chorrea desde arriba (clima húmedo); zócalo más oscuro.
    const parapet = select(house, 0.0, step(h.sub(0.45), v)).toVar();
    c.assign(mix(c, wall.mul(1.06), parapet.mul(sub(1.0, glassM))));
    const grime = float(0.5).toVar();
    If(detail.greaterThan(0.0), () => {
      grime.assign(mix(0.5, gyeFacNoise(vec2(u.mul(1.7).div(uFacGrimeScale), v.mul(0.08).div(uFacGrimeScale))), detail));
    });
    c.mulAssign(sub(1.0, select(glassy, 0.0, uFacGrime.z.mul(exp(h.sub(v).negate().div(uFacGrime.w))).mul(add(0.4, mul(0.6, grime))).mul(sub(1.0, glassM)))));
    c.mulAssign(mix(sub(1.0, uAO), 1.0, smoothstep(0.0, 3.5, v)));
    gyeBase.assign(c);
    gyeGlass.assign(glassM);
    gyeLit.assign(night);
    gyeInside.assign(inside);
    gyeGlow.assign(glow);
  }, 'void');

  const buildingSurface = Fn(([gyeBase, gyeGlass, gyeHole, gyeLit, gyeInside, gyeGlow]: Node[]) => {
    const wall = vTint.rgb.toVar();
    const style = floor(vTint.w.mul(255.0).add(0.5)).toVar();
    // Con portal (galería en la planta baja) el estilo trae una bandera sumada.
    const portal = style.greaterThan(GYE_STYLE_PORTAL.sub(0.5)).toVar();
    If(portal, () => {
      style.subAssign(GYE_STYLE_PORTAL);
    });
    const seed = vTint.r.mul(13.0).add(vTint.g.mul(7.0)).add(vTint.b.mul(3.0)).add(style).toVar();
    const tall = abs(style.sub(GYE_STYLE_HIGH)).lessThan(0.5).toVar();
    const glassy = abs(style.sub(GYE_STYLE_GLASS)).lessThan(0.5).toVar();
    const house = abs(style.sub(GYE_STYLE_HOUSE)).lessThan(0.5).toVar();
    If(abs(style.sub(GYE_STYLE_FIXTURE)).lessThan(0.5), () => {
      // Tanques de agua: color sólido, sin ventanas ni foto.
      gyeBase.assign(wall);
    }).ElseIf(vFacade.w.greaterThan(0.5), () => {
      const local = vec2(positionWorld.x.sub(uRoofRect.x).div(uRoofRect.z), sub(1.0, positionWorld.z.sub(uRoofRect.y).div(uRoofRect.z))).toVar();
      const uv = uRoofMatrix.mul(vec3(local, 1.0)).xy.toVar();
      const roof = uRoofMap.sample(clamp(uv, 0.001, 0.999)).rgb.toVar();
      gyeBase.assign(mix(wall.mul(0.72), roof, uRoofRect.w).mul(uRoofShade));
      // Canto y cara inferior del techo de teja: el mismo color, en sombra.
      If(vFacade.w.greaterThan(GYE_SURFACE_TRIM.sub(0.5)), () => {
        gyeBase.mulAssign(uRoofTrim);
      });
    }).ElseIf(abs(style.sub(GYE_STYLE_STAND)).lessThan(0.5), () => {
      // Gradería: concreto sin ventanas ni locales; el pie del muro exterior, más oscuro (tierra y
      // salpicaduras). Arriba de cada muro van los respaldos de la fila: del color de sus asientos
      // en la foto, con la junta entre asiento y asiento, y el canto de la fila más claro.
      const u = vFacade.x.toVar();
      const v = vFacade.y.toVar();
      const h = vFacade.z.toVar();
      const c = mix(wall, wall.mul(uStand.w), step(v, uStand.z)).toVar();
      const seat = step(h.sub(uStandSeat.x), v).toVar();
      If(seat.greaterThan(0.0), () => {
        const local = vec2(positionWorld.x.sub(uRoofRect.x).div(uRoofRect.z), sub(1.0, positionWorld.z.sub(uRoofRect.y).div(uRoofRect.z))).toVar();
        const photo = uRoofMap.sample(clamp(uRoofMatrix.mul(vec3(local, 1.0)).xy, 0.001, 0.999)).rgb.toVar();
        const gap = step(fract(u.div(uStandSeat.y)), uStandSeat.z).toVar();
        gap.assign(mix(gap, uStandSeat.z, clamp(fwidth(u).div(uStandSeat.y).mul(2.0).sub(0.5), 0.0, 1.0)));
        c.assign(photo.mul(uRoofShade).mul(mix(1.0, uStandSeat.w, gap)));
      });
      c.assign(mix(c, c.mul(uStand.y), step(h.sub(uStand.x), v)));
      c.mulAssign(mix(sub(1.0, uAO), 1.0, smoothstep(0.0, 3.5, v)));
      gyeBase.assign(c);
    }).ElseIf(abs(style.sub(GYE_STYLE_INDUSTRIAL)).lessThan(0.5), () => {
      // Galpón: lámina con nervios verticales, zócalo de bloque, franja alta de ventanas y portones enrollables.
      const u = vFacade.x.toVar();
      const v = vFacade.y.toVar();
      const h = vFacade.z.toVar();
      const rib = add(0.5, mul(0.5, cos(u.mul(6.2831853).div(uShedA.x)))).toVar();
      rib.assign(mix(rib, 0.5, clamp(fwidth(u).div(uShedA.x).mul(2.0).sub(0.5), 0.0, 1.0)));
      const c = wall.mul(sub(1.0, uShedA.y.mul(rib))).toVar();
      c.assign(mix(c, wall.mul(uShedA.w), step(v, uShedA.z)));
      const band = gyeBox(v, h.sub(uShedB.y), h.sub(uShedB.x)).mul(gyeBox(fract(u.div(uShedB.z)), 0.12, 0.88)).toVar();
      band.mulAssign(step(uShedB.y.add(uShedC.y), h));
      const slot = floor(u.div(uShedB.w)).toVar();
      const across = abs(fract(u.div(uShedB.w)).sub(0.5)).mul(uShedB.w).toVar();
      const door = step(across, uShedC.x.mul(0.5)).mul(step(v, uShedC.y)).mul(step(sub(1.0, uShedC.z), gyeHash(vec2(slot, seed)))).toVar();
      door.mulAssign(step(uShedC.y.add(1.0), h));
      c.assign(mix(c, wall.mul(uShedC.w).mul(sub(1.0, mul(0.12, step(0.5, fract(v.div(uShedSlat)))))), door));
      c.assign(mix(c, mix(uWindowColor, uGlassColor, 0.35), band));
      c.assign(mix(c, wall.mul(1.05), step(h.sub(0.45), v).mul(sub(1.0, band))));
      c.mulAssign(mix(sub(1.0, uAO), 1.0, smoothstep(0.0, 3.5, v)));
      gyeBase.assign(c);
      gyeGlass.assign(band);
      If(uWindowGlow.greaterThan(0.0), () => {
        gyeLit.assign(gyeWindowLight(vec2(floor(u.div(uShedB.z)), seed), uWindowLit).mul(band));
      });
    }).Else(() => {
      facadeWall(wall, style, tall, glassy, house, portal, gyeBase, gyeGlass, gyeHole, gyeLit, gyeInside, gyeGlow);
    });
  }, 'void');

  const gyeFacadeSky = Fn(([n]: Node[]) => {
    const res = float(1.0).toVar();
    If(vFacade.w.lessThanEqual(0.5), () => {
      const s = gyeSkyAt(positionWorld.xz.add(n.xz.mul(uSkyFacade.x))).toVar();
      const d = uSkyFacade.x.toVar();
      const own = mul(0.5, sub(1.0, d.div(sqrt(d.mul(d).add(vFacade.z.mul(vFacade.z)))))).toVar();
      const base = clamp(sub(1.0, sub(1.0, min(s.x.add(own), 1.0)).mul(uSkyFacade.y)), uSkyFacade.z, 1.0).toVar();
      res.assign(mix(base, 1.0, smoothstep(0.0, max(s.y.mul(uSkyFacade.w), 1.0), vFacade.y)));
    });
    return res;
  });

  // Las piezas sueltas las usan también las fachadas con volumen (relief.ts).
  const parts = { gyeRect, gyeSpan, gyeStripes, gyeFacHash, gyeFacNoise, gyeWindowLight, gyeRoom, gyeShop, gyeShopTexel, gyeShopBay, gyePortalLamp };
  return { buildingSurface, gyeFacadeSky, uGlassRough, uFacRoom, parts };
});
