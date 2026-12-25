import cfg from '../../config/retry.json';
import { takeAhead } from './ahead';

/**
 * Volver a pedir lo que no llegó. Segundos después de publicar, un archivo del juego puede responder 404, y una
 * página abierta desde antes pide nombres con hash que ya no existen. Lo usan el guion de index.html
 * (core/pageRetry.ts, para el archivo principal), los workers (core/steadyWorker.ts) y los datos de la entrada.
 */

export const wait = (seconds: number): Promise<void> => new Promise((done) => setTimeout(done, seconds * 1000));

/**
 * ¿Ya se puede bajar? Se pregunta sin pasar por la caché del navegador, donde pudo quedar el 404, y lo que llega
 * queda guardado ahí para quien lo pide después.
 */
export async function arrives(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { cache: 'reload' });
    // Hay servidores que responden la portada en lugar de un 404.
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) return false;
    await res.arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

/** ¿El sitio ya sirve otra versión, que no usa este archivo? Entonces ese nombre no va a volver. */
export async function replaced(url: string): Promise<boolean> {
  try {
    const res = await fetch(location.pathname, { cache: 'reload' });
    return res.ok && !(await res.text()).includes(url.slice(url.lastIndexOf('/') + 1));
  } catch {
    return false;
  }
}

/** ¿Se publicó otra versión desde que se abrió esta página? */
export async function outdated(): Promise<boolean> {
  const main = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  return !!main && replaced(main.src);
}

/** Recarga la página sola, `reloads` veces como mucho hasta que se logre entrar; `false` si ya no puede. */
export function reopen(): boolean {
  try {
    const used = Number(sessionStorage.getItem(cfg.storageKey)) || 0;
    if (used >= cfg.reloads) return false;
    sessionStorage.setItem(cfg.storageKey, String(used + 1));
    // Sin dónde contarlas podría quedarse recargando para siempre.
    if (sessionStorage.getItem(cfg.storageKey) !== String(used + 1)) return false;
  } catch {
    return false;
  }
  location.reload();
  return true;
}

/** Se logró entrar, o alguien pidió probar otra vez: la cuenta de recargas empieza de nuevo. */
export function forgetReloads(): void {
  try {
    sessionStorage.removeItem(cfg.storageKey);
  } catch {
    // Sin almacenamiento no hay cuenta.
  }
}

/** En la pantalla de carga, por qué no avanza; la borra el siguiente paso que termine. */
export function tellWaiting(): void {
  // Los pasos del mapa también bajan estos archivos, desde Node.
  const label = globalThis.document?.getElementById('loading-label');
  if (label) label.textContent = cfg.waiting;
}

/** Lo que hace falta para entrar: si falla se repite, y al agotarse sigue el error del último intento. */
export async function again<T>(job: () => Promise<T>): Promise<T> {
  for (const seconds of cfg.dataWaitSeconds) {
    try {
      return await job();
    } catch (err) {
      console.warn('[retry]', err);
      tellWaiting();
      await wait(seconds);
    }
  }
  return job();
}

/** `fetch` de un archivo que hace falta para entrar, con sus reintentos. */
export const insist = (url: string | URL): Promise<Response> =>
  again(async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res;
  });

/** Lo mismo, o el que ya se bajó (ver core/ahead.ts). */
export async function download(url: string | URL): Promise<Response> {
  const early = await takeAhead(String(url));
  return early ? new Response(early) : insist(url);
}
