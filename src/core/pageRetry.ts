import cfg from '../../config/retry.json';
import { arrives, forgetReloads, reopen, replaced, tellWaiting, wait } from './retry';

/**
 * Va dentro de index.html, antes que todo lo demás (server/pageRetry.ts): si el archivo principal del juego o sus
 * estilos no llegan, no hay otro código que pueda avisar. Los vuelve a pedir unas cuantas veces y, cuando ya
 * responden, recarga la página: el navegador recuerda un módulo que falló y no lo baja de nuevo (Safari y versiones
 * de Chrome y Firefox de antes de 2026). Si no llegan nunca, lo dice y ofrece un botón.
 */

const STYLE = `
.page-retry{position:fixed;inset:0;z-index:50;display:grid;overflow:auto;box-sizing:border-box;padding:calc(24px + env(safe-area-inset-top,0px)) 20px calc(24px + env(safe-area-inset-bottom,0px));background:linear-gradient(160deg,#0c1f2a,#07131a);color:#f4f8fb;font:500 16px/1.5 Archivo,system-ui,sans-serif}
.page-retry div{width:100%;max-width:420px;margin:auto}
.page-retry h1{margin:0 0 12px;font-weight:800;font-size:26px;line-height:1.15}
.page-retry p{margin:0}
.page-retry button{display:block;width:100%;min-height:48px;margin:24px 0 20px;border:0;border-radius:10px;background:#58b7e8;color:#07131a;font:700 15px/1.25 Archivo,system-ui,sans-serif;cursor:pointer}
.page-retry button:focus-visible{outline:3px solid #fff;outline-offset:2px}
.page-retry small{font-size:12px;opacity:.72;overflow-wrap:anywhere}`;

const missing = new Set<string>();
let screen: HTMLElement | null = null;

/** Pantalla completa con sus propios estilos, que los del juego pueden ser justo lo que no llegó. */
function cover(...content: HTMLElement[]): void {
  if (!screen) {
    screen = document.createElement('section');
    screen.className = 'page-retry';
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    for (const other of document.body.children) if (other instanceof HTMLElement) other.inert = true;
    document.body.append(screen);
  }
  const card = document.createElement('div');
  screen.replaceChildren(card);
  card.append(...content);
}

function node(tag: string, text: string): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function giveUp(): void {
  const { title, text, button, trace } = cfg.failed;
  const retry = node('button', button);
  retry.onclick = () => {
    forgetReloads();
    location.reload();
  };
  const message = document.createElement('div');
  message.setAttribute('role', 'alert');
  cover(message, retry, node('small', trace + [...missing].map((url) => url.slice(url.lastIndexOf('/') + 1)).join(', ')));
  // El texto entra con el aviso ya en la página: así lo leen los lectores de pantalla.
  message.append(node('h1', title), node('p', text));
  retry.focus();
}

async function recover(): Promise<void> {
  if (document.readyState === 'loading') await new Promise((ready) => document.addEventListener('DOMContentLoaded', ready, { once: true }));
  const loading = document.getElementById('loading');
  if (loading && getComputedStyle(loading).position === 'fixed') tellWaiting();
  else cover(node('p', cfg.waiting));
  for (const seconds of cfg.waitSeconds) {
    await wait(seconds);
    const files = [...missing];
    const there = await Promise.all(files.map(arrives));
    if (!there.every(Boolean) && !(await Promise.all(files.map(replaced))).some(Boolean)) continue;
    if (reopen()) return;
    break;
  }
  giveUp();
}

window.addEventListener(
  'error',
  ({ target }) => {
    const url = target instanceof HTMLScriptElement ? target.src : target instanceof HTMLLinkElement && target.rel === 'stylesheet' ? target.href : '';
    // Los tipos de letra vienen de otro sitio y el juego se ve bien sin ellos.
    if (!url.startsWith(`${location.origin}/`)) return;
    missing.add(url);
    if (missing.size === 1) void recover();
  },
  // Estos avisos no suben por la página: solo se ven bajando.
  true,
);
