import * as THREE from 'three/webgpu';
import type { GameConfig, ShopBand, ShopLayout, ShopShape } from '../core/types';

type ShopConfig = GameConfig['buildings']['facade']['shops'];

/**
 * Lo que hay dentro de cada tipo de local (config/buildings.json → facade.shops.interiors) en una textura de
 * floats que lee el dibujo (shading/shops.ts). Un tipo ocupa `kind` texels: `head` de datos generales,
 * `walls` franjas de pared y `layers` planos (muebles, colgantes), cada uno de `band` texels. Después
 * van las paletas y las siluetas (`rows` texels cada una), a las que las franjas apuntan por su
 * dirección.
 */
export const SHOP_KIT = { width: 64, head: 5, band: 10, walls: 3, layers: 4, rows: 32 } as const;
const KIND_TEXELS = SHOP_KIT.head + SHOP_KIT.band * (SHOP_KIT.walls + SHOP_KIT.layers);

/** Texels que caben: hasta aquí un float de 16 bits guarda exacta una dirección par. */
const ADDRESSES = 4096;

/** Medida que no llega nunca: una franja de pared que el tipo no usa. */
const NEVER = 99;

const rgb = (hex: string): THREE.Color => new THREE.Color(hex);

/** El perfil (de abajo hacia arriba) en `rows` filas; donde no hay nada, -1: así el borde no se ve. */
function profile(widths: number[] | undefined, sharp: boolean): number[] {
  return Array.from({ length: SHOP_KIT.rows }, (_, row) => {
    if (!widths) return -1;
    const at = (row / (SHOP_KIT.rows - 1)) * (widths.length - 1);
    const low = Math.min(Math.floor(at), Math.max(widths.length - 2, 0));
    const high = Math.min(low + 1, widths.length - 1);
    const value = sharp
      ? widths[Math.min(Math.floor((row / SHOP_KIT.rows) * widths.length), widths.length - 1)]
      : widths[low] + (widths[high] - widths[low]) * (at - low);
    return value > 0 ? value : -1;
  });
}

class KitWriter {
  readonly data: number[] = [];
  private readonly blocks = new Map<string, number>();

  get next(): number {
    return this.data.length / 4;
  }

  /** Dirección de un bloque de texels que varias franjas pueden compartir. */
  block(key: string, texels: () => number[][]): number {
    let at = this.blocks.get(key);
    if (at === undefined) {
      // Direcciones pares: un float de 16 bits las guarda exactas hasta ADDRESSES.
      if (this.next % 2) this.data.push(0, 0, 0, 0);
      at = this.next;
      this.blocks.set(key, at);
      for (const texel of texels()) this.data.push(...texel);
    }
    return at;
  }
}

function lookup<T>(list: Record<string, T>, name: string, what: string): T {
  const found = list[name];
  if (!found) throw new Error(`config/buildings.json → facade.shops.interiors.${what}: no hay "${name}"`);
  return found;
}

/** La textura y dónde empiezan en ella las listas de colores que no son de un tipo de local. */
export interface ShopKit {
  texture: THREE.DataTexture;
  shutters: number;
  signs: number;
  inkDark: number;
  inkLight: number;
}

export function shopKit(shops: ShopConfig): ShopKit {
  const { shapes, palettes, layouts } = shops.interiors as unknown as {
    shapes: Record<string, ShopShape>;
    palettes: Record<string, string[]>;
    layouts: Record<string, ShopLayout>;
  };
  const kit = new KitWriter();
  kit.data.length = shops.kinds.length * KIND_TEXELS * 4;
  kit.data.fill(0);

  const profiles = new Map(
    Object.entries(shapes).map(([name, s]) => {
      const sides = [s.body, s.hole, s.accent, s.accentHole].map((side) => profile(side, s.sharp ?? false));
      return [name, Array.from({ length: SHOP_KIT.rows }, (_, row) => sides.map((side) => side[row]))] as const;
    }),
  );
  /** Parte de su caja que cubre cada tono de una silueta. */
  const covered = (name: string, k: 0 | 2): number =>
    profiles.get(name)!.reduce((sum, row) => sum + Math.max(row[k], 0) - Math.max(row[k + 1], 0), 0) / SHOP_KIT.rows;

  const band = (b: ShopBand): number[][] => {
    for (const name of b.shapes) lookup(shapes, name, 'shapes');
    const colors = lookup(palettes, b.palette, 'palettes').map(rgb);
    const shapeAt = kit.block(`shapes ${b.shapes.join()}`, () => b.shapes.flatMap((name) => profiles.get(name)!));
    const paletteAt = kit.block(`palette ${b.palette}`, () => colors.map((c) => [c.r, c.g, c.b, 0]));
    const cell = [b.cell[0] || NEVER, b.cell[1]];
    const accent = rgb(b.accent ?? '#ffffff').multiplyScalar(b.accentGlow ?? 1);
    const back = rgb(b.back ?? '#000000');
    const backAlpha = b.back ? (b.backAlpha ?? 1) : 0;
    const edge = rgb(b.edge ?? b.back ?? '#ffffff');
    const fill = b.fill ?? 1;
    // De lejos se ve el promedio de la franja: color y cuánto tapa.
    const box = fill * Math.min(b.width[0] - b.width[1] / 2, 1) * (b.height[0] - b.height[1] / 2);
    const share = (k: 0 | 2): number => (box * b.shapes.reduce((sum, name) => sum + covered(name, k), 0)) / b.shapes.length;
    const [body, extra] = [share(0), share(2)];
    const mean = new THREE.Color(0, 0, 0);
    for (const c of colors) mean.add(c);
    mean.multiplyScalar(((b.glow ?? 1) * body) / colors.length).add(accent.clone().multiplyScalar(extra));
    const alpha = Math.min(body + extra, 1);
    mean.multiplyScalar(alpha / Math.max(body + extra, 1e-3)).add(back.clone().multiplyScalar(backAlpha * (1 - alpha)));
    const meanAlpha = alpha + backAlpha * (1 - alpha);
    mean.multiplyScalar(1 / Math.max(meanAlpha, 1e-3));
    const [from, to] = b.across ?? [0, 1];
    return [
      [b.y[0], b.y[1], cell[0], cell[1]],
      [b.width[0], b.width[1], b.height[0], b.height[1]],
      [shapeAt, b.shapes.length, fill, b.hang ?? 0],
      [paletteAt, colors.length, b.glow ?? 1, b.own ?? 0],
      [accent.r, accent.g, accent.b, b.shelf ?? 0],
      [back.r, back.g, back.b, backAlpha],
      [edge.r, edge.g, edge.b, b.top ?? 0],
      [b.z ?? b.sides ?? 0, b.chance ?? 1, from, b.size ? -b.size : to - from],
      [mean.r, mean.g, mean.b, meanAlpha],
      [b.run ?? 1, b.frame ?? NEVER * NEVER, b.shade ?? 0, 0],
    ];
  };

  shops.kinds.forEach(({ id }, k) => {
    const layout = lookup(layouts, id, 'layouts');
    const { wall, layers } = layout;
    if (wall.length < 1 || wall.length > SHOP_KIT.walls || layers.length > SHOP_KIT.layers) {
      throw new Error(`config/buildings.json → facade.shops.interiors.layouts.${id}: de 1 a ${SHOP_KIT.walls} franjas y hasta ${SHOP_KIT.layers} planos`);
    }
    const [a, b, floor, frame] = [layout.walls[0], layout.walls[1], layout.floor, layout.frame].map(rgb);
    const texels = [
      [a.r, a.g, a.b, layout.tubes],
      [b.r, b.g, b.b, layers.length],
      [floor.r, floor.g, floor.b, layout.light],
      [wall[1]?.y[0] ?? NEVER, wall[2]?.y[0] ?? NEVER, layout.depth, layout.shut],
      [frame.r, frame.g, frame.b, layout.mullion],
    ];
    const at = k * KIND_TEXELS;
    const put = (texel: number, values: number[][]): void => values.flat().forEach((v, i) => (kit.data[(at + texel) * 4 + i] = v));
    put(0, texels);
    wall.forEach((w, i) => put(SHOP_KIT.head + i * SHOP_KIT.band, band(w)));
    // De adelante hacia atrás: cada plano tapa a los que siguen.
    [...layers].sort((p, q) => (p.z ?? 0) - (q.z ?? 0)).forEach((l, i) => put(SHOP_KIT.head + (SHOP_KIT.walls + i) * SHOP_KIT.band, band(l)));
  });

  // Un shader admite pocas listas de uniformes (12 en WebGPU): estas van aquí.
  const list = (key: string, colors: string[]): number => kit.block(key, () => colors.map(rgb).map((c) => [c.r, c.g, c.b, 0]));
  const lists = {
    shutters: list('shutters', shops.shutters),
    signs: list('signs', shops.kinds.flatMap((kind) => kind.signs)),
    inkDark: list('ink dark', shops.signs.onDark),
    inkLight: list('ink light', shops.signs.onLight),
  };

  const height = Math.ceil(kit.next / SHOP_KIT.width);
  if (kit.next > ADDRESSES) throw new Error(`config/buildings.json → facade.shops.interiors: ocupa ${kit.next} texels y caben ${ADDRESSES}`);
  const data = new Uint16Array(height * SHOP_KIT.width * 4);
  kit.data.forEach((value, i) => (data[i] = THREE.DataUtils.toHalfFloat(value)));
  // 16 bits por canal: se lee en la mitad de tiempo que con 32.
  const texture = new THREE.DataTexture(data, SHOP_KIT.width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, ...lists };
}

export const SHOP_KIND_TEXELS = KIND_TEXELS;
