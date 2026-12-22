import * as THREE from 'three/webgpu';
import { SHOP_TABLE } from '../../world/buildingFormat';
import type { ReliefConfig } from '../../world/relief/compose';
import { AC_AT, FINISH, FLAG, OPENING, PART, RELIEF_REACH, RELIEF_TABLE } from '../../world/relief/format';
import { lighting } from '../lightingUniforms';
import type { BuildingValues } from '../materials';
import { nightLight } from '../nightLight';
import { type Node, own, ownTexture, shared, tsl } from '../tsl';
import { facadeShading } from './facades';
import { gyeSkyAt } from './skyMap';

const {
  Fn, If, Loop, abs, add, attribute, cameraPosition, cameraViewMatrix, clamp, dot, exp, float, floor, fract, fwidth, int, ivec2, length, max, min, mix, mul,
  normalWorld, normalize, positionLocal, positionView, positionWorld, property, select, smoothstep, sqrt, step, sub, uint, uvec4, varying, vec2, vec3, vec4,
} = tsl;

/** Lo que comparten todas las fachadas con volumen: desde dónde se mira y si las fotos están puestas. */
export const reliefView = {
  uEye: shared(new THREE.Vector3()),
  /** Distancias entre las que el relieve pasa de completo a pegado al muro. */
  uMorph: shared(new THREE.Vector2(1, 2)),
  uPhotos: shared(0),
};

const aRelief = attribute('aRelief', 'vec4');
const vFacade = attribute('aFacade', 'vec4');
const vAddress = varying(attribute('aFacade', 'vec4').w).setInterpolation('flat', 'either');
const vTint = attribute('aTint', 'vec4');
const vSky = varying(aRelief.w);

const uTable = ownTexture('reliefTable', emptyTable());
const uRoofMap = ownTexture('roofMap');
const uRoofMatrix = own('roofMatrix', 'mat3');
const uRoofRect = own('roofRect', 'vec4');

function emptyTable(): THREE.DataTexture {
  return reliefTableTexture(new Uint16Array(RELIEF_TABLE.width * 4));
}

/** La tabla de muros de un tramo como textura de enteros (en 32 bits: es lo que lee three.js). */
export function reliefTableTexture(data: Uint16Array): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    new Uint32Array(data), RELIEF_TABLE.width, data.length / (4 * RELIEF_TABLE.width), THREE.RGBAIntegerFormat, THREE.UnsignedIntType,
  );
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

const isPart = (part: Node, code: number): Node => abs(part.sub(code)).lessThan(0.5);

/** 1 = relieve completo, 0 = pegado al muro. */
const nearness = sub(1, smoothstep(reliefView.uMorph.x, reliefView.uMorph.y, length(positionLocal.sub(reliefView.uEye))));
const vNear = varying(nearness);

/** Una pieza que solo nace pegada al muro y crece al acercarse. */
export const reliefGrowth = positionLocal.add(aRelief.xyz.mul(RELIEF_REACH).mul(nearness));

/**
 * Dónde va cada vértice: el relieve crece al acercarse. Un muro con foto se recoge en un punto cuando la
 * foto está puesta. La misma cuenta sirve para el mapa de sombras (el ojo es el del jugador, no el del sol).
 */
export const reliefPosition = Fn(() => {
  const part = floor(vTint.w.mul(255).add(0.5));
  const moved = reliefGrowth.toVar();
  return moved.mul(select(isPart(part, PART.photo).and(reliefView.uPhotos.greaterThan(0.5)), 0, 1));
})();

/** Lo que el dibujo de una pieza le deja al material. */
export interface ReliefSurface {
  color: Node;
  glass: Node;
  /** Luz de noche (ventanas y lámparas), lo que se ve adentro con la luz del día, y los locales encendidos. */
  lit: Node;
  inside: Node;
  glow: Node;
  alpha: Node;
  /** Vano hundido en este punto: x0, y0, x1, y1 respecto del punto (m); sin vano, un rectángulo enorme. */
  recess: Node;
  /** Altura sobre la vereda. */
  above: Node;
  /** Cielo que ve la pieza. */
  sky: Node;
  /** Bajo el portal: parte de su vista que da a la calle y a las fachadas de enfrente, al sol. */
  street: Node;
}

export function reliefShading(building: BuildingValues, cfg: ReliefConfig): () => ReliefSurface {
  const { parts } = facadeShading(building);
  const { gyeRect, gyeSpan, gyeStripes, gyeFacHash, gyeFacNoise, gyeWindowLight, gyeRoom, gyeShop, gyeShopTexel, gyeShopBay, gyePortalLamp } = parts;
  const v = building.values;
  const color = (c: { value: unknown }): Node => {
    const { r, g, b } = c.value as THREE.Color;
    return vec3(r, g, b);
  };
  const { uSkyFacade, uWindowGlow, uWindowLit } = lighting;
  const portal2 = v.uFacPortal2.value as THREE.Vector4;
  const portal3 = v.uFacPortal3.value as THREE.Vector4;
  const portalLight = v.uFacPortalLight.value as THREE.Vector3;
  const room = v.uFacRoom.value as THREE.Vector4;
  const lod = v.uFacLod.value as THREE.Vector4;
  const detailFade = v.uFacDetail.value as THREE.Vector2;
  const curtain = v.uFacCurtain.value as THREE.Vector4;
  const curtains = tsl.uniformArray(v.uFacCurtains.value as THREE.Color[], 'color').setGroup(tsl.renderGroup);
  const frames = tsl.uniformArray(v.uFacFrames.value as THREE.Color[], 'color').setGroup(tsl.renderGroup);
  const curtainCount = (v.uFacCurtains.value as THREE.Color[]).length;
  const frameCount = (v.uFacFrames.value as THREE.Color[]).length;
  const guardColor = color(v.uFacBarColor);
  const windowColor = color(v.uWindowColor);
  const lampColor = color(v.uFacPortalLamp);
  const farRoom = color({ value: (v.uFacRoomWalls.value as THREE.Color[])[0] }).mul(1 - 0.5 * room.w);
  const hex = (value: string): Node => color({ value: new THREE.Color(value) });

  /** Texel de la tabla de muros. */
  const texel = (i: Node): Node => uTable.load(ivec2(int(i.bitAnd(uint(RELIEF_TABLE.width - 1))), int(i.shiftRight(uint(Math.log2(RELIEF_TABLE.width))))));
  const byte = (n: Node, high: boolean): Node => float(high ? n.shiftRight(uint(8)) : n.bitAnd(uint(255))).div(255);
  const paint = (r: Node, g: Node, b: Node): Node => tsl.sRGBTransferEOTF(vec3(r, g, b));
  const has = (flags: Node, flag: number): Node => flags.bitAnd(uint(flag)).greaterThan(uint(0));

  /** Luz de las lámparas del portal en un punto (u a lo largo, h sobre el pie, d desde la calle) con normal n (u, h, d). */
  const lampLight = Fn(([p, n, spacing, depth, ceiling, seed]: Node[]) => {
    const bay = floor(p.x.div(spacing)).toVar();
    const side = select(p.x.lessThan(bay.add(0.5).mul(spacing)), -1, 1).toVar();
    const light = float(0).toVar();
    Loop({ start: 0, end: 2, name: 'k' }, ({ k }: Node) => {
      const b = bay.add(float(k).mul(side)).toVar();
      const l = vec3(b.add(0.5).mul(spacing), ceiling, depth.mul(0.5)).sub(p).toVar();
      const d2 = max(dot(l, l), 0.25).toVar();
      light.addAssign(gyePortalLamp(b, seed).mul(portalLight.x).mul(max(l.y, 0)).mul(max(dot(n, l), 0)).div(d2.mul(d2)));
    });
    return light;
  });

  /** Acabado del muro: estrías, cerámica chica, bloque o ladrillo a la vista. De lejos, su promedio. */
  const finishOf = Fn(([base, finish, u, y, fw]: Node[]) => {
    const c = base.toVar();
    const fine = (size: number): Node => sub(1, smoothstep(0.25, 0.7, max(fw.x, fw.y).div(size)));
    If(finish.equal(uint(FINISH.grooves)), () => {
      c.mulAssign(sub(1, gyeStripes(y, float(0.32), float(0.035), fw.y).mul(0.32)));
    }).ElseIf(finish.equal(uint(FINISH.tile)), () => {
      const size = 0.12;
      const id = floor(vec2(u, y).div(size)).toVar();
      const joint = max(gyeStripes(u, float(size), float(0.01), fw.x), gyeStripes(y, float(size), float(0.01), fw.y));
      const tone = mix(1, add(0.82, gyeFacHash(id).x.mul(0.36)), fine(size));
      c.assign(c.mul(tone).mul(sub(1, joint.mul(0.25))));
    }).ElseIf(finish.equal(uint(FINISH.block)).or(finish.equal(uint(FINISH.brick))), () => {
      const brick = finish.equal(uint(FINISH.brick)).toVar();
      const h = select(brick, 0.13, 0.21).toVar();
      const w = select(brick, 0.3, 0.41).toVar();
      const row = floor(y.div(h)).toVar();
      const x = u.add(row.mod(2).mul(w).mul(0.5)).toVar();
      const joint = max(gyeStripes(x, w, float(0.016), fw.x), gyeStripes(y, h, float(0.016), fw.y));
      const raw = select(brick, hex(cfg.party.brick), hex(cfg.party.block));
      const tone = mix(1, add(0.8, gyeFacHash(vec2(floor(x.div(w)), row)).y.mul(0.4)), fine(0.2));
      c.assign(mix(raw.mul(tone), raw.mul(0.72), joint));
      // Vigas y columnas del esqueleto, sin revestir.
      const frame = max(gyeStripes(y, float(3.1), float(0.28), fw.y), gyeStripes(u, float(4.2), float(0.3), fw.x));
      c.assign(mix(c, vec3(0.42, 0.41, 0.38), frame));
    });
    return c;
  });

  return () => {
    const part = floor(vTint.w.mul(255).add(0.5)).toVar();
    const u = vFacade.x.toVar();
    const y = vFacade.y.toVar();
    const data = vFacade.z.toVar();
    const fw = max(fwidth(vec2(u, y)), vec2(1e-3)).toVar();
    const normal = normalWorld.toVar();
    const eye = normalize(vec4(positionView, 0).mul(cameraViewMatrix).xyz).toVar();
    // A lo largo del muro, visto desde afuera (ver Wall en world/relief/compose.ts).
    const along = normalize(vec3(normal.z, 0, normal.x.negate()).add(vec3(1e-6, 0, 0))).toVar();
    const dirTS = vec3(dot(eye, along), eye.y, max(dot(eye, normal).negate(), 1e-3)).toVar();
    const camDist = length(positionWorld.sub(cameraPosition)).toVar();
    const rooms = sub(1, smoothstep(lod.x, lod.y, camDist)).mul(smoothstep(lod.z, lod.w, dirTS.z)).toVar();
    const detail = sub(1, smoothstep(detailFade.x, detailFade.y, max(fw.x, fw.y))).toVar();
    const nightOn = uWindowGlow.greaterThan(0).toVar();
    const tint = vTint.rgb.toVar();

    const c = tint.toVar();
    const glass = float(0).toVar();
    const lit = vec3(0).toVar();
    const inside = vec3(0).toVar();
    const glow = vec3(0).toVar();
    const alpha = float(1).toVar();
    const recess = vec4(-1e3, -1e3, 1e3, 1e3).toVar();
    const wallHeight = max(y, 1).toVar();
    const street = float(0).toVar();

    const address = uint(vAddress.add(0.5)).toVar();
    const h0 = texel(address).toVar();
    const h1 = texel(address.add(1)).toVar();
    const h2 = texel(address.add(2)).toVar();
    const h3 = texel(address.add(3)).toVar();
    const base = float(h1.x).mul(0.01).toVar();
    const flags = h1.w.toVar();
    const seed = float(h1.z).div(65535).toVar();
    const trim = paint(byte(h2.x, false), byte(h2.x, true), byte(h2.y, false)).toVar();
    const plinth = paint(byte(h2.y, true), byte(h2.z, false), byte(h2.z, true)).toVar();
    const ceiling = float(h3.x).mul(0.01).toVar();
    const depth = float(h3.y).mul(0.01).toVar();
    const spacing = max(float(h3.z).mul(0.01), 0.5).toVar();
    const sink = float(cfg.sink);
    const facing = cfg.bounce.street;

    /**
     * Los locales de este muro en (us, h): `us` sigue el perímetro del edificio. Aquí solo queda anotado
     * dónde; `drawShops` los dibuja una sola vez, que es lo que más pesa al compilar.
     */
    const shopAt = vec3(0).toVar();
    const shopFront = (us: Node, h: Node, top: Node): void => {
      shopAt.assign(vec3(us, h, top));
    };
    const drawShops = (): void => {
      const [us, h, top] = [shopAt.x, shopAt.y, shopAt.z];
      const record = h1.y;
      const hdr = uvec4(0, 0, 0, uint(building.shopFallback)).toVar();
      If(record.greaterThan(uint(0)), () => {
        hdr.assign(gyeShopTexel(record));
      });
      const width = select(record.greaterThan(uint(0)), float(hdr.z).mul(0.01), 4).toVar();
      const bay = gyeShopBay(hdr, floor(us.div(width))).toVar();
      If(record.equal(uint(0)), () => {
        bay.assign(uvec4(SHOP_TABLE.bay.none, 0, 0, 0));
      });
      const night = vec3(0).toVar();
      gyeShop(us, h, top, width, bay, hdr.w, fw, seed, float(0), dirTS, rooms, farRoom, nightOn, camDist, c, glow, night, glass);
      // De día, desde afuera, un local se ve más oscuro que la calle.
      glow.mulAssign(mix(cfg.shops.day, 1, nightLight.uLightsOn));
      lit.addAssign(night);
    };

    /** Un vano de la celda: vidrio con sus hojas, el cuarto detrás, cortinas y rejas. */
    const opening = (p: Node, rect: Node, size: Node, rnd: Node, storey: Node, seedId: Node): void => {
      const f = 0.055;
      const inRect = gyeRect(p, rect, fw).toVar();
      If(inRect.greaterThan(0), () => {
        const w = rect.z.sub(rect.x).toVar();
        const leaf = w.div(max(floor(w.div(0.95).add(0.5)), 1)).toVar();
        const pu = p.x.sub(rect.x).toVar();
        const mullion = gyeStripes(pu.add(f / 2), leaf, float(f), fw.x);
        const pane = gyeRect(p, rect.add(vec4(f, f, -f, -f)), fw).mul(sub(1, mullion)).toVar();
        c.assign(mix(c, frames.element(int(seed.mul(frameCount))), inRect));
        const shutters = has(flags, FLAG.shutters);
        const hitP = property('vec3');
        const face = property('float');
        const hit = vec4(farRoom, 0.5).toVar();
        const r3 = vec3(rnd, fract(rnd.mul(7.13).add(0.37)), fract(rnd.mul(13.7).add(0.11))).toVar();
        If(rooms.greaterThan(0), () => {
          hit.assign(gyeRoom(p, dirTS, vec3(size, mix(room.x, room.y, r3.y)), r3, hitP, face));
        });
        const seen = mix(farRoom, hit.rgb.mul(sub(1, hit.a.mul(room.w))), rooms).toVar();
        const xin = pu.div(max(w, 1e-3)).toVar();
        const cover = mix(curtain.y, curtain.z, r3.z).toVar();
        const has2 = step(fract(rnd.mul(3.17).add(0.71)), curtain.x).toVar();
        const cloth = has2.mul(max(step(xin, cover.mul(0.5)), step(sub(1, cover.mul(0.5)), xin))).toVar();
        cloth.assign(mix(has2.mul(cover), cloth, detail));
        const clothColor = curtains.element(int(r3.y.mul(curtainCount))).toVar();
        seen.assign(mix(seen, clothColor.mul(0.8), cloth));
        const guards = select(has(flags, FLAG.guards).and(storey.lessThan(cfg.guards.storeys)), 1, 0);
        const cage = max(gyeStripes(p.x, float(0.12), float(0.018), fw.x), gyeStripes(p.y, float(0.5), float(0.02), fw.y)).mul(guards).toVar();
        const clear = pane.mul(sub(1, cage)).toVar();
        inside.assign(seen.mul(clear));
        c.assign(mix(c, windowColor, pane));
        c.assign(mix(c, guardColor, cage.mul(inRect)));
        If(shutters, () => {
          // Contraventana de madera: tablillas en vez de vidrio.
          c.assign(mix(c, plinth.mul(sub(1, gyeStripes(p.y, float(0.09), float(0.03), fw.y).mul(0.45))), pane));
          clear.assign(0);
          inside.assign(vec3(0));
        });
        glass.assign(clear);
        If(nightOn, () => {
          const lamp = gyeWindowLight(seedId, uWindowLit);
          lit.addAssign(seen.add(cloth.mul(clothColor).mul(curtain.w)).mul(lamp).mul(clear).mul(sub(1, hit.a.mul(0.4))));
        });
      });
    };

    const wallLike = isPart(part, PART.wall).or(isPart(part, PART.photo)).or(isPart(part, PART.loggia)).toVar();
    If(wallLike, () => {
      const top = float(h2.w).mul(0.01).toVar();
      wallHeight.assign(top);
      const bays = float(h0.y.bitAnd(uint(255))).toVar();
      const storeys = float(h0.y.shiftRight(uint(8))).toVar();
      const bayW = max(float(h0.z).mul(0.01), 0.1).toVar();
      const storeyH = max(float(h0.w).mul(0.01), 0.1).toVar();
      const uu = u.sub(float(h0.x).mul(0.01)).toVar();
      const bay = floor(uu.div(bayW)).toVar();
      const storey = floor(y.sub(base).div(storeyH)).toVar();
      const p = vec2(uu.sub(bay.mul(bayW)), y.sub(base).sub(storey.mul(storeyH))).toVar();
      c.assign(finishOf(tint, flags.shiftRight(uint(FLAG.finish)).bitAnd(uint(7)), u, y, fw));
      const behind = isPart(part, PART.loggia).toVar();
      const gridded = bay.greaterThanEqual(0).and(bay.lessThan(bays)).and(storey.lessThan(storeys)).and(y.greaterThan(base)).toVar();
      // Bandas en las losas y pilastras entre crujías, del color de los remates.
      const onTrim = float(0).toVar();
      If(has(flags, FLAG.band).and(y.greaterThan(base.sub(cfg.band))).and(behind.not()), () => {
        onTrim.assign(gyeSpan(p.y, storeyH.sub(cfg.band), storeyH, fw.y).mul(step(storey, storeys.sub(1.5))));
        onTrim.assign(select(y.lessThan(base), step(base.sub(cfg.band), y), onTrim));
      });
      If(has(flags, FLAG.fin).and(y.greaterThan(base)).and(behind.not()), () => {
        const half = cfg.fin / 2;
        onTrim.assign(max(onTrim, max(gyeSpan(p.x, float(-half), float(half), fw.x), gyeSpan(p.x, bayW.sub(half), bayW.add(half), fw.x))));
      });
      c.assign(mix(c, trim, onTrim));
      const plinthTop = float(h3.w).mul(0.01);
      c.assign(mix(c, plinth, select(has(flags, FLAG.arcade).not().and(has(flags, FLAG.base)), gyeSpan(y, float(0), plinthTop.add(sink), fw.y), 0)));

      If(gridded, () => {
        const cell = texel(address.add(uint(RELIEF_TABLE.header)).add(uint(storey.mul(bays).add(bay)))).toVar();
        const kind = cell.y.shiftRight(uint(12)).toVar();
        const x0 = float(cell.x).mul(0.01).toVar();
        const y0 = float(cell.z.bitAnd(uint(255))).mul(0.02).toVar();
        const rect = vec4(x0, y0, x0.add(float(cell.y.bitAnd(uint(4095))).mul(0.01)), y0.add(float(cell.z.shiftRight(uint(8))).mul(0.02))).toVar();
        const rnd = float(cell.w.bitAnd(uint(0x3fff))).div(0x4000).toVar();
        const size = vec2(bayW, storeyH);
        const id = vec2(bay.add(seed.mul(311)), storey.add(rnd.mul(17)));
        const isLoggia = kind.equal(uint(OPENING.loggia)).toVar();
        If(behind, () => {
          // La puerta del balcón, en el muro del fondo.
          const mid = bayW.mul(0.5);
          const half = min(rect.z.sub(rect.x).mul(0.5).sub(0.18), bayW.mul(0.36)).toVar();
          rect.assign(vec4(mid.sub(half), 0.04, mid.add(half), min(cfg.balcony.door, storeyH.sub(0.45))));
        });
        If(kind.equal(uint(OPENING.window)).or(kind.equal(uint(OPENING.door))).or(isLoggia.and(behind)), () => {
          If(behind.not(), () => {
            recess.assign(vec4(rect.xy.sub(p), rect.zw.sub(p)));
          });
          opening(p, rect, size, rnd, storey, id);
          If(has(flags, FLAG.frame).and(behind.not()).and(kind.equal(uint(OPENING.window))), () => {
            const w = cfg.frame.width;
            const ring = gyeRect(p, rect.add(vec4(-w, 0, w, w)), fw).sub(gyeRect(p, rect, fw));
            c.assign(mix(c, trim, clamp(ring, 0, 1)));
          });
          // El aire se pinta igual de lejos: al acercarse sale del muro en el mismo lugar.
          const ac = cell.w.shiftRight(uint(14)).toVar();
          If(ac.greaterThan(uint(AC_AT.none)), () => {
            const { width, height } = cfg.ac;
            const below = ac.equal(uint(AC_AT.below));
            const ax = select(below, rect.x.add(rect.z).sub(width).mul(0.5), select(ac.equal(uint(AC_AT.left)), rect.x.sub(width + 0.12), rect.z.add(0.12))).toVar();
            const ay = select(below, rect.y.sub(height + 0.1), rect.y).toVar();
            const unit = gyeRect(p, vec4(ax, ay, ax.add(width), ay.add(height)), fw).mul(step(0.05, ay));
            c.assign(mix(c, vec3(0.4, 0.41, 0.38), unit));
          });
        }).ElseIf(kind.equal(uint(OPENING.vent)), () => {
          recess.assign(vec4(rect.xy.sub(p), rect.zw.sub(p)));
          const slats = gyeStripes(p.y, float(0.11), float(0.05), fw.y);
          c.assign(mix(c, mix(vec3(0.03), vec3(0.34), slats), gyeRect(p, rect, fw)));
        }).ElseIf(kind.equal(uint(OPENING.entrance)), () => {
          recess.assign(vec4(rect.xy.sub(p), rect.zw.sub(p)));
          const panel = gyeStripes(p.y, float(0.7), float(0.05), fw.y);
          c.assign(mix(c, plinth.mul(0.6).mul(sub(1, panel.mul(0.4))), gyeRect(p, rect, fw)));
        });
      }).ElseIf(y.lessThan(base).and(h1.y.greaterThan(uint(0))).and(has(flags, FLAG.arcade).not()).and(bays.greaterThan(0.5)), () => {
        // Sin portal, los locales dan directo a la vereda.
        shopFront(u.add(data), y.sub(sink), base.sub(sink));
      });
      // Suciedad de la lluvia: baja desde el borde del techo y desde cada antepecho.
      const streak = gyeFacNoise(vec2(u.mul(5), y.mul(0.3))).toVar();
      const run = exp(top.sub(y).negate().div(2.4)).mul(0.26).toVar();
      run.addAssign(smoothstep(0.55, 0.95, gyeFacNoise(vec2(u.mul(0.35).add(seed.mul(91)), y.mul(0.22)))).mul(0.12));
      c.mulAssign(sub(1, run.mul(add(0.35, streak.mul(0.65))).mul(sub(1, glass))));
    }).ElseIf(isPart(part, PART.shop), () => {
      shopFront(u, y.sub(sink), ceiling.sub(sink));
      street.assign(mix(facing.shop[0], facing.shop[1], y.div(ceiling)));
    }).ElseIf(isPart(part, PART.floor), () => {
      const tile = portal2.w;
      const q = vec2(u, data).toVar();
      const joints = max(gyeStripes(q.x, float(tile), float(tile * 0.05), fw.x), gyeStripes(q.y, float(tile), float(tile * 0.05), fw.x));
      const tone = mix(1, add(0.88, gyeFacHash(floor(q.div(tile))).x.mul(0.2)), detail);
      c.assign(color(v.uFacPortalFloor).mul(tone).mul(sub(1, joints.mul(0.2))));
      street.assign(mix(facing.floor[0], facing.floor[1], data.div(depth)));
      If(nightOn, () => {
        lit.addAssign(c.mul(lampColor).mul(lampLight(vec3(u, y, data), vec3(0, 1, 0), spacing, depth, ceiling, seed)));
      });
    }).ElseIf(isPart(part, PART.ceiling), () => {
      const bay = floor(u.div(spacing)).toVar();
      const lampAt = vec2(bay.add(0.5).mul(spacing), depth.mul(0.5));
      const lamp = sub(1, smoothstep(sub(portal3.z, fw.x), add(portal3.z, fw.x), length(vec2(u, data).sub(lampAt)))).toVar();
      c.assign(mix(mix(color(v.uFacPortalCeiling), tint, 0.25), lampColor, lamp));
      street.assign(mix(facing.ceiling[0], facing.ceiling[1], data.div(depth)));
      If(nightOn, () => {
        const on = gyePortalLamp(bay, seed).toVar();
        lit.addAssign(lampColor.mul(portal3.y).mul(lamp).mul(on));
        lit.addAssign(c.mul(lampColor).mul(portalLight.y).mul(on));
      });
    }).ElseIf(isPart(part, PART.column), () => {
      street.assign(facing.column);
      If(nightOn, () => {
        // Las cuatro caras: la luz llega de costado.
        lit.addAssign(c.mul(lampColor).mul(lampLight(vec3(u, y, data), vec3(dot(normal, along).mul(0), 0.5, 0.35), spacing, depth, ceiling, seed)));
      });
    }).ElseIf(isPart(part, PART.roof), () => {
      const local = vec2(positionWorld.x.sub(uRoofRect.x).div(uRoofRect.z), sub(1, positionWorld.z.sub(uRoofRect.y).div(uRoofRect.z)));
      const uv = uRoofMatrix.mul(vec3(local, 1)).xy;
      c.assign(mix(tint.mul(0.72), uRoofMap.sample(clamp(uv, 0.001, 0.999)).rgb, uRoofRect.w).mul(v.uRoofShade.value as number));
    }).ElseIf(isPart(part, PART.rail), () => {
      const b = cfg.balcony;
      const bars = gyeStripes(u, float(b.railStep), float(b.railBar), fw.x);
      const rails = max(gyeSpan(data, float(b.parapet - b.railTop), float(b.parapet), fw.y), gyeSpan(data, float(0.06), float(0.1), fw.y));
      alpha.assign(max(bars, rails).mul(vNear));
    }).ElseIf(isPart(part, PART.ac), () => {
      const { width, height } = cfg.ac;
      If(u.greaterThan(-0.5), () => {
        const fan = sub(1, smoothstep(0.2, add(0.2, fw.x), length(vec2(u, data).sub(vec2(width * 0.62, height * 0.5)))));
        const grille = gyeStripes(data, float(0.05), float(0.018), fw.y);
        c.assign(c.mul(sub(1, fan.mul(0.55))).mul(sub(1, grille.mul(0.3))));
      });
    }).Else(() => {
      // Hormigón pintado: algo de mancha para que una losa larga no se vea de plástico.
      const stain = gyeFacNoise(vec2(positionWorld.x.add(positionWorld.z).mul(0.9), y.mul(0.8)));
      c.mulAssign(add(0.9, stain.mul(0.16)));
    });

    If(shopAt.z.greaterThan(0), () => {
      drawShops();
      If(nightOn.and(isPart(part, PART.shop)), () => {
        lit.addAssign(c.mul(lampColor).mul(lampLight(vec3(data, y, depth), vec3(0, 0, -1), spacing, depth, ceiling, seed)));
      });
    });

    // Cielo que ve cada muro según lo que tiene enfrente, como en el resto de los edificios.
    const s = gyeSkyAt(positionWorld.xz.add(normal.xz.mul(uSkyFacade.x))).toVar();
    const d = uSkyFacade.x;
    const self = mul(0.5, sub(1, d.div(sqrt(d.mul(d).add(wallHeight.mul(wallHeight))))));
    const low = clamp(sub(1, sub(1, min(s.x.add(self), 1)).mul(uSkyFacade.y)), uSkyFacade.z, 1);
    const open = mix(low, 1, smoothstep(0, max(s.y.mul(uSkyFacade.w), 1), y));
    const upright = abs(normal.y).lessThan(0.5);
    const sky = select(upright.or(vSky.lessThan(0.95)), open, 1).mul(vSky);
    return { color: c, glass, lit, inside, glow, alpha, recess, above: max(y.sub(sink), 0), sky, street };
  };
}
