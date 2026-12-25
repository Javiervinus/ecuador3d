import type { GameConfig } from '../core/types';

/**
 * Contrato entre quien compone las fachadas con volumen (worker) y el shader que las pinta. Cada muro
 * se decide una sola vez, en `world/relief/compose.ts`, y queda escrito en una tabla: la geometría saca de ahí sus
 * piezas y el shader lee la misma tabla, así que una ventana está en el mismo lugar para los dos, y un
 * edificio lejano (sus muros lisos con la misma tabla) se ve igual que el que tiene volumen.
 */

export type ReliefConfig = GameConfig['buildings']['relief'];

/** Dibujo de una reja: qué motivo lleva y cómo se reparte (config/buildings.json → relief.iron.styles). */
export type IronStyle = keyof ReliefConfig['iron']['styles'];

/** Qué es la superficie de un vértice (canal alfa de aTint). */
export const PART = {
  /** Muro: lo pinta la tabla (vanos, bandas, pilastras). */
  wall: 0,
  /** Losa plana, con la foto satelital. */
  roof: 1,
  /** Pieza de un solo color: losas, columnas, alféizares, cornisas. */
  solid: 2,
  /** Locales al fondo del portal. */
  shop: 3,
  floor: 4,
  ceiling: 5,
  /** Fondo de un balcón hundido: muro con su puerta de vidrio. */
  loggia: 6,
  /** Baranda: lo que no es barrote se recorta. */
  rail: 7,
  ac: 8,
  /** Muro que tapa una foto: desaparece cuando la foto está puesta. */
  photo: 9,
  /** Columna del portal: de un solo color, alumbrada de noche por sus lámparas. */
  column: 10,
  /** Techo de zinc o de teja: u a lo largo del alero, v cuesta arriba. */
  zinc: 11,
  tile: 12,
  /** Canto del zinc en el alero, recortado con su onda. */
  ripple: 13,
  /** Reja de una cerca: u = metros a lo largo, v = alto sobre el terreno, dato = alto total; lo que no es barrote se recorta. */
  bars: 14,
  /** Reja de una ventana. */
  guard: 15,
  /** Bloque de cemento y piedra a la vista, en piezas sueltas (muros de contención, pisos a medio hacer): u y v en metros. */
  block: 16,
  rubble: 17,
  /** Desde aquí, un motivo de reja o de celosía (IRON): u y dato van en casillas del dibujo. */
  iron: 20,
  /** Lo mismo, con el pie en el terreno (cercas). */
  ironGround: 30,
  /** Mancha de borde irregular sobre el muro (remiendo o chorreado): u y dato van de 0 a 1. */
  patch: 40,
  drip: 41,
  /** Vidrio del farol de una puerta: algunos quedan prendidos de noche. */
  bulb: 42,
} as const;

/** Se suma a la pieza que solo se ve por delante: ese vértice lleva hacia dónde mira (ángulo / π) en lugar del cielo, que ve entero. */
export const ONE_SIDED = 128;

/** Motivos que se dibujan por casillas. `block`: bloque calado (celosía); lo demás es hierro. */
export const IRON = { lattice: 0, rings: 1, arches: 2, scrolls: 3, grid: 4, mesh: 5, block: 6 } as const;

/** De qué es el zócalo de un muro (2 bits desde FLAG.skirt). */
export const SKIRT = { paint: 0, tile: 1, stone: 2, brick: 3 } as const;

/**
 * Tipo de vano de una celda (un piso de una crujía). `parapetDoor`: la puerta de un balcón que sale y
 * tiene pretil macizo; `shop`: ahí hay un local, que se pinta por su cuenta.
 */
/** Valores por farol de fachada (relief/compose.ts → lanternLight). */
export const LANTERN_STRIDE = 9;

export const OPENING = { none: 0, window: 1, door: 2, loggia: 3, vent: 4, entrance: 5, parapetDoor: 6, garage: 7, shop: 8 } as const;

/** Dónde va el aire acondicionado de una celda. */
export const AC_AT = { none: 0, below: 1, left: 2, right: 3 } as const;

/** Acabado de un muro (3 bits desde FLAG.finish). `cement`: enlucido sin pintar; `sheet`: plancha de zinc. */
export const FINISH = { plaster: 0, grooves: 1, tile: 2, block: 3, brick: 4, cement: 5, stone: 6, sheet: 7 } as const;

/** Tipo de ventana y de baranda de un muro (2 bits cada uno, desde el 8 y el 10 del primer valor de su cabecera). */
export const PANE = { sliding: 0, fixed: 1, louvre: 2, wood: 3 } as const;
export const RAIL = { solid: 0, bars: 1, balusters: 2, glass: 3 } as const;

export const FLAG = {
  arcade: 1,
  /** Banda de otro color en cada losa. */
  band: 2,
  /** Pilastra entre crujías. */
  fin: 4,
  frame: 8,
  /** La planta baja va retirada bajo el piso de arriba, sin columnas. */
  jut: 16,
  /** Zócalo pintado. */
  base: 32,
  /** Bit donde empieza el material del zócalo (SKIRT). */
  skirt: 6,
  /** Bit donde empieza el acabado. */
  finish: 8,
  /** Bit donde empieza lo gastado de la pintura (0 a 31). */
  wear: 11,
} as const;

/** Bit del primer valor de la cabecera: ventanas y puerta de calle terminan en arco. */
export const ARCH_BIT = 12;

/** Bit de cell.w que dice que el vano lleva reja. */
export const GUARD_BIT = 13;

/**
 * Tabla de un tramo (RGBA16UI, `width` texels de ancho). Un muro son `header` texels y después una
 * celda por crujía y piso (piso a piso, desde abajo):
 * 0: margen antes de la primera crujía (cm) | PANE << 8 | RAIL << 10 | arco << ARCH_BIT, crujías | pisos << 8, ancho de crujía (cm), alto de piso (cm)
 * 1: altura del primer piso (cm sobre el pie del edificio), registro de locales, azar, FLAG
 * 2: color de los remates (sRGB, dos bytes por canal: rg, b + r del zócalo, gb del zócalo), alto del muro (cm)
 * 3: portal: altura del cielo raso (cm; sin portal, la de los locales con letrero), fondo (cm), entre columnas (cm);
 *    y alto del zócalo (cm). El fondo y las columnas usan CORNER.shift bits; encima, cuánto empieza y termina antes el
 *    muro de los locales en las esquinas (CORNER.step m)
 * Celda: x del vano en la crujía (cm), ancho (cm) | OPENING << 12, piso→antepecho (2 cm) | alto (2 cm) << 8,
 * azar (GUARD_BIT bits) | reja << GUARD_BIT | AC_AT << 14.
 */
export const RELIEF_TABLE = { width: 256, header: 4 } as const;
export const CORNER = { shift: 10, step: 0.1 } as const;

/**
 * aFacade = (u a lo largo del muro, v sobre el pie del edificio, dato de la pieza, dirección del muro en
 * la tabla: un entero, exacto en un float32 que llega sin interpolar). El dato es, en un muro, su
 * perímetro acumulado (la u de los locales); en el portal, el fondo (m desde la calle); en los locales del
 * fondo, la u del muro; en una baranda, el alto sobre el piso; en una reja, su alto total.
 */

/** aRelief: cuánto se corre el vértice cuando el relieve está completo, en metros / RELIEF_REACH; w = cielo que ve (o ver ONE_SIDED). */
export const RELIEF_REACH = 8;

/** Valores por tanda de edificios lisos en ReliefResult.shells. */
export const SHELL_STRIDE = 3;
