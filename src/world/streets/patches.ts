import type pavement from '../../../config/pavement.json';
import { PATCH, PATCH_CODE } from '../../formats/streets';

type Sizes = Pick<(typeof pavement)['streets']['patches'], 'halfLength' | 'halfWidth'>;

/** Un remiendo del asfalto: centro y medio tamaño, a lo largo y a lo ancho de la calle (m). */
export type Patch = [at: number, side: number, halfLength: number, halfWidth: number];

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
