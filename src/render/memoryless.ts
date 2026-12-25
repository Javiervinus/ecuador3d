/** config/game.json → render.phoneCard.memoryless */
export interface Memoryless {
  /** Las versiones de Safari que fallan: desde `from` y hasta antes de `before`. */
  avoidIn: { from: string; before: string };
}

/** Compara dos versiones parte por parte: «27.10» va después de «27.9». */
function compare(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let k = 0; k < Math.max(left.length, right.length); k++) {
    const gap = (left[k] ?? 0) - (right[k] ?? 0);
    if (gap) return gap;
  }
  return 0;
}

/**
 * El motor de Safari en una de esas versiones: también Chrome y Firefox en un iPhone, y la página abierta dentro de
 * otra app. Los que no dicen qué Safari llevan cuentan como que sí.
 */
export function inSafari(userAgent: string, { from, before }: Memoryless['avoidIn']): boolean {
  if (!userAgent.includes('AppleWebKit/') || /Chrome\/|Chromium\//.test(userAgent)) return false;
  const version = /Version\/([\d.]+)/.exec(userAgent)?.[1];
  return !version || (compare(version, from) >= 0 && compare(version, before) < 0);
}

/**
 * Una imagen que solo sirve mientras se dibuja puede quedarse dentro de la gráfica, sin sitio en la memoria del
 * aparato (`TRANSIENT_ATTACHMENT`): así van las muestras del suavizado (canvasSamples.ts, y three.js por su cuenta).
 * Safari 27.1 y los 27 que siguen pierden la tarjeta entera si, con una pasada sobre esas imágenes a medio armar, se
 * envía cualquier otro trabajo, aunque vaya vacío (bugs.webkit.org 329089, github.com/pixijs/pixijs/pull/12348): la
 * ciudad se detenía al entrar, sin aviso previo y con motivo `unknown`. Está arreglado en Safari 28.
 *
 * Ahí el navegador pasa por uno que no tiene esas imágenes: cuesta su memoria (unos 45 MB en un teléfono) y se ve igual.
 */
export function avoidMemoryless({ avoidIn }: Memoryless): void {
  const world = globalThis as { GPUTextureUsage?: object };
  if (!world.GPUTextureUsage || !inSafari(navigator.userAgent, avoidIn)) return;
  world.GPUTextureUsage = Object.create(world.GPUTextureUsage, { TRANSIENT_ATTACHMENT: { value: undefined } }) as object;
}
