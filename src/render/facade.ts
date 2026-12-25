import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import letterMetrics from '../../config/letters.json';
import { SHOP_TABLE, packShopMix } from '../formats/buildings';
import { sendTextureOnce } from './three/sendOnce';
import { type ShopKit, shopKit } from './shopKit';

type FacadeConfig = GameConfig['buildings']['facade'];
type ShopConfig = FacadeConfig['shops'];

const palette = (list: string[]): THREE.Color[] => list.map((hex) => new THREE.Color(hex));
const mean = (list: THREE.Color[]): THREE.Color =>
  list.reduce((sum, c) => sum.add(c), new THREE.Color(0, 0, 0)).multiplyScalar(1 / Math.max(list.length, 1));

/** Los anchos de las letras se guardan en centésimas de su alto (caben en un byte). */
const LETTER_UNIT = 100;

/**
 * Letras de los letreros, en el orden de sus índices (el de config → shops.lettering): los letreros con
 * nombre de cada chunk los guardan así (ver buildingWorker.ts).
 */
export function signLetters(shops: ShopConfig): string[] {
  return [...shops.lettering.letters];
}

/** Ancho de cada letra en las dos tipografías (ver pipeline/textures/build_letters.py). */
const advances = letterMetrics.advances.map((face) => face.map((w) => Math.round(w * LETTER_UNIT)));
const widthOf = (glyphs: number[], face: number): number => glyphs.reduce((sum, g) => sum + (advances[face][g] ?? 0), 0);

/** Letras de los letreros ya armadas (una sola textura para todos los materiales de edificios). */
const signTexts = new WeakMap<object, { texture: THREE.DataTexture; rows: number[][] }>();

/**
 * Letras y palabras genéricas de los letreros (config → shops.kinds[*].words) en una textura de enteros:
 * en la fila 0, el ancho de cada letra (un byte por tipografía); en la fila 1 + k, la palabra k: su largo
 * con su ancho en cada tipografía (12 bits cada uno desde el bit 8) y el índice de cada letra. Además,
 * por tipo de local, su primera fila y cuántas palabras tiene.
 */
function signText(shops: ShopConfig): { texture: THREE.DataTexture; rows: number[][] } {
  const cached = signTexts.get(shops);
  if (cached) return cached;
  const letters = signLetters(shops);
  if (advances.some((face) => face.length !== letters.length)) {
    throw new Error('config/letters.json no corresponde a shops.lettering.letters: correr pipeline/textures/build_letters.py');
  }
  const words = shops.kinds.flatMap((kind) => kind.words);
  const empty = shops.kinds.find((kind) => kind.words.length === 0);
  if (empty) throw new Error(`config/buildings.json → facade.shops.kinds["${empty.id}"].words no tiene palabras`);
  const long = words.find((word) => [...word].length > shops.lettering.longest);
  if (long) throw new Error(`La palabra "${long}" de shops.kinds pasa de shops.lettering.longest letras`);
  const width = Math.max(letters.length, 1 + Math.max(...words.map((w) => [...w].length)));
  const data = new Uint32Array(width * (1 + words.length));
  letters.forEach((_, i) => (data[i] = advances[0][i] | (advances[1][i] << 8)));
  words.forEach((word, k) => {
    const row = (1 + k) * width;
    const glyphs = [...word].map((ch) => {
      const index = letters.indexOf(ch);
      if (index < 0) throw new Error(`La palabra "${word}" de shops.kinds usa "${ch}", que no está en shops.lettering`);
      return index;
    });
    data[row] = (glyphs.length | (widthOf(glyphs, 0) << 8) | (widthOf(glyphs, 1) << 20)) >>> 0;
    data.set(glyphs, row + 1);
  });
  let first = 1;
  const rows = shops.kinds.map((kind) => {
    const range = [first, kind.words.length];
    first += kind.words.length;
    return range;
  });
  const texture = new THREE.DataTexture(data, width, 1 + words.length, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const result = { texture, rows };
  signTexts.set(shops, result);
  return result;
}

/** El atlas de letras: distancias al borde, no colores. */
function letterAtlas(shops: ShopConfig): THREE.Texture {
  const texture = new THREE.TextureLoader().load(new URL(shops.lettering.atlas, document.baseURI).href);
  texture.colorSpace = THREE.NoColorSpace;
  texture.flipY = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return texture;
}

/**
 * Anota en cada crujía con nombre cuánto mide su letrero en cada tipografía: en la textura cada valor
 * tiene 32 bits y la tabla usa 16 (ver SHOP_TABLE), así que va en la mitad libre de `z` y `w`.
 */
function measureSigns(table: Uint32Array): void {
  const { full, bay, glyphs: perTexel } = SHOP_TABLE;
  // Las cabeceras van seguidas desde el texel 1; después, las crujías de la primera que tiene.
  let end = table.length / 4;
  for (let r = 1; r < end; r++) {
    const first = table[r * 4];
    if (!first) continue;
    end = Math.min(end, first);
    const count = table[r * 4 + 1] & (full - 1);
    for (let b = first; b < first + count; b++) {
      if (table[b * 4] < bay.named) continue;
      const glyphs = Array.from({ length: table[b * 4 + 2] }, (_, i) => {
        const pair = table[(table[b * 4 + 1] + Math.floor(i / perTexel)) * 4 + ((i % perTexel) >> 1)];
        return i & 1 ? pair >> 8 : pair & 255;
      });
      table[b * 4 + 2] |= widthOf(glyphs, 0) << 16;
      table[b * 4 + 3] |= widthOf(glyphs, 1) << 16;
    }
  }
}

/** Tabla de locales vacía (1 texel en cero): la de los chunks sin locales. */
let emptyTable: THREE.DataTexture | null = null;

/**
 * Tabla de locales de un chunk (formato en formats/buildings.ts → SHOP_TABLE) como textura de enteros;
 * sin datos, la tabla vacía compartida (no se libera).
 */
export function shopTableTexture(data: Uint16Array | null | undefined): THREE.DataTexture {
  if (!data || data.length === 0) {
    if (!emptyTable) emptyTable = shopTableTexture(new Uint16Array(SHOP_TABLE.width * 4));
    return emptyTable;
  }
  const rows = data.length / (4 * SHOP_TABLE.width);
  // En 32 bits: los shaders de three.js solo leen como enteros las texturas de ese tamaño.
  const table = Uint32Array.from(data);
  measureSigns(table);
  const texture = new THREE.DataTexture(table, SHOP_TABLE.width, rows, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  return texture;
}

/** Lo que ocupa una tabla de locales en la tarjeta (bytes): su copia se suelta al subirla. */
export function shopTableBytes(texture: THREE.Texture): number {
  const { width, height } = texture.image as { width: number; height: number };
  return width * height * 16;
}

/** ¿Es la tabla vacía compartida? (esa no se libera con el chunk). */
export function isSharedShopTable(texture: THREE.Texture): boolean {
  return texture === emptyTable;
}

/** Índice de cada tipo de local de config → shops.kinds (por su id). */
export function shopKindIndex(shops: ShopConfig): Map<string, number> {
  if (shops.kinds.length >= 1 << SHOP_TABLE.kindBits) {
    throw new Error(`config/buildings.json → facade.shops.kinds: a lo más ${(1 << SHOP_TABLE.kindBits) - 1} tipos`);
  }
  return new Map(shops.kinds.map((kind, k) => [kind.id, k]));
}

/** Tamaños de las listas del kit de fachadas (el dibujo elige en ellas por índice). */
export interface FacadeCounts {
  kinds: number;
  frames: number;
  walls: number;
  floors: number;
  curtains: number;
  shutters: number;
  /** Dónde empieza cada lista de colores en la textura de los locales. */
  colorsAt: ShopKit;
  /** Colores de letra sobre un letrero oscuro y sobre uno claro. */
  inkDark: number;
  inkLight: number;
  /** Medidas del atlas de letras (px). */
  letters: { cell: number[]; pad: number; base: number; rows: number; columns: number; cap: number; spread: number; unit: number };
  /** Letras del letrero más largo. */
  longestSign: number;
}

/** Valores del kit de fachadas (config/buildings.json → facade); el dibujo está en shading/facades.ts. */
export function facadeValues(cfg: FacadeConfig) {
  const w = cfg.windows;
  const r = cfg.rooms;
  const c = cfg.curtains;
  const s = cfg.shops;
  const a = cfg.ac;
  const g = cfg.grime;
  const b = cfg.bars;
  const cw = cfg.curtainWall;
  const pt = cfg.portales;
  const text = signText(s);
  const kit = shopKit(s);
  // Peso de cada tipo de letrero, sumado a los anteriores.
  const { board, box, lona, wall, awning } = s.signs.types;
  const weights = [board, box, lona, wall, awning];
  const signShares = weights.map((_, i) => weights.slice(0, i + 1).reduce((a, w) => a + w, 0) / weights.reduce((a, w) => a + w, 0));
  // Letreros: la paleta de cada tipo, seguidas; por tipo, dónde empieza la suya y sus palabras.
  const signs = s.kinds.flatMap((kind) => palette(kind.signs));
  let firstSign = 0;
  const kindSigns = s.kinds.map((kind, k) => {
    if (kind.signs.length === 0) throw new Error(`config/buildings.json → facade.shops.kinds["${kind.id}"].signs está vacío`);
    const v = new THREE.Vector4(firstSign, kind.signs.length, text.rows[k][0], text.rows[k][1]);
    firstSign += kind.signs.length;
    return v;
  });
  const kinds = shopKindIndex(s);
  const shut = (id: string): number => (s.interiors.layouts as Record<string, { shut: number }>)[id]?.shut ?? 0;
  const fallback = s.fallback.kinds.map((id) => {
    const k = kinds.get(id);
    if (k === undefined) throw new Error(`config/buildings.json → facade.shops.fallback.kinds: no hay un tipo "${id}"`);
    return k;
  });
  const counts: FacadeCounts = {
    kinds: s.kinds.length,
    frames: w.frameColors.length,
    walls: r.walls.length,
    floors: r.floors.length,
    curtains: c.colors.length,
    shutters: s.shutters.length,
    inkDark: s.signs.onDark.length,
    inkLight: s.signs.onLight.length,
    colorsAt: kit,
    letters: { ...letterMetrics, columns: s.lettering.columns, cap: s.lettering.capPixels, spread: s.lettering.spread, unit: LETTER_UNIT },
    longestSign: s.lettering.longest,
  };
  /** Tipos de los locales genéricos de un edificio sin tabla (empacados como en la cabecera). */
  const shopFallback = packShopMix(fallback[0], fallback[1] ?? fallback[0], s.fallback.share);
  const values = {
    uFacWin: { value: new THREE.Vector4(w.width, w.height, w.sill, w.frame) },
    uFacWin2: { value: new THREE.Vector4(w.mullionMinWidth, w.ledge, w.slabBand, w.slabShade) },
    uFacWin3: { value: new THREE.Vector3(w.missing, w.door[0], w.door[1]) },
    uFacFrames: { value: palette(w.frameColors) },
    uFacDoor: { value: new THREE.Color(w.doorColor) },
    uFacRoom: { value: new THREE.Vector4(r.depth[0], r.depth[1], r.daylight, r.backShade) },
    uFacRoomWalls: { value: palette(r.walls) },
    uFacRoomFloors: { value: palette(r.floors) },
    uFacRoomCeiling: { value: new THREE.Color(r.ceiling) },
    uFacCurtain: { value: new THREE.Vector4(c.probability, c.cover[0], c.cover[1], c.glow) },
    uFacCurtains: { value: palette(c.colors) },
    uFacShop: { value: new THREE.Vector4(s.height, s.signHeight, s.shutterBox, s.vacant) },
    uFacShop2: { value: new THREE.Vector3(s.pillar, s.rib, s.minFront) },
    uFacShop3: { value: new THREE.Vector2(s.signGlow, s.glow) },
    uFacShopWidth: { value: new THREE.Vector2(s.width[0], s.width[1]) },
    uFacText: { value: text.texture },
    uSignAtlas: { value: letterAtlas(s) },
    uSignInk: { value: new THREE.Vector2(letterMetrics.ink[0], letterMetrics.ink[1]) },
    uSignTypes: { value: new THREE.Vector4(...signShares.slice(0, 4)) },
    uSignGlow: { value: new THREE.Vector2(s.signs.glow.board, s.signs.glow.box) },
    uSignText: { value: new THREE.Vector4(s.signs.painted, s.signs.height, s.signs.fit, s.signs.squeeze) },
    uSignExtras: { value: new THREE.Vector2(s.signs.strip, s.signs.outline) },
    uFacShutter: { value: new THREE.Color(s.shutter) },
    uFacRoll: { value: new THREE.Vector4(s.roll.probability, s.roll.drop[0], s.roll.drop[1], s.roll.open) },
    uFacShop4: { value: new THREE.Vector4(s.lanfor.joint, s.lanfor.dirt, s.interiorFade[0], s.interiorFade[1]) },
    uShopKit: { value: kit.texture },
    uShopTubes: { value: new THREE.Vector2(s.tubes.every, s.tubes.width) },
    uShopSignsMean: { value: mean(signs) },
    uShopKind: { value: kindSigns },
    uShopHours: { value: s.kinds.map((kind) => new THREE.Vector4(kind.open[0], kind.open[1], kind.close[0], kind.close[1])) },
    uShopLook: { value: s.kinds.map((kind) => new THREE.Vector4(kind.openFront, shut(kind.id), kind.allDay, kind.signLit)) },
    uShopLight: {
      value: s.kinds.map((kind) => {
        const light = new THREE.Color(kind.light);
        return new THREE.Vector4(light.r, light.g, light.b, kind.signLate);
      }),
    },
    uFacAC: { value: new THREE.Vector4(a.probability, a.width, a.height, a.shadow) },
    uFacACFan: { value: a.fan },
    uFacACColor: { value: new THREE.Color(a.color) },
    uFacGrime: { value: new THREE.Vector4(g.streaks, g.streakLength, g.top, g.topLength) },
    uFacGrimeScale: { value: g.scale },
    uFacBars: { value: new THREE.Vector4(b.probability, b.spacing, b.width, b.floors) },
    uFacBarColor: { value: new THREE.Color(b.color) },
    uFacGlass: { value: new THREE.Vector4(cw.mullion, cw.mullionWidth, cw.spandrel, cw.interior) },
    uFacGlassRoom: { value: cw.roomBays },
    uFacGlassFrame: { value: new THREE.Color(cw.frame) },
    uFacSpandrel: { value: new THREE.Color(cw.spandrelColor) },
    uFacPortal: { value: new THREE.Vector4(pt.height, pt.beam, pt.column, pt.depth) },
    uFacPortal2: { value: new THREE.Vector4(pt.bay[0], pt.bay[1], pt.ceilingDrop, pt.tile) },
    uFacPortal3: { value: new THREE.Vector4(pt.shade, pt.lamp.glow, pt.lamp.radius, pt.plinthShade) },
    uFacPortalFloor: { value: new THREE.Color(pt.floor) },
    uFacPortalCeiling: { value: new THREE.Color(pt.ceiling) },
    uFacPortalLamp: { value: new THREE.Color(pt.lamp.color) },
    uFacPortalLight: { value: new THREE.Vector3(pt.lamp.light, pt.lamp.bounce, pt.lamp.lit) },
    uFacLod: {
      value: new THREE.Vector4(cfg.interiorFade[0], cfg.interiorFade[1], cfg.interiorGrazing[0], cfg.interiorGrazing[1]),
    },
    uFacDetail: { value: new THREE.Vector2(cfg.detailFade[0], cfg.detailFade[1]) },
  };
  return { values, counts, shopFallback };
}
