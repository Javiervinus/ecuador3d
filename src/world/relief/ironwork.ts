import type { ReliefConfig } from './compose';
import { IRON } from '../../formats/relief';

/** Dibujo de una reja: qué motivo lleva y cómo se reparte (config/game.json → relief.iron.styles). */
export type IronStyle = keyof ReliefConfig['iron']['styles'];
export type Motif = keyof typeof IRON;

/**
 * Una franja de una reja con un mismo motivo, de `v0` a `v1`. El shader dibuja el motivo por casillas:
 * `cols` × `rows` enteras, así nunca queda una cortada en el marco. `bars` va en metros, con `cols` barrotes.
 */
export interface IronField {
  motif: Motif | 'bars';
  v0: number;
  v1: number;
  cols: number;
  rows: number;
}

/** Reparte el dibujo de una reja de `width` × `height` m: el cuerpo y, si lo lleva, su franja de adorno. */
export function ironFields(style: IronStyle, width: number, height: number, cfg: ReliefConfig['iron']): IronField[] {
  const { body, band, at } = cfg.styles[style] as { body: string; band?: string; at?: number[] };
  const field = (motif: string, v0: number, v1: number, rows?: number): IronField => {
    const tile = motif === 'bars' ? cfg.gap : cfg.tiles[motif as Motif];
    return { motif: motif as Motif | 'bars', v0, v1, cols: Math.max(1, Math.round(width / tile)), rows: rows ?? Math.max(1, Math.round((v1 - v0) / tile)) };
  };
  const tall = band ? cfg.tiles[band as Motif] : 0;
  if (!band || height < tall * cfg.bandMin) return [field(body, 0, height)];
  const out: IronField[] = [];
  let from = 0;
  // Una franja a cada altura pedida (0 a 1), si cabe entera.
  for (const share of at ?? [1]) {
    const v0 = Math.max(from, Math.min(height - tall, share * height - tall / 2));
    if (v0 + tall > height + 1e-6) continue;
    if (v0 - from > 0.02) out.push(field(body, from, v0));
    out.push(field(band, v0, v0 + tall, 1));
    from = v0 + tall;
  }
  if (height - from > 0.02) out.push(field(body, from, height));
  return out;
}
