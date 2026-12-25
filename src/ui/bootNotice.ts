import game from '../../config/game.json';
import retry from '../../config/retry.json';
import { bootGuard, type Trace } from '../core/bootGuard';
import { onFailure } from '../core/failures';
import './bootNotice.css';

const cfg = game.bootGuard;
const labels: Record<string, string> = cfg.stages;
const nameOf = (stage: string): string => labels[stage] ?? stage;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

const activeProfiles = (): string => document.documentElement.dataset.profiles ?? '';
const isLight = (): boolean => activeProfiles().split(' ').includes('light');

/** «se cerró en "gente" a los 4 s» */
function where(verb: string, trace: Trace): string {
  return `${verb} en "${nameOf(trace.stage)}" ${trace.settled ? 'después de' : 'a los'} ${trace.seconds} s`;
}

/** Lo técnico de un intento: su versión, por dónde iba, con qué se dibujaba, sus perfiles y el motivo. */
function technical(trace: Trace): string {
  const tab = trace.sameTab === undefined ? '' : trace.sameTab ? 'la página volvió sola' : 'era otra pestaña';
  return [trace.version && `versión ${trace.version}`, tab, trace.doing, trace.memory, trace.card, trace.renderer, trace.browser, trace.profiles, trace.reason].filter(Boolean).join(' · ');
}

interface Action {
  label: string;
  run: () => void;
}

const openLight = (label: string): Action => ({ label, run: () => bootGuard.reopen('light') });
const openNormal: Action = { label: 'Probar en calidad normal', run: () => bootGuard.reopen('normal') };

/** Pantalla completa con lo que pasó y qué se puede hacer. Queda la primera: lo que falle después es consecuencia. */
function showNotice(title: string, text: string, trace: string[], actions: Action[]): void {
  if (document.querySelector('.boot-notice')) return;
  const notice = node('section', 'boot-notice');
  notice.tabIndex = -1;
  const card = node('div', 'bn-card');
  const heading = node('h1', '', title);
  heading.id = 'boot-notice-title';
  notice.setAttribute('aria-labelledby', heading.id);
  const message = node('div', 'bn-message');
  message.setAttribute('role', 'alert');
  const buttons = node('div', 'bn-buttons');
  for (const [k, action] of actions.entries()) {
    const button = node('button', k ? 'bn-other' : 'bn-main', action.label);
    button.type = 'button';
    button.addEventListener('click', action.run);
    buttons.append(button);
  }
  card.append(message, buttons, ...trace.filter(Boolean).map((line) => node('p', 'bn-trace', line)));
  notice.append(card);
  // Las teclas del juego no le quitan Espacio ni Enter a los botones.
  notice.addEventListener('keydown', (e) => e.stopPropagation());
  for (const other of document.body.children) if (other instanceof HTMLElement) other.inert = true;
  if (document.pointerLockElement) document.exitPointerLock();
  document.body.append(notice);
  // El texto entra con el aviso ya en la página: así lo leen los lectores de pantalla.
  message.append(heading, node('p', '', text));
  notice.focus();
}

/** El juego se cerró varias veces seguidas: no se carga hasta que alguien lo pida. */
export function showBlocked(): void {
  const last = bootGuard.last;
  showNotice(
    'El juego se cerró solo',
    'Pasó varias veces seguidas. Casi siempre es porque a este equipo no le alcanza la memoria. El modo liviano usa menos.',
    last ? [`Último intento: ${where('se cerró', last)}`, technical(last)] : [],
    [openLight('Probar otra vez en modo liviano'), openNormal],
  );
}

/**
 * Se perdió la tarjeta gráfica: lo que ya se subió no se puede recuperar (render/three/sendOnce.ts), así que hay que abrir la
 * página otra vez. La primera vez lo hace sola; si vuelve a pasar, decide la persona.
 */
export function showGraphicsLost(reason: string): void {
  const end = bootGuard.stop(reason, true);
  if (bootGuard.startOver()) return;
  showNotice(
    'El juego se detuvo',
    'El navegador dejó de dibujar la ciudad. Puede pasar cuando falta memoria. Ábrelo otra vez para seguir donde estabas.',
    [where('Se detuvo', end), technical(end)],
    [openLight('Abrir en modo liviano'), openNormal],
  );
}

/** Se abrió en otra pestaña, y esta soltó la tarjeta gráfica (core/oneCity.ts). */
export function showElsewhere(): void {
  bootGuard.rest();
  const { title, text, button } = game.oneCity.elsewhere;
  showNotice(title, text, [], [{ label: button, run: () => bootGuard.resumeHere() }]);
}

/** El arranque falló. Al recargar o salir también se cortan las descargas: se espera a ver si la página sigue ahí. */
export function startFailed(err: unknown): void {
  window.setTimeout(() => showStartError(err), cfg.errorDelayMs);
}

/** No es una caída, así que no cuenta: se ofrece repetir igual. */
function showStartError(err: unknown): void {
  if (bootGuard.startingOver || document.querySelector('.boot-notice')) return;
  const end = bootGuard.stop(err instanceof Error ? err.message : String(err), false);
  const retry: Action = { label: 'Probar otra vez', run: () => location.reload() };
  const graphics = end.stage === 'renderer';
  showNotice(
    graphics ? 'No se pudieron iniciar los gráficos' : 'No se pudo abrir la ciudad',
    graphics
      ? 'Este navegador no pudo usar WebGPU ni WebGL 2. Cierra otras pestañas o actualiza el navegador, y prueba otra vez.'
      : 'Algo falló al cargar. Revisa tu conexión y prueba otra vez.',
    [where('Falló', end), technical(end)],
    [retry, isLight() ? openNormal : openLight('Probar en modo liviano')],
  );
}

/** Si la página se volvió a abrir sola, la pantalla de carga dice por qué. */
export function showReopened(): void {
  const line = document.getElementById('loading-note');
  if (line && bootGuard.reopened) line.textContent = isLight() ? cfg.reopened.light : cfg.reopened.normal;
}

/** Si el intento anterior se cerró solo, una línea para leerla en voz alta. Se va sola o con la X. */
export function showPrevious(): void {
  const { previous } = bootGuard;
  if (!previous) return;
  const line = node('aside', 'boot-trace');
  line.setAttribute('role', 'status');
  const text = node('div', '');
  const now = [bootGuard.renderer, activeProfiles()].filter(Boolean).join(' · ');
  text.append(
    node('p', '', `Intento anterior: ${where('se cerró', previous)}${isLight() ? ' · modo liviano' : ''}`),
    node('small', '', [technical(previous) && `antes: ${technical(previous)}`, now && `ahora: ${now}`].filter(Boolean).join(' — ')),
  );
  const close = node('button', '', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Cerrar este aviso');
  close.addEventListener('click', () => line.remove());
  line.append(text, close);
  document.body.append(line);
  window.setTimeout(() => line.remove(), cfg.traceSeconds * 1000);
}

/** Falta algo sin lo que se puede jugar: se dice una vez, y recargar queda a gusto de la persona. */
function showMissing(reason: Error): void {
  console.error('[retry]', reason.message);
  if (document.querySelector('.boot-notice, .boot-trace.missing')) return;
  const { text, button } = retry.missing;
  const line = node('aside', 'boot-trace missing');
  const message = node('div', '');
  message.setAttribute('role', 'status');
  const again = node('button', 'bt-again', button);
  again.type = 'button';
  again.addEventListener('click', () => location.reload());
  const close = node('button', '', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Cerrar este aviso');
  close.addEventListener('click', () => line.remove());
  line.append(message, again, close);
  document.body.append(line);
  message.append(node('p', '', text));
}

onFailure({ startFailed, missing: showMissing });

// Lo que falla antes de que main() empiece (config, módulos) no pasa por su catch.
const early = (e: ErrorEvent): void => startFailed(e.error ?? e.message);
window.addEventListener('error', early);
export const startCovered = (): void => window.removeEventListener('error', early);
