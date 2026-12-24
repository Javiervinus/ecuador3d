import type pavement from '../../../config/pavement.json';

type Sizes = Pick<(typeof pavement)['streets']['patches'], 'halfLength' | 'halfWidth'>;

/** Un remiendo del asfalto: centro y medio tamaño, a lo largo y a lo ancho de la calle (m). */
export type Patch = [at: number, side: number, halfLength: number, halfWidth: number];

/**
 * Un remiendo entra en un número, que el worker de calles guarda en los texeles que toca y el shader lee sin
 * mezclarlo con los de al lado: con él y la posición en la calle sale el rectángulo exacto. (La distancia a su borde,
 * guardada cada `texel` metros, le comía las esquinas.) Son cuatro medidas por pasos:
 *
 *   dónde va a lo largo (metros enteros dentro de `period`), medio largo, medio ancho, y a qué lado del eje
 *
 * `period` es roads.raster.period (config/game.json), que es lo que el shader sabe de la posición a lo largo: el
 * remiendo más largo, con `margin` a cada lado y medio texel más, tiene que caber.
 */
export const PATCH = { period: 8, lengths: 8, widths: 4, sides: 16, sideStep: 0.8, margin: 0.95 } as const;
/** El medio float es exacto en pasos de 1/1024 entre −2 y 2: caben 4096. */
export const PATCH_CODE = { steps: 1024, from: -2 } as const;

const clampTo = (levels: number, k: number): number => Math.min(levels - 1, Math.max(0, Math.round(k)));
const level = (value: number, levels: number, [lo, hi]: number[]): number => clampTo(levels, ((value - lo) / (hi - lo)) * (levels - 1));
const sideLevel = (side: number): number => clampTo(PATCH.sides, side / PATCH.sideStep + (PATCH.sides - 1) / 2);

/** El mismo remiendo, corrido a las medidas que caben en el número. */
export function snapPatch([at, side, hl, hw]: Patch, sizes: Sizes): Patch {
  const nth = (k: number, levels: number, [lo, hi]: number[]): number => lo + ((hi - lo) * k) / (levels - 1);
  return [
    Math.round(at),
    (sideLevel(side) - (PATCH.sides - 1) / 2) * PATCH.sideStep,
    nth(level(hl, PATCH.lengths, sizes.halfLength), PATCH.lengths, sizes.halfLength),
    nth(level(hw, PATCH.widths, sizes.halfWidth), PATCH.widths, sizes.halfWidth),
  ];
}

export function packPatch(at: number, side: number, hl: number, hw: number, sizes: Sizes): number {
  const phase = ((at % PATCH.period) + PATCH.period) % PATCH.period;
  const code = phase + PATCH.period * (level(hl, PATCH.lengths, sizes.halfLength) + PATCH.lengths * (level(hw, PATCH.widths, sizes.halfWidth) + PATCH.widths * sideLevel(side)));
  return code / PATCH_CODE.steps + PATCH_CODE.from;
}
