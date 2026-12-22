import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { SHOP_TABLE, packShopMix } from '../world/buildingFormat';

type FacadeConfig = GameConfig['buildings']['facade'];
type ShopConfig = FacadeConfig['shops'];

const palette = (list: string[]): THREE.Color[] => list.map((hex) => new THREE.Color(hex));
const GRAY = new THREE.Color(1, 1, 1);
const luma = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const mean = (list: THREE.Color[]): THREE.Color =>
  list.reduce((sum, c) => sum.add(c), new THREE.Color(0, 0, 0)).multiplyScalar(1 / Math.max(list.length, 1));

/** Filas y columnas de cada letra de la fuente de los letreros (config → shops.font). */
const GLYPH_ROWS = 5;
const GLYPH_COLUMNS = 5;
/** Columnas de cada letra en el letrero: las de la letra y una de espacio. */
const GLYPH_CELL = GLYPH_COLUMNS + 1;

/** Cómo es el frente de un local abierto y qué se ve adentro (config → shops.kinds[*].interior). */
const SHOP_INTERIOR: Record<string, number> = { shelves: 0, counter: 1, desk: 2 };

/**
 * Letras de la fuente de los letreros, en el orden de sus índices (el de config → shops.font): los
 * letreros con nombre de cada chunk los guardan así (ver buildingWorker.ts).
 */
export function signLetters(shops: ShopConfig): string[] {
  return Object.keys(shops.font);
}

/** Letras de los letreros ya armadas (una sola textura para todos los materiales de edificios). */
const signTexts = new WeakMap<object, { texture: THREE.DataTexture; mean: number; rows: number[][] }>();

/**
 * Fuente y palabras genéricas de los letreros (config → shops.font y shops.kinds[*].words) en una
 * textura de enteros: en la fila 0, cada letra de la fuente como máscara de 5×5 bits (bit fila·5 +
 * columna, fila 0 arriba); en la fila 1 + k, la palabra k: su largo y el índice de cada letra (las
 * de cada tipo de local, seguidas). Además, cuánto del letrero cubren las letras en promedio (lo que
 * se ve de lejos) y, por tipo, su primera fila y cuántas palabras tiene.
 */
function signText(shops: ShopConfig): { texture: THREE.DataTexture; mean: number; rows: number[][] } {
  const cached = signTexts.get(shops);
  if (cached) return cached;
  const font = shops.font as Record<string, string[]>;
  const letters = signLetters(shops);
  const words = shops.kinds.flatMap((kind) => kind.words);
  const empty = shops.kinds.find((kind) => kind.words.length === 0);
  if (empty) throw new Error(`shops.kinds["${empty.id}"].words en config/game.json no tiene palabras`);
  const width = Math.max(letters.length, 1 + Math.max(...words.map((w) => [...w].length)));
  const data = new Uint32Array(width * (1 + words.length));
  const bits = letters.map((ch, i) => {
    const rows = font[ch];
    if (rows.length !== GLYPH_ROWS || rows.some((r) => r.length !== GLYPH_COLUMNS)) {
      throw new Error(`Letra "${ch}" de shops.font en config/game.json: debe ser de ${GLYPH_COLUMNS}×${GLYPH_ROWS}`);
    }
    let mask = 0;
    let on = 0;
    rows.forEach((row, r) => {
      for (let c = 0; c < GLYPH_COLUMNS; c++) {
        if (row[c] !== '.') {
          mask |= 1 << (r * GLYPH_COLUMNS + c);
          on++;
        }
      }
    });
    data[i] = mask >>> 0;
    return on;
  });
  let covered = 0;
  let cells = 0;
  words.forEach((word, k) => {
    const row = (1 + k) * width;
    const chars = [...word];
    data[row] = chars.length;
    chars.forEach((ch, j) => {
      const index = letters.indexOf(ch);
      if (index < 0) throw new Error(`La palabra "${word}" de shops.kinds usa "${ch}", que no está en shops.font`);
      data[row + 1 + j] = index;
      covered += bits[index];
      cells += GLYPH_CELL * GLYPH_ROWS;
    });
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
  const result = { texture, mean: covered / Math.max(cells, 1), rows };
  signTexts.set(shops, result);
  return result;
}

/** Tabla de locales vacía (1 texel en cero): la de los chunks sin locales. */
let emptyTable: THREE.DataTexture | null = null;

/**
 * Tabla de locales de un chunk (formato en buildingFormat.ts → SHOP_TABLE) como textura de enteros;
 * sin datos, la tabla vacía compartida (no se libera).
 */
export function shopTableTexture(data: Uint16Array | null | undefined): THREE.DataTexture {
  if (!data || data.length === 0) {
    if (!emptyTable) emptyTable = shopTableTexture(new Uint16Array(SHOP_TABLE.width * 4));
    return emptyTable;
  }
  const rows = data.length / (4 * SHOP_TABLE.width);
  // En 32 bits: los shaders de three.js solo leen como enteros las texturas de ese tamaño.
  const texture = new THREE.DataTexture(Uint32Array.from(data), SHOP_TABLE.width, rows, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** ¿Es la tabla vacía compartida? (esa no se libera con el chunk). */
export function isSharedShopTable(texture: THREE.Texture): boolean {
  return texture === emptyTable;
}

/** Índice de cada tipo de local de config → shops.kinds (por su id). */
export function shopKindIndex(shops: ShopConfig): Map<string, number> {
  if (shops.kinds.length >= 1 << SHOP_TABLE.kindBits) {
    throw new Error(`config/game.json → shops.kinds: a lo más ${(1 << SHOP_TABLE.kindBits) - 1} tipos`);
  }
  return new Map(shops.kinds.map((kind, k) => [kind.id, k]));
}

/** Tamaños de las listas del kit de fachadas (el dibujo elige en ellas por índice). */
export interface FacadeCounts {
  kinds: number;
  interiorCounter: number;
  interiorDesk: number;
  frames: number;
  walls: number;
  floors: number;
  curtains: number;
  goods: number;
  glyphRows: number;
  glyphColumns: number;
  glyphCell: number;
}

/** Valores del kit de fachadas (config/game.json → buildings.facade); el dibujo está en shading/facades.ts. */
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
  // Letreros: la paleta de cada tipo, seguidas; por tipo, dónde empieza la suya y sus palabras.
  const signs = s.kinds.flatMap((kind) => palette(kind.signs));
  let firstSign = 0;
  const kindSigns = s.kinds.map((kind, k) => {
    if (kind.signs.length === 0) throw new Error(`shops.kinds["${kind.id}"].signs en config/game.json está vacío`);
    const v = new THREE.Vector4(firstSign, kind.signs.length, text.rows[k][0], text.rows[k][1]);
    firstSign += kind.signs.length;
    return v;
  });
  const interior = (kind: ShopConfig['kinds'][number]): number => {
    const code = SHOP_INTERIOR[kind.interior];
    if (code === undefined) throw new Error(`shops.kinds["${kind.id}"].interior en config/game.json: "${kind.interior}"`);
    return code;
  };
  const kinds = shopKindIndex(s);
  const fallback = s.fallback.kinds.map((id) => {
    const k = kinds.get(id);
    if (k === undefined) throw new Error(`config/game.json → shops.fallback.kinds: no hay un tipo "${id}"`);
    return k;
  });
  const goods = palette(s.goods.colors).map((col) => col.lerp(GRAY.clone().multiplyScalar(luma(col)), s.goods.muted));
  const counts: FacadeCounts = {
    kinds: s.kinds.length,
    interiorCounter: SHOP_INTERIOR.counter,
    interiorDesk: SHOP_INTERIOR.desk,
    frames: w.frameColors.length,
    walls: r.walls.length,
    floors: r.floors.length,
    curtains: c.colors.length,
    goods: s.goods.colors.length,
    glyphRows: GLYPH_ROWS,
    glyphColumns: GLYPH_COLUMNS,
    glyphCell: GLYPH_CELL,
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
    uFacShop2: { value: new THREE.Vector4(s.pillar, s.rib, s.textShare, s.textHeight) },
    uFacShop3: { value: new THREE.Vector4(s.letter, s.signGlow, s.glow, s.depth) },
    uFacShopWidth: { value: new THREE.Vector2(s.width[0], s.width[1]) },
    uFacText: { value: text.texture },
    uFacTextLook: { value: new THREE.Vector2(text.mean, s.letterStretch) },
    uFacShutter: { value: new THREE.Color(s.shutter) },
    uFacCounter: { value: new THREE.Vector2(s.interiors.counter.height, s.interiors.desk.height) },
    uFacCounterColor: { value: new THREE.Color(s.interiors.counter.color) },
    uFacDeskColor: { value: new THREE.Color(s.interiors.desk.color) },
    uShopSigns: { value: signs },
    uShopSignsMean: { value: mean(signs) },
    uShopKind: { value: kindSigns },
    uShopHours: { value: s.kinds.map((kind) => new THREE.Vector4(kind.open[0], kind.open[1], kind.close[0], kind.close[1])) },
    uShopLook: { value: s.kinds.map((kind) => new THREE.Vector4(kind.openFront, interior(kind), kind.allDay, kind.signLit)) },
    uShopLight: {
      value: s.kinds.map((kind) => {
        const light = new THREE.Color(kind.light);
        return new THREE.Vector4(light.r, light.g, light.b, kind.signLate);
      }),
    },
    uFacShopGoods: { value: new THREE.Vector4(s.goods.shelf, s.goods.width, s.goods.fill, s.goods.tubes) },
    uFacGoodsRun: { value: s.goods.run },
    uFacGoodsShape: { value: s.goods.shape },
    uFacGoods: { value: goods },
    uFacGoodsMean: { value: mean(goods) },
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
