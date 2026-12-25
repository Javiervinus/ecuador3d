import cfg from '../../config/meter.json';
import type { RouteResult } from './route';

/** Lo que queda de una corrida para compararla con otra: cuadros por segundo y el 5 % más lento de cada tramo. */
export interface PastRun {
  at: number;
  variant: string;
  legs: [fps: number, low: number][];
}

const { storageKey, keep } = cfg.route;

/** Las últimas corridas en este teléfono, de la más nueva a la más vieja. Sin almacenamiento, ninguna. */
export function pastRuns(): PastRun[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(saved) ? (saved as PastRun[]).filter(({ legs }) => legs?.length === cfg.route.legs.length) : [];
  } catch {
    return [];
  }
}

export function saveRun(variant: string, { legs }: RouteResult): void {
  const run: PastRun = { at: Date.now(), variant, legs: legs.map(({ fps, low }) => [Math.round(fps), Math.round(low)]) };
  try {
    localStorage.setItem(storageKey, JSON.stringify([run, ...pastRuns()].slice(0, keep)));
  } catch {
    // Modo privado o sin espacio: queda la captura.
  }
}
