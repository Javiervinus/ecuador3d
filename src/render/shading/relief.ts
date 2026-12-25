import * as THREE from 'three/webgpu';
import { SHOP_TABLE } from '../../world/buildingFormat';
import type { ReliefConfig } from '../../world/relief/compose';
import { AC_AT, ARCH_BIT, CORNER, FINISH, FLAG, GUARD_BIT, IRON, ONE_SIDED, OPENING, PANE, PART, RAIL, RELIEF_REACH, RELIEF_TABLE, SKIRT } from '../../world/relief/format';
import { lighting } from '../lightingUniforms';
import { bumped, footprint, materialLayer, sampleMaterial } from '../materialArray';
import type { BuildingValues } from '../materials';
import { nightLight } from '../nightLight';
import { type Node, own, ownShape, ownTexture, shared, tsl } from '../tsl';
import { repeat } from '../unroll';
import { facadeShading } from './facades';
import { gyeSkyAt } from './skyMap';

const FINISH_MATERIAL = { plaster: 'plaster', grooves: 'plaster', tile: 'plaster', block: 'cement', brick: 'brick', cement: 'cement', stone: 'cobble', sheet: 'sheet' } as const;

const {
  Fn, If, abs, add, attribute, cameraPosition, cameraViewMatrix, clamp, dFdx, dFdy, dot, exp, float, floor, fract, fwidth, int, ivec2, length, max, min, mix, mul,
  normalWorldGeometry, normalize, positionLocal, positionView, positionWorld, property, select, smoothstep, sqrt, step, sub, uint, uvec4, varying, vec2, vec3, vec4,
} = tsl;

/** Lo que comparten todas las fachadas con volumen: desde dónde se mira y si las fotos están puestas. */
export const reliefView = {
  uEye: shared(new THREE.Vector3()),
  /** Distancias entre las que el relieve pasa de completo a pegado al muro. */
  uMorph: shared(new THREE.Vector2(1, 2)),
  /** Lo mismo para las piezas que cambian la silueta, y cuánto les queda de lejos (para que no parpadeen con su muro). */
  uFarMorph: shared(new THREE.Vector3(1, 2, 0)),
  uPhotos: shared(0),
};

const LAYERS = {
  plaster: materialLayer('plaster'), plasterPeeling: materialLayer('plasterPeeling'), floorTiles: materialLayer('floorTiles'), roofTile: materialLayer('roofTile'),
  sheet: materialLayer('sheet'), sheetRust: materialLayer('sheetRust'), concrete: materialLayer('concrete'), block: materialLayer('cement'), cobble: materialLayer('cobble'),
};
/** Material de cada acabado de muro (por su número en FINISH). */
const FINISH_LAYERS = Object.entries(FINISH).map(([name, id]) => [id, materialLayer(FINISH_MATERIAL[name as keyof typeof FINISH])]);

const aRelief = attribute('aRelief', 'vec4');
const vFacade = attribute('aFacade', 'vec4');
const vAddress = varying(attribute('aFacade', 'vec4').w).setInterpolation('flat', 'either');
const vTint = attribute('aTint', 'vec4');
const oneSided = vTint.w.greaterThan((ONE_SIDED - 0.5) / 255);
const vSky = varying(select(oneSided, 1, aRelief.w));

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
const eyeDistance = length(positionLocal.sub(reliefView.uEye));
const nearness = sub(1, smoothstep(reliefView.uMorph.x, reliefView.uMorph.y, eyeDistance));
/** Una pieza que solo nace pegada al muro y crece al acercarse. */
export const reliefGrowth = positionLocal.add(aRelief.xyz.mul(RELIEF_REACH).mul(nearness));
const { uFarMorph } = reliefView;
const farness = mix(uFarMorph.z, 1, sub(1, smoothstep(uFarMorph.x, uFarMorph.y, eyeDistance)));
const vNear = varying(nearness);

/**
 * Un tramo lejano que llega o se va sube del suelo o se hunde: `rise` = (altura de su suelo, cuánto subió
 * 0…1, alto desde el que un vértice ya no se mueve: esos edificios venían del horizonte lejano).
 */
const uRise = ownShape('rise', 'vec3');
const sunk = (y: Node): Node => {
  const above = max(y.sub(uRise.x), 0);
  return above.mul(uRise.y.oneMinus()).mul(sub(1, smoothstep(uRise.z, uRise.z.mul(1.2), above)));
};

/**
 * Dónde va cada vértice: el relieve crece al acercarse. Un muro con foto se recoge en un punto cuando la
 * foto está puesta. La misma cuenta sirve para el mapa de sombras: lo que creció depende de quien juega (`uEye`).
 */
const grown = (amount: Node, near: boolean): Node =>
  Fn(() => {
    const part = floor(vTint.w.mul(255).add(0.5));
    const moved = positionLocal.add(aRelief.xyz.mul(RELIEF_REACH).mul(amount)).toVar();
    moved.y.subAssign(sunk(moved.y));
    if (near) {
      // Lo que solo se ve por delante, visto por detrás, se aplasta sobre una línea de su mismo plano: no se pinta, y
      // si dos esquinas no se ponen de acuerdo, ese plano está de canto y tampoco se nota.
      // En el mapa de sombras `cameraPosition` es la del sol: ahí se aplasta el paño que le da la espalda, y esa sombra
      // ya la hace el muro liso, que está del lado del sol.
      const angle = aRelief.w.mul(Math.PI);
      const ahead = cameraPosition.x.sub(moved.x).mul(tsl.cos(angle)).add(cameraPosition.z.sub(moved.z).mul(tsl.sin(angle)));
      moved.y.assign(select(oneSided.and(ahead.lessThan(0)), 0, moved.y));
    }
    return moved.mul(select(isPart(part, PART.photo).and(reliefView.uPhotos.greaterThan(0.5)), 0, 1));
  })();
export const reliefPosition = { volume: grown(farness, false), near: grown(nearness, true) };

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
  /** Normal en el mundo con el relieve del material, y su rugosidad. */
  normal: Node;
  roughness: Node;
  /** Bajo el portal: parte de su vista que da a la calle y a las fachadas de enfrente, al sol. */
  street: Node;
}

export function reliefShading(building: BuildingValues, cfg: ReliefConfig, smooth: number): () => ReliefSurface {
  const { parts } = facadeShading(building);
  const { gyeRect, gyeSpan, gyeStripes, gyeFacHash, gyeFacNoise, gyeWindowLight, gyeRoom, gyeShop, gyeShopTexel, gyeShopBay, gyePortalLamp } = parts;
  const v = building.values;
  const color = (c: { value: unknown }): Node => {
    const { r, g, b } = c.value as THREE.Color;
    return vec3(r, g, b);
  };
  const { uSkyFacade, uWindowGlow, uWindowLit } = lighting;
  const portal3 = v.uFacPortal3.value as THREE.Vector4;
  const portalLight = v.uFacPortalLight.value as THREE.Vector3;
  const room = v.uFacRoom.value as THREE.Vector4;
  const lod = v.uFacLod.value as THREE.Vector4;
  const detailFade = v.uFacDetail.value as THREE.Vector2;
  const curtain = v.uFacCurtain.value as THREE.Vector4;
  // Las dos listas de colores van en un solo búfer.
  const colors = tsl.uniformArray([...(v.uFacCurtains.value as THREE.Color[]), ...(v.uFacFrames.value as THREE.Color[])], 'color').setGroup(tsl.renderGroup);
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
    repeat(2, (k) => {
      const b = bay.add(side.mul(k)).toVar();
      const l = vec3(b.add(0.5).mul(spacing), ceiling, depth.mul(0.5)).sub(p).toVar();
      const d2 = max(dot(l, l), 0.25).toVar();
      light.addAssign(gyePortalLamp(b, seed).mul(portalLight.x).mul(max(l.y, 0)).mul(max(dot(n, l), 0)).div(d2.mul(d2)));
    });
    return light;
  });

  /** Bloque liso, a la vista: hiladas trabadas con su junta fina, y cada bloque de su tono. De lejos, su promedio. */
  const blocksOf = Fn(([u, y, fw]: Node[]) => {
    const { length: long, height, joint, shade, tone } = cfg.materials.block;
    const row = floor(y.div(height)).toVar();
    const along = u.add(row.sub(floor(row.div(2)).mul(2)).mul(long / 2)).toVar();
    const lines = max(gyeStripes(along, float(long), float(joint), fw.x), gyeStripes(y, float(height), float(joint), fw.y));
    const seen = sub(1, smoothstep(0.25, 0.7, max(fw.x, fw.y).div(height)));
    return add(1, gyeFacHash(vec2(floor(along.div(long)), row)).x.sub(0.5).mul(tone).mul(seen)).mul(sub(1, lines.mul(shade)));
  }, { u: 'float', y: 'float', fw: 'vec2', return: 'float' });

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
      c.assign(hex(cfg.party.brick));
      If(finish.equal(uint(FINISH.block)), () => {
        c.assign(hex(cfg.party.block).mul(blocksOf(u, y, fw)));
      });
      // Vigas y columnas del esqueleto, sin revestir.
      const frame = max(gyeStripes(y, float(3.1), float(0.28), fw.y), gyeStripes(u, float(4.2), float(0.3), fw.x));
      c.assign(mix(c, vec3(0.42, 0.41, 0.38), frame));
    }).ElseIf(finish.equal(uint(FINISH.cement)), () => {
      c.assign(hex(cfg.party.cement).mul(add(0.82, gyeFacNoise(vec2(u.mul(1.3), y.mul(0.9))).mul(0.3))));
    }).ElseIf(finish.equal(uint(FINISH.stone)), () => {
      // El enchape de piedra va en la parte baja del muro.
      c.assign(mix(hex(cfg.party.stone), base, step(cfg.party.stoneTop, y)));
    }).ElseIf(finish.equal(uint(FINISH.sheet)), () => {
      c.assign(hex(cfg.party.sheet));
    });
    return c;
  });

  /**
   * Cuánto tapa el dibujo de una reja en `q` (casillas del motivo): distancia a sus líneas, con el ancho de un
   * píxel `aa`. De lejos, cuando la casilla ya no se distingue, queda su promedio.
   */
  const ironOf = Fn(([motif, q, aa]: Node[]) => {
    const { tiles, strokes } = cfg.iron;
    const p = fract(q).sub(0.5).toVar();
    const a = abs(p).toVar();
    const is = (name: keyof typeof IRON): Node => abs(motif.sub(IRON[name])).lessThan(0.5);
    const turned = min(abs(fract(q.x.add(q.y)).sub(0.5)), abs(fract(q.x.sub(q.y)).sub(0.5))).mul(Math.SQRT1_2).toVar();
    const bars = sub(0.5, a.x).toVar();
    const rules = sub(0.5, a.y).toVar();
    // Línea, su medio ancho y el largo de línea por casilla (para el promedio de lejos).
    const line = vec3(turned, strokes.lattice / tiles.lattice / 2, 2 * Math.SQRT2).toVar();
    const use = (name: keyof typeof IRON, d: Node, run: number): void => {
      line.assign(select(is(name), vec3(d, strokes[name] / tiles[name] / 2, run), line));
    };
    use('mesh', turned, 2 * Math.SQRT2);
    use('grid', min(bars, rules), 2);
    use('rings', min(abs(length(p).sub(0.4)), rules), 3.5);
    use('arches', select(p.y.lessThan(0), bars, abs(length(p).sub(0.49))), 2.5);
    // Una voluta (espiral) a cada lado de un barrote, arriba y abajo.
    const curl = a.sub(vec2(0.25, 0.26)).toVar();
    const reach = length(curl).toVar();
    const pitch = 0.125;
    const spiral = abs(fract(reach.div(pitch).sub(tsl.atan(curl.y, curl.x).div(2 * Math.PI))).sub(0.5)).mul(pitch);
    use('scrolls', min(max(spiral, reach.sub(0.215)), min(a.x, bars)), 7);
    const fine = gyeSpan(line.x, line.y.negate(), line.y, aa);
    const drawn = mix(fine, min(line.y.mul(2).mul(line.z), 0.9), smoothstep(0.35, 0.9, aa));
    // El bloque calado: su borde y una flor de cuatro cuartos de círculo.
    const w = strokes.block / tiles.block / 2;
    const hollow = min(min(bars, rules), abs(length(a.sub(0.5)).sub(0.42)));
    return select(is('block'), mix(clamp(sub(w, hollow).div(aa).add(0.5), 0, 1), 0.55, smoothstep(0.35, 0.9, aa)), drawn);
  });

  return () => {
    const code = floor(vTint.w.mul(255).add(0.5)).toVar();
    const part = code.sub(step(ONE_SIDED - 0.5, code).mul(ONE_SIDED)).toVar();
    const u = vFacade.x.toVar();
    const y = vFacade.y.toVar();
    const data = vFacade.z.toVar();
    const fw = max(fwidth(vec2(u, y)), vec2(1e-3)).toVar();
    /** Lo mismo en las casillas de un motivo o en el cuadro de una mancha. */
    const cellWidth = fwidth(vec2(u, data)).toVar();
    const normal = normalWorldGeometry.toVar();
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
    /** Parte del cielo que queda bajo un techo que de lejos no tiene geometría. */
    const sheltered = float(1).toVar();
    const roofPhoto = (): Node => {
      const local = vec2(positionWorld.x.sub(uRoofRect.x).div(uRoofRect.z), sub(1, positionWorld.z.sub(uRoofRect.y).div(uRoofRect.z)));
      return uRoofMap.sample(clamp(uRoofMatrix.mul(vec3(local, 1)).xy, 0.001, 0.999)).rgb;
    };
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
    const depth = float(h3.y.bitAnd(uint((1 << CORNER.shift) - 1))).mul(0.01).toVar();
    const spacing = max(float(h3.z.bitAnd(uint((1 << CORNER.shift) - 1))).mul(0.01), 0.5).toVar();
    const sink = float(cfg.sink);
    const facing = cfg.bounce.street;

    // De qué está hecho este punto y dónde cae sobre su textura. Se lee una sola vez, fuera de las ramas.
    const finish = flags.shiftRight(uint(FLAG.finish)).bitAnd(uint(7)).toVar();
    const wear = float(flags.shiftRight(uint(FLAG.wear)).bitAnd(uint(31))).div(31).toVar();
    const wallLike = isPart(part, PART.wall).or(isPart(part, PART.photo)).or(isPart(part, PART.loggia)).toVar();
    const lying = abs(normal.y).greaterThan(0.7).toVar();
    const metres = vec2(u, y).toVar();
    const layer = int(LAYERS.plaster).toVar();
    // El zócalo puede ser pintado o ir forrado de cerámica, piedra o ladrillo.
    const skirtTop = float(h3.w).mul(0.01).add(sink).toVar();
    const skirted = has(flags, FLAG.base).and(has(flags, FLAG.arcade).not()).and(wallLike).toVar();
    const skirt = select(skirted.and(y.lessThan(skirtTop)), flags.shiftRight(uint(FLAG.skirt)).bitAnd(uint(3)), uint(SKIRT.paint)).toVar();
    If(wallLike, () => {
      const clad = select(finish.equal(uint(FINISH.stone)).and(y.greaterThan(cfg.party.stoneTop)), uint(FINISH.plaster), finish).toVar();
      clad.assign(select(skirt.equal(uint(SKIRT.stone)), uint(FINISH.stone), select(skirt.equal(uint(SKIRT.brick)), uint(FINISH.brick), clad)));
      for (const [id, material] of FINISH_LAYERS) layer.assign(select(clad.equal(uint(id)), material, layer));
      metres.x.addAssign(seed.mul(37));
    }).ElseIf(isPart(part, PART.floor).or(isPart(part, PART.ceiling)), () => {
      layer.assign(select(isPart(part, PART.floor), LAYERS.floorTiles, LAYERS.plaster));
      metres.assign(vec2(u, data));
    }).ElseIf(isPart(part, PART.tile), () => {
      layer.assign(LAYERS.roofTile);
    }).ElseIf(isPart(part, PART.zinc), () => {
      layer.assign(select(gyeFacHash(vec2(seed.mul(911), 7)).x.lessThan(cfg.materials.rust), LAYERS.sheetRust, LAYERS.sheet));
    }).ElseIf(isPart(part, PART.roof), () => {
      layer.assign(LAYERS.concrete);
      metres.assign(positionWorld.xz);
    }).ElseIf(isPart(part, PART.block).or(isPart(part, PART.rubble)), () => {
      layer.assign(select(isPart(part, PART.rubble), LAYERS.cobble, LAYERS.block));
      metres.assign(select(lying, positionWorld.xz, vec2(u, y)));
    }).Else(() => {
      metres.assign(select(lying, positionWorld.xz, vec2(positionWorld.x.sub(positionWorld.z), positionWorld.y)));
    });
    const at = footprint(metres);
    const material = sampleMaterial(layer, metres, at);
    // La foto de la baldosa trae manchas de colores: en el piso del portal queda solo su claro y oscuro.
    const grain = mix(material.tint, vec3(dot(material.tint, vec3(0.3, 0.59, 0.11))), select(isPart(part, PART.floor), 0.85, 0)).toVar();
    // El color de un techo es el de la foto satelital: de la chapa y la teja, solo el claro y oscuro, y sin que las vetas limpias deslumbren.
    grain.assign(select(isPart(part, PART.zinc).or(isPart(part, PART.tile)), vec3(min(material.shade, cfg.sheet.brightest)), grain));
    const slope = material.slope.toVar();
    const rough = material.roughness.toVar();
    const crevice = material.occlusion.toVar();
    /** Cuánto del punto es la superficie misma (no un vidrio, una puerta ni un letrero). */
    const bare = float(1).toVar();

    /**
     * Los locales de este muro en (us, h): `us` sigue el perímetro del edificio. Aquí solo queda anotado
     * dónde; `drawShops` los dibuja una sola vez, que es lo que más pesa al compilar.
     */
    const shopAt = vec3(0).toVar();
    /** Dónde empieza el muro en esa medida. */
    const shopStart = float(0).toVar();
    /** Lo que se pinta encima de ellos: color y cuánto tapa. */
    const shopCover = vec4(0).toVar();
    const shopFront = (us: Node, h: Node, top: Node, start: Node): void => {
      shopAt.assign(vec3(us, h, top));
      shopStart.assign(start);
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
      // El muro que de verdad hay para el local: su largo menos lo que se comen las esquinas del portal.
      const bays = float(h0.y.bitAnd(uint(255))).toVar();
      const long = select(bays.greaterThan(0), float(h0.x.bitAnd(uint(255))).mul(0.02).add(bays.mul(float(h0.z)).mul(0.01)), 1e4).toVar();
      const inset = vec2(float(h3.y.shiftRight(uint(CORNER.shift))), float(h3.z.shiftRight(uint(CORNER.shift)))).mul(CORNER.step).toVar();
      const ends = vec2(shopStart.add(inset.x), shopStart.add(long).sub(inset.y));
      const night = vec3(0).toVar();
      bare.assign(0);
      // El pie pintado de las columnas sigue en los muros entre un local y otro.
      If(has(flags, FLAG.arcade), () => {
        c.assign(mix(plinth, c, step(float(h3.w).mul(0.01), h)));
      });
      gyeShop(us, h, top, ends, width, bay, hdr.w, fw, seed, float(0), dirTS, rooms, farRoom, nightOn, camDist, c, glow, night, glass);
      // De día, desde afuera, un local se ve más oscuro que la calle.
      glow.mulAssign(mix(cfg.shops.day, 1, nightLight.uLightsOn));
      lit.addAssign(night);
    };

    /** El vano termina en arco (ver archRise en world/relief/compose.ts). */
    const arched = tsl.bool(false).toVar();
    /** Lo que queda de un vano bajo su arco, crecido `by` m. */
    const underArch = (p: Node, rect: Node, by = 0): Node => {
      const half = rect.z.sub(rect.x).mul(0.5).toVar();
      const rise = min(min(half, cfg.arch.rise), rect.w.sub(rect.y).mul(cfg.arch.share)).toVar();
      const q = vec2(p.x.sub(rect.x).sub(half).div(half.add(by)), p.y.sub(rect.w).add(rise).div(rise.add(by))).toVar();
      const inside = clamp(sub(1, length(q)).mul(rise.add(by)).div(max(fw.x, fw.y)).add(0.5), 0, 1);
      return select(arched.and(q.y.greaterThan(0)), inside, 1);
    };

    /** La sombra del espesor del muro cae solo dentro del vano. */
    const sunken = (p: Node, rect: Node): void => {
      If(gyeRect(p, rect, fw).mul(underArch(p, rect)).greaterThan(0.5), () => {
        recess.assign(vec4(rect.xy.sub(p), rect.zw.sub(p)));
      });
    };

    /** Un vano de la celda: vidrio con sus hojas, el cuarto detrás, cortinas y rejas. */
    const opening = (p: Node, rect: Node, size: Node, rnd: Node, guard: Node, seedId: Node): void => {
      const f = 0.055;
      const pane4 = h0.x.shiftRight(uint(8)).bitAnd(uint(3)).toVar();
      const inRect = gyeRect(p, rect, fw).mul(underArch(p, rect)).toVar();
      If(inRect.greaterThan(0), () => {
        const w = rect.z.sub(rect.x).toVar();
        const leaf = w.div(max(floor(w.div(select(pane4.equal(uint(PANE.fixed)), 1.9, 0.95)).add(0.5)), 1)).toVar();
        const pu = p.x.sub(rect.x).toVar();
        const mullion = gyeStripes(pu.add(f / 2), leaf, float(f), fw.x);
        const pane = gyeRect(p, rect.add(vec4(f, f, -f, -f)), fw).mul(sub(1, mullion)).mul(underArch(p, rect, -f)).toVar();
        c.assign(mix(c, colors.element(int(seed.mul(frameCount)).add(curtainCount)), inRect));
        bare.mulAssign(sub(1, inRect));
        const shutters = pane4.equal(uint(PANE.wood));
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
        const clothColor = colors.element(int(r3.y.mul(curtainCount))).toVar();
        seen.assign(mix(seen, clothColor.mul(0.8), cloth));
        // De cerca la reja es una pieza que sale del muro; de lejos queda pintada.
        const { step: gap, bar, rail } = cfg.guards;
        const cage = max(gyeStripes(p.x, float(gap), float(bar), fw.x), gyeStripes(p.y, float(rail), float(bar), fw.y)).mul(select(guard, sub(1, vNear), 0)).toVar();
        const slats = gyeStripes(p.y, float(0.1), float(0.022), fw.y).mul(select(pane4.equal(uint(PANE.louvre)), 0.65, 0));
        seen.assign(mix(seen, vec3(0.5, 0.55, 0.55), slats));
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

    If(wallLike, () => {
      const top = float(h2.w).mul(0.01).toVar();
      wallHeight.assign(top);
      const bays = float(h0.y.bitAnd(uint(255))).toVar();
      const storeys = float(h0.y.shiftRight(uint(8))).toVar();
      const bayW = max(float(h0.z).mul(0.01), 0.1).toVar();
      const storeyH = max(float(h0.w).mul(0.01), 0.1).toVar();
      const uu = u.sub(float(h0.x.bitAnd(uint(255))).mul(0.01)).toVar();
      const bay = floor(uu.div(bayW)).toVar();
      const storey = floor(y.sub(base).div(storeyH)).toVar();
      const p = vec2(uu.sub(bay.mul(bayW)), y.sub(base).sub(storey.mul(storeyH))).toVar();
      c.assign(finishOf(tint, finish, u, y, fw));
      // La pintura vieja se levanta donde el material dice, y deja ver el revoque.
      If(finish.lessThanEqual(uint(FINISH.grooves)).and(wear.greaterThan(cfg.materials.peeling)), () => {
        const old = sampleMaterial(LAYERS.plasterPeeling, metres, at);
        const zone = smoothstep(0.45, 0.75, gyeFacNoise(vec2(u.mul(0.55).add(seed.mul(71)), y.mul(0.7)))).mul(smoothstep(cfg.materials.peeling, 1, wear).mul(0.8).add(0.2)).toVar();
        const flake = smoothstep(0.08, 0.3, old.tint.g.oneMinus()).mul(zone).toVar();
        c.assign(mix(c, vec3(0.34, 0.33, 0.3), flake.mul(0.8)));
        slope.assign(mix(slope, old.slope, zone));
      });
      c.mulAssign(mix(vec3(1), grain, cfg.materials.strength));
      const behind = isPart(part, PART.loggia).toVar();
      const worn = wear;
      sheltered.assign(select(has(flags, FLAG.jut).and(y.lessThan(base.add(storeyH))), 0.72, 1));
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
      If(skirted, () => {
        const [tw, th] = cfg.skirt.tile;
        const course = vec2(u.div(tw), y.sub(skirtTop).div(th)).toVar();
        const joint = max(gyeStripes(u, float(tw), float(cfg.skirt.joint), fw.x), gyeStripes(y.sub(skirtTop).add(20 * th), float(th), float(cfg.skirt.joint), fw.y));
        // Cada baldosa sale un poco distinta, con la hilada de arriba más clara.
        const tone = add(0.86, gyeFacHash(floor(course).add(seed.mul(53))).x.mul(0.24)).mul(select(course.y.greaterThan(-0.34), 1.35, 1));
        const lined = mix(mix(plinth, vec3(0.5), 0.35).mul(mix(1, tone, detail)), vec3(0.42, 0.4, 0.37), joint.mul(0.7));
        const clad = select(
          skirt.equal(uint(SKIRT.tile)), lined,
          select(skirt.equal(uint(SKIRT.stone)), hex(cfg.party.stone), select(skirt.equal(uint(SKIRT.brick)), mix(hex(cfg.party.brick), tint, 0.4), plinth)),
        );
        c.assign(mix(c, clad.mul(mix(vec3(1), grain, cfg.materials.strength)), gyeSpan(y, float(0), skirtTop, fw.y)));
      });

      // Los locales con letrero ocupan su tramo de la planta baja; el resto sigue siendo casa.
      const shopBay = uvec4(SHOP_TABLE.bay.none, 0, 0, 0).toVar();
      const shopHdr = uvec4(0, 0, 0, 0).toVar();
      const arcaded = has(flags, FLAG.arcade).toVar();
      If(h1.y.greaterThan(uint(0)).and(arcaded.not()).and(base.lessThan(sink.add(0.01))).and(y.lessThan(ceiling)).and(behind.not()), () => {
        shopHdr.assign(gyeShopTexel(h1.y));
        shopBay.assign(gyeShopBay(shopHdr, floor(u.add(data).div(float(shopHdr.z).mul(0.01)))));
      });
      If(shopBay.x.notEqual(uint(SHOP_TABLE.bay.none)), () => {
        shopFront(u.add(data), y.sub(sink), ceiling.sub(sink), data);
      }).ElseIf(arcaded.and(y.lessThan(ceiling)), () => {
        // De lejos el portal es plano: sus locales en sombra y las columnas delante.
        shopFront(u.add(data), y.sub(sink), ceiling.sub(sink), data);
        const column = gyeStripes(u.add(0.26), spacing, float(0.52), fw.x).toVar();
        shopCover.assign(vec4(mix(plinth, tint, step(plinthTop.add(sink), y)), column));
        sheltered.assign(mix(mix(0.42, 0.24, y.div(max(ceiling, 1))), 0.6, column));
      }).ElseIf(gridded, () => {
        const cell = texel(address.add(uint(RELIEF_TABLE.header)).add(uint(storey.mul(bays).add(bay)))).toVar();
        const kind = cell.y.shiftRight(uint(12)).toVar();
        const x0 = float(cell.x).mul(0.01).toVar();
        const y0 = float(cell.z.bitAnd(uint(255))).mul(0.02).toVar();
        const rect = vec4(x0, y0, x0.add(float(cell.y.bitAnd(uint(4095))).mul(0.01)), y0.add(float(cell.z.shiftRight(uint(8))).mul(0.02))).toVar();
        const rnd = float(cell.w.bitAnd(uint((1 << GUARD_BIT) - 1))).div(1 << GUARD_BIT).toVar();
        const guard = cell.w.shiftRight(uint(GUARD_BIT)).bitAnd(uint(1)).equal(uint(1)).toVar();
        const size = vec2(bayW, storeyH);
        const id = vec2(bay.add(seed.mul(311)), storey.add(rnd.mul(17)));
        const isLoggia = kind.equal(uint(OPENING.loggia)).toVar();
        arched.assign(h0.x.shiftRight(uint(ARCH_BIT)).bitAnd(uint(1)).equal(uint(1)).and(kind.equal(uint(OPENING.window)).or(kind.equal(uint(OPENING.entrance)))));
        // De lejos el balcón hundido es plano: su fondo se pinta en el hueco, a la sombra.
        const flat = isLoggia.and(behind.not()).and(gyeRect(p, rect, fw).greaterThan(0.5)).toVar();
        If(flat, () => {
          sheltered.assign(0.3);
        });
        If(kind.equal(uint(OPENING.parapetDoor)), () => {
          rect.y.assign(cfg.balcony.parapet);
        });
        If(behind.or(flat), () => {
          // La puerta del balcón, en el muro del fondo.
          const mid = bayW.mul(0.5);
          const half = min(rect.z.sub(rect.x).mul(0.5).sub(0.18), bayW.mul(0.36)).toVar();
          rect.assign(vec4(mid.sub(half), 0.04, mid.add(half), min(cfg.balcony.door, storeyH.sub(0.45))));
        });
        If(kind.equal(uint(OPENING.window)).or(kind.equal(uint(OPENING.door))).or(kind.equal(uint(OPENING.parapetDoor))).or(isLoggia.and(behind.or(flat))), () => {
          If(isLoggia.not(), () => {
            sunken(p, rect);
          });
          opening(p, rect, size, rnd, guard, id);
          If(has(flags, FLAG.frame).and(behind.not()).and(kind.equal(uint(OPENING.window))), () => {
            const w = cfg.frame.width;
            const ring = gyeRect(p, rect.add(vec4(-w, 0, w, w)), fw).mul(underArch(p, rect, w)).sub(gyeRect(p, rect, fw).mul(underArch(p, rect)));
            c.assign(mix(c, trim, clamp(ring, 0, 1)));
          });
          // La lluvia escurre por las dos puntas del antepecho.
          If(kind.equal(uint(OPENING.window)).and(p.y.lessThan(rect.y)), () => {
            const side = min(abs(p.x.sub(rect.x)), abs(p.x.sub(rect.z)));
            const run = exp(p.y.sub(rect.y).div(cfg.sill.stain[1])).mul(sub(1, smoothstep(0.02, 0.16, side.add(gyeFacNoise(vec2(u.mul(9), y.mul(1.5))).mul(0.09)))));
            c.mulAssign(sub(1, run.mul(cfg.sill.stain[0]).mul(wear.add(0.25))));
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
          sunken(p, rect);
          const slats = gyeStripes(p.y, float(0.11), float(0.05), fw.y);
          c.assign(mix(c, mix(vec3(0.03), vec3(0.34), slats), gyeRect(p, rect, fw)));
        }).ElseIf(kind.equal(uint(OPENING.entrance)), () => {
          sunken(p, rect);
          // Hoja de tableros: dos a lo ancho y tres a lo alto, con su bisel, y la chapa de la cerradura.
          const wide = rect.z.sub(rect.x);
          const at = p.sub(rect.xy).toVar();
          const size = vec2(wide.mul(0.5), rect.w.sub(rect.y).div(3)).toVar();
          const q = fract(at.div(size)).mul(size).toVar();
          const [m0, m1] = [0.085, 0.115];
          const outer = gyeRect(q, vec4(m0, m0, size.x.sub(m0), size.y.sub(m0)), fw).toVar();
          const bevel = outer.sub(gyeRect(q, vec4(m1, m1, size.x.sub(m1), size.y.sub(m1)), fw));
          const lightSide = select(q.y.div(size.y).add(q.x.div(size.x)).greaterThan(1), 0.55, 1.4);
          const knob = gyeRect(at, vec4(wide.sub(0.11), 0.95, wide.sub(0.05), 1.12), fw);
          const leaf = plinth.mul(0.75).mul(mix(1, lightSide, bevel)).mul(mix(1, 0.9, outer));
          const bars = gyeStripes(p.x, float(cfg.guards.step), float(0.025), fw.x).mul(select(guard, sub(1, vNear).mul(0.6), 0));
          c.assign(mix(c, mix(mix(leaf, vec3(0.45, 0.4, 0.28), knob), guardColor, bars), gyeRect(p, rect, fw).mul(underArch(p, rect))));
        }).ElseIf(kind.equal(uint(OPENING.garage)), () => {
          sunken(p, rect);
          const slats = gyeStripes(p.y, float(0.13), float(0.03), fw.y);
          const metal = mix(vec3(0.32, 0.32, 0.31), plinth.mul(0.75), step(0.5, rnd));
          c.assign(mix(c, metal.mul(sub(1, slats.mul(0.45))), gyeRect(p, rect, fw)));
        });
      }).ElseIf(y.lessThan(base).and(h1.y.greaterThan(uint(0))).and(arcaded.not()), () => {
        // Sin portal, los locales dan directo a la vereda.
        shopFront(u.add(data), y.sub(sink), base.sub(sink), data);
      });
      // Suciedad de la lluvia: baja desde el borde del techo y desde cada antepecho.
      const streak = gyeFacNoise(vec2(u.mul(5), y.mul(0.3))).toVar();
      const run = exp(top.sub(y).negate().div(2.4)).mul(0.26).toVar();
      run.addAssign(smoothstep(0.55, 0.95, gyeFacNoise(vec2(u.mul(0.35).add(seed.mul(91)), y.mul(0.22)))).mul(0.12));
      c.mulAssign(sub(1, run.mul(add(0.35, streak.mul(0.65))).mul(mix(0.55, 1.7, worn)).mul(sub(1, glass))));
    }).ElseIf(isPart(part, PART.shop), () => {
      shopFront(u, y.sub(sink), ceiling.sub(sink), u.sub(data));
      street.assign(mix(facing.shop[0], facing.shop[1], y.div(ceiling)));
    }).ElseIf(isPart(part, PART.floor), () => {
      c.assign(color(v.uFacPortalFloor));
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
      // De cerca la foto satelital es un borrón: queda su tono, y encima el agua empozada y los parches de la losa.
      const { slab, photo, stain, patch, reach } = cfg.flatRoof;
      const close = sub(1, smoothstep(reach[0], reach[1], camDist)).toVar();
      const seen = roofPhoto().toVar();
      const tone = new THREE.Color(slab);
      c.assign(mix(tint.mul(0.72), mix(seen, vec3(tone.r, tone.g, tone.b).mul(add(0.45, dot(seen, vec3(0.3, 0.59, 0.11)).mul(1.1))), close.mul(photo)), uRoofRect.w));
      const at2 = positionWorld.xz.add(seed.mul(91));
      const pools = smoothstep(0.48, 0.74, gyeFacNoise(at2.mul(0.31)).mul(0.65).add(gyeFacNoise(at2.mul(1.7)).mul(0.35)));
      const patches = smoothstep(0.6, 0.62, gyeFacNoise(floor(at2.mul(vec2(0.45, 0.7))).mul(3.7)));
      c.mulAssign(sub(1, pools.mul(stain).add(patches.mul(patch)).mul(close)).mul(v.uRoofShade.value as number));
    }).ElseIf(isPart(part, PART.zinc).or(isPart(part, PART.tile)), () => {
      // La foto satelital da el color de este techo; de cerca se le ven las ondas o las tejas.
      const { wave, course, pan } = cfg.sheet;
      const fine = sub(1, smoothstep(0.2, 0.6, max(fw.x, fw.y).div(wave))).toVar();
      const isTile = isPart(part, PART.tile).toVar();
      c.assign(mix(tint, roofPhoto(), uRoofRect.w.mul(mix(1, select(isTile, 0.4, 0.6), fine))));
      If(isTile, () => {
        const round = tsl.sin(u.mul((2 * Math.PI) / pan)).mul(0.16);
        const step2 = fract(y.div(course)).toVar();
        const lap = smoothstep(0, 0.16, step2).mul(0.35).add(0.65);
        const tone = add(0.86, gyeFacHash(vec2(floor(u.div(pan)), floor(y.div(course)))).x.mul(0.28));
        c.mulAssign(mix(1, add(1, round).mul(lap).mul(tone), fine));
      }).Else(() => {
        const ripple = tsl.sin(u.mul((2 * Math.PI) / wave)).mul(0.13);
        const lap = max(gyeStripes(u, float(0.88), float(0.02), fw.x), gyeStripes(y.add(gyeFacHash(vec2(floor(u.div(0.88)), 1)).x), float(2.4), float(0.03), fw.y));
        const rust = smoothstep(0.55, 0.9, gyeFacNoise(vec2(u.mul(0.9), y.mul(0.35)))).mul(0.45);
        c.assign(mix(c, vec3(0.24, 0.13, 0.07), rust.mul(fine)));
        c.mulAssign(mix(1, add(1, ripple).mul(sub(1, lap.mul(0.35))), fine));
      });
      c.mulAssign(v.uRoofShade.value as number);
    }).ElseIf(isPart(part, PART.ripple), () => {
      const edge = add(0.5, tsl.sin(u.mul((2 * Math.PI) / cfg.sheet.wave)).mul(0.42)).mul(cfg.sheet.ripple);
      alpha.assign(smoothstep(edge.sub(fw.x.mul(0.5)), edge.add(fw.x.mul(0.5)).add(1e-3), data).mul(vNear));
    }).ElseIf(isPart(part, PART.guard), () => {
      const { step: gap, bar, rail } = cfg.guards;
      alpha.assign(max(gyeStripes(u, float(gap), float(bar), fw.x), gyeStripes(data, float(rail), float(bar), fw.y)).mul(vNear));
    }).ElseIf(part.greaterThan(PART.iron - 0.5).and(part.lessThan(PART.patch - 0.5)), () => {
      const motif = part.sub(select(part.greaterThan(PART.ironGround - 0.5), PART.ironGround, PART.iron));
      alpha.assign(ironOf(motif, vec2(u, data), max(max(cellWidth.x, cellWidth.y), 1e-3)).mul(vNear));
    }).ElseIf(isPart(part, PART.bulb), () => {
      If(nightOn, () => {
        // Un farol (dato negativo) enciende siempre; la lámpara de una puerta, según la casa.
        lit.addAssign(lampColor.mul(portal3.y).mul(max(step(data, -0.5), step(gyeFacHash(vec2(vAddress, 3)).x, cfg.fittings.lamp.lit))));
      });
    }).ElseIf(part.greaterThan(PART.patch - 0.5), () => {
      const q = vec2(u, data).toVar();
      const shift = vAddress.mul(0.37);
      If(isPart(part, PART.patch), () => {
        // Remiendo de revoque: el borde sale con mordiscos.
        const edge = min(min(q.x, q.x.oneMinus()), min(q.y, q.y.oneMinus()));
        const bite = gyeFacNoise(q.mul(5).add(shift)).mul(0.6).add(gyeFacNoise(q.mul(16).add(shift)).mul(0.4));
        alpha.assign(smoothstep(0, max(cellWidth.x, cellWidth.y).mul(2).add(0.03), edge.mul(2.2).sub(bite.mul(0.5))).mul(vNear));
      }).Else(() => {
        // Chorreado: nace arriba y se pierde hacia abajo en hilos.
        const thread = gyeFacNoise(vec2(q.x.mul(7).add(shift), q.y.mul(1.3)));
        const wide = sub(1, abs(q.x.mul(2).sub(1)).pow(2));
        alpha.assign(smoothstep(0, 0.9, q.y.sub(thread.mul(0.65))).mul(wide).mul(0.8).mul(vNear));
      });
    }).ElseIf(isPart(part, PART.bars), () => {
      const top = data.sub(y).toVar();
      const rails = max(gyeSpan(top, float(0.08), float(0.13), fw.y), gyeSpan(top, float(1.05), float(1.1), fw.y));
      alpha.assign(max(gyeStripes(u, float(0.13), float(0.022), fw.x), rails).mul(vNear));
    }).ElseIf(isPart(part, PART.rail), () => {
      const b = cfg.balcony;
      const kind = h0.x.shiftRight(uint(10)).bitAnd(uint(3)).toVar();
      const top = gyeSpan(data, float(b.parapet - b.railTop), float(b.parapet), fw.y).toVar();
      const foot = gyeSpan(data, float(0.06), float(0.1), fw.y);
      If(kind.equal(uint(RAIL.balusters)), () => {
        // Balaustre torneado: más grueso al medio.
        const x = abs(fract(u.div(0.17)).sub(0.5)).mul(0.17);
        const half = add(0.028, tsl.sin(data.mul(Math.PI / b.parapet).mul(3)).abs().mul(0.026));
        const body = sub(1, smoothstep(half.sub(fw.x.mul(0.5)), half.add(fw.x.mul(0.5)), x));
        alpha.assign(max(body, max(step(data, 0.1), step(b.parapet - 0.11, data))));
      }).ElseIf(kind.equal(uint(RAIL.glass)), () => {
        alpha.assign(max(0.3, top));
      }).Else(() => {
        alpha.assign(max(gyeStripes(u, float(b.railStep), float(b.railBar), fw.x), max(top, foot)));
      });
      alpha.mulAssign(vNear);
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
      If(isPart(part, PART.block), () => {
        c.mulAssign(blocksOf(u, y, fw));
      });
    });

    If(shopAt.z.greaterThan(0), () => {
      drawShops();
      const seen = sub(1, shopCover.w).toVar();
      c.assign(mix(shopCover.rgb, c, seen));
      glass.mulAssign(seen);
      glow.mulAssign(seen);
      lit.mulAssign(seen);
      If(nightOn.and(isPart(part, PART.shop)), () => {
        lit.addAssign(c.mul(lampColor).mul(lampLight(vec3(data, y, depth), vec3(0, 0, -1), spacing, depth, ceiling, seed)));
      });
    });
    If(wallLike.not().and(isPart(part, PART.shop).not()), () => {
      c.mulAssign(mix(vec3(1), grain, cfg.materials.strength));
    });
    // Los ejes de la superficie salen de cómo cambian la posición y los metros de un píxel al otro.
    const [px, py] = [dFdx(positionWorld).toVar(), dFdy(positionWorld).toVar()];
    const det = at.dx.x.mul(at.dy.y).sub(at.dx.y.mul(at.dy.x)).toVar();
    const flip = select(det.lessThan(0), -1, 1);
    const across = px.mul(at.dy.y).sub(py.mul(at.dx.y)).mul(flip).toVar();
    const upward = py.mul(at.dx.x).sub(px.mul(at.dy.x)).mul(flip).toVar();
    const size = max(max(dot(across, across), dot(upward, upward)), 1e-20).inverseSqrt();
    const lift = bare.mul(cfg.materials.relief);
    const shaped = bumped(normal, across.mul(size), upward.mul(size), slope, lift).toVar();
    const roughness = mix(float(smooth), clamp(rough, 0.35, 1), bare);

    // Cielo que ve cada muro según lo que tiene enfrente, como en el resto de los edificios.
    const s = gyeSkyAt(positionWorld.xz.add(normal.xz.mul(uSkyFacade.x))).toVar();
    const d = uSkyFacade.x;
    const self = mul(0.5, sub(1, d.div(sqrt(d.mul(d).add(wallHeight.mul(wallHeight))))));
    const low = clamp(sub(1, sub(1, min(s.x.add(self), 1)).mul(uSkyFacade.y)), uSkyFacade.z, 1);
    const open = mix(low, 1, smoothstep(0, max(s.y.mul(uSkyFacade.w), 1), y));
    const upright = abs(normal.y).lessThan(0.5);
    const sky = select(upright.or(vSky.lessThan(0.95)), open, 1).mul(vSky).mul(sheltered);
    return { color: c, glass, lit, inside, glow, alpha, recess, above: max(y.sub(sink), 0), sky: sky.mul(mix(1, crevice, bare)), street, normal: shaped, roughness };
  };
}
