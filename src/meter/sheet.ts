import cfg from '../../config/meter.json';
import game from '../../config/game.json';
import renderConfig from '../../config/render.json';
import { browser, type Trace } from '../core/bootGuard';
import type { Report, Stretch, Way } from '../core/meterReport';
import type { Compared } from './counts';
import type { PastRun } from './past';
import type { Coincidence, LegResult, RouteResult, Sharpness } from './route';
import type { SampleCost } from './samples';
import { nextVariant, variantAt } from './variants';
import { verdict } from './verdict';

export interface Sheet {
  /** Llegó cada cuánto deja dibujar la pantalla (ms). */
  screen(interval: number): void;
  /** Llegó cuánto cuesta suavizar los bordes; `null` si este navegador no deja medirlo. */
  samples(costs: SampleCost[] | null): void;
}

interface Content {
  /** Este intento; `null` si no alcanzó a entrar. */
  now: Report | null;
  light: boolean;
  renderer: string;
  /** El intento anterior, si se cerró solo. */
  before: Trace | null;
  compared: Compared | null;
  /** Lo que dio la prueba que camina sola, cómo se midió y las anteriores. */
  walked: (RouteResult & { variant: string; past: PastRun[] }) | null;
  close: () => void;
  /** Empezar a medir de cero; `null` si ya no hay juego. */
  again: (() => void) | null;
}

const WAYS: Record<Way, [row: string, doing: string]> = { walk: ['A pie', 'a pie'], drive: ['Manejando', 'manejando'], fly: ['Volando', 'volando'] };
const UNKNOWN = 'no disponible';
/** Ritmos de pantalla que existen: los tiempos de Safari vienen redondeados a 1 ms. */
const SCREENS = [30, 40, 48, 60, 80, 90, 120, 144];

const number = (value: number, digits = 0): string => value.toLocaleString('es-EC', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const length = (ms: number): string => (ms >= 1000 ? `${number(ms / 1000, 1)} s` : `${number(ms)} ms`);
const time = (seconds: number): string => {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
};
const signed = (value: number): string => `${value > 0 ? '+' : value < 0 ? '−' : ''}${number(Math.abs(value), 1)}`;

function node(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}

/** La versión publicada (server/gameVersion.ts) o, si no la dice, el archivo principal del juego: su nombre cambia con cada una. */
function version(): string {
  const named = document.querySelector<HTMLMetaElement>('meta[name="version"]')?.content;
  if (named) return named;
  const main = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  return /index-([\w-]+)\.js/.exec(main)?.[1] ?? 'en desarrollo';
}

const quality = (r: Report): string =>
  `nivel ${r.level} de ${r.levels}${r.level === 1 ? ' (el más alto)' : ''}, ${r.yielded ? `cedió ${r.yielded} de ${r.steps} pasos` : 'no cedió nada'}`;
const resolution = (r: Report): string => `${r.size.join('×')} (×${number(r.pixelRatio, r.pixelRatio % 1 ? 2 : 0)} de ×${number(devicePixelRatio, devicePixelRatio % 1 ? 2 : 0)})`;
const memory = (r: Report): string => `${number(r.megabytes)} MB o más, ${number(r.programs)} programas`;

function table(className: string, head: string[], rows: string[][]): HTMLElement {
  const line = (cell: string, cells: string[]): HTMLElement => node('tr', '', ...cells.map((text) => node(cell, '', text)));
  return node('table', className, node('thead', '', line('th', head)), node('tbody', '', ...rows.map((cells) => line('td', cells))));
}

/** Los tres números que se leen primero, y cómo fue cambiando el ritmo. */
function headline({ all, trail }: Report): HTMLElement[] {
  const big = (value: string, text: string): HTMLElement => node('div', '', node('strong', '', value), node('span', '', text));
  const bars = node('div', 'ms-trail');
  for (const fps of trail) {
    const bar = node('i', '');
    bar.style.height = `${Math.min(100, (fps / renderConfig.frameCap.maxFps) * 100)}%`;
    bars.append(bar);
  }
  return [
    node('div', 'ms-big', big(number(all.fps), 'cuadros por segundo'), big(number(all.low), 'en el 5 % más lento'), big(length(all.longest), all.longestAt < 1 ? 'el cuadro más largo, recién entrado' : `el cuadro más largo, a los ${time(all.longestAt)} de entrar`)),
    node('div', 'ms-pace', bars, node('small', '', `Cuadros por segundo cada ${cfg.trailSeconds} s; arriba, ${renderConfig.frameCap.maxFps}`)),
  ];
}

function ways(report: Report): HTMLElement {
  const cells = (s: Stretch | undefined): string[] => (s ? [time(s.seconds), number(s.fps), number(s.low), length(s.longest)] : ['–', '–', '–', '–']);
  return table('ms-table', ['', 'Tiempo', 'Cuadros/s', '5 % lento', 'Más largo'], (Object.keys(WAYS) as Way[]).map((way) => [WAYS[way][0], ...cells(report.ways[way])]));
}

/** Hasta dónde llegó el intento que se cerró. */
function died(before: Trace, restarts: number): HTMLElement {
  const { meter } = before;
  const stages: Record<string, string> = game.bootGuard.stages;
  const doing = meter ? `, ${WAYS[meter.now][1]}` : '';
  const lines = [`El intento anterior se cerró a los ${time(before.seconds)}${doing}, en la etapa «${stages[before.stage] ?? before.stage}»${before.profiles.split(' ').includes('light') ? ', en modo liviano' : ''}.`];
  if (meter) {
    lines.push(`${number(meter.all.fps)} cuadros por segundo; el 5 % más lento, a ${number(meter.all.low)}; el más largo, ${length(meter.all.longest)}.`);
    lines.push(`Calidad: ${quality(meter)}. Resolución: ${meter.size.join('×')}. Memoria gráfica: ${memory(meter)}.`);
  } else lines.push('No alcanzó a medir cuadros.', ...(before.memory ? [`Memoria gráfica: ${before.memory}.`] : []));
  if (before.reason) lines.push(`Motivo: ${before.reason}`);
  return node('section', 'ms-died', node('h2', '', restarts > 1 ? `La página se reinició ${restarts} veces` : 'La página se reinició'), ...lines.map((text) => node('p', '', text)));
}

const sharpness = ({ pixelRatio, yielding }: Sharpness): string => `×${number(pixelRatio, pixelRatio % 1 ? 2 : 0)}${yielding ? ` −${yielding}` : ''}`;

/** En qué tramos cedió o devolvió calidad: eso también se nota al caminar. */
function changes(legs: LegResult[]): string {
  const moved = legs.filter(({ quality: q }) => q.changes);
  if (!moved.length) return 'La calidad no cambió en ningún tramo.';
  return `La calidad cambió: ${moved.map(({ name, quality: q }) => `${name.toLowerCase()}, de ${sharpness(q.from)} a ${sharpness(q.to)}, ${q.changes} ${q.changes > 1 ? 'veces' : 'vez'}`).join('; ')}.`;
}

/** Cuál de las pruebas seguidas es esta. */
function which(): string {
  const at = variantAt(new URLSearchParams(location.search));
  return at < 0 ? 'Medido' : `Prueba ${at + 1} de ${cfg.route.variants.length}`;
}

/** La prueba que camina sola: un renglón por tramo, si pasa la meta, y qué coincide con los cuadros que llegan tarde. */
function route({ legs, stuck, moving, variant, past }: NonNullable<Content['walked']>): HTMLElement[] {
  const { goal, lateMs } = cfg.route;
  const card = legs.some((leg) => leg.card !== null);
  const failed = legs.filter((leg) => leg.passes === false);
  const mark = (passes: boolean | null): string => (passes === null ? '' : passes ? ' ✓' : ' ✗');
  const rows = legs.map((leg) => [
    leg.name + mark(leg.passes),
    number(leg.fps),
    number(leg.low),
    number(leg.longest),
    number(leg.cpu, 1),
    ...(card ? [leg.card === null ? '–' : number(leg.card, 1)] : []),
    `×${number(leg.pixelRatio, leg.pixelRatio % 1 ? 2 : 0)}${leg.yielded ? ` −${leg.yielded}` : ''}`,
  ]);
  const value = (n: number, unit: Coincidence['unit']): string => `${number(n, unit === 'ms' ? 1 : 0)}${unit && ` ${unit}`}`;
  const share = moving.frames ? (moving.late / moving.frames) * 100 : 0;
  const compared = legs.flatMap((leg, i) => (leg.passes === null ? [] : [i]));
  const when = (at: number): string => new Date(at).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false });
  return [
    node(
      'section',
      'ms-compared ms-route',
      node('h2', '', `${which()}: ${variant}`),
      table('ms-table', ['', 'Por s', '5 % lento', 'Más largo', 'Proces.', ...(card ? ['Tarjeta'] : []), 'Nitidez'], rows),
      node('p', '', failed.length ? `No pasa la meta: ${failed.map(({ name }) => name.toLowerCase()).join('; ')}.` : 'Pasa la meta en movimiento.'),
      node('p', '', changes(legs)),
      ...(stuck.length ? [node('p', '', `Algo detuvo al personaje (${stuck.join('; ').toLowerCase()}): ese tramo no vale, repite la prueba.`)] : []),
      node('small', '', `Meta: ${goal.fps} por segundo, ${goal.low} en el 5 % más lento, ninguno de más de ${goal.longest} ms. Tiempos en ms por cuadro${card ? '; «Tarjeta»: hasta que avisa que lo terminó (en Safari incluye la espera)' : ''}. «−1»: pasos de calidad que cedió.`),
    ),
    node(
      'section',
      'ms-compared ms-route',
      table(
        'ms-table',
        [`Moviéndose, tarde ${number(share)} % de ${number(moving.frames)}`, 'En los tarde', 'En todos'],
        moving.coincidences.map(({ name, unit, late, all }) => [name, moving.late ? value(late, unit) : '–', value(all, unit)]),
      ),
      node('small', '', `Tarde: más de ${lateMs} ms. Si algo sale igual en las dos columnas, no es la causa.`),
    ),
    ...(past.length
      ? [
          node(
            'section',
            'ms-compared ms-route',
            table('ms-table ms-past', ['Antes, en este teléfono', ...compared.map((i) => legs[i].name)], past.map((run) => [`${when(run.at)} ${run.variant}`, ...compared.map((i) => run.legs[i].map((n) => number(n)).join(' / '))])),
          ),
        ]
      : []),
  ];
}

/** Cuánto cuestan 4 muestras por píxel contra 1; `null`: no se pudo. Mientras se mide, los mismos renglones vacíos: la hoja no salta. */
function samples(costs?: SampleCost[] | null): HTMLElement {
  const waiting = [['Midiendo…', '', '', ''], ['Espera un momento', '', '', '']];
  const rows = costs?.map(({ name, one, four }) => [name, `${number(one, 2)} ms`, `${number(four, 2)} ms`, `×${number(four / one, 1)}`]);
  return node(
    'section',
    'ms-compared ms-route',
    table('ms-table', ['Suavizar los bordes', '1 muestra', '4 muestras', 'Cuesta'], rows ?? (costs === null ? [['No se pudo medir', '', '', '']] : waiting)),
    node('small', '', 'El mismo trabajo, con el juego detenido. ×1: cada píxel se calcula una vez. ×4: se calcula cuatro veces.'),
  );
}

function comparison({ name, on, off, gain, moved }: Compared): HTMLElement {
  const ms = (value: number | null): string => (value === null ? UNKNOWN : `${number(value, 1)} ms`);
  let verdict = 'Este navegador no dice cuánto trabaja la tarjeta gráfica: si los dos van a 60, la ganancia no se puede ver aquí.';
  if (gain) {
    const range = `entre ${signed(gain.least)} y ${signed(gain.most)} ms`;
    if (gain.most < 0) verdict = `La tarjeta gráfica trabaja ${number(-gain.mean, 1)} ms menos por cuadro (${range}).`;
    else if (gain.least > 0) verdict = `La tarjeta gráfica trabaja ${number(gain.mean, 1)} ms más por cuadro (${range}).`;
    else verdict = `No se distingue: la diferencia de la tarjeta gráfica va ${range}.`;
  }
  if (moved) verdict = `La vista se movió: esta comparación no vale, repítela sin tocar nada. ${verdict}`;
  return node(
    'section',
    'ms-compared',
    node('h2', '', `Con y sin «${name}»`),
    table('ms-table', ['', 'Gráfica', 'Procesador', 'Cuadros/s'], [['Con', ms(on.gpu), ms(on.cpu), number(on.fps)], ['Sin', ms(off.gpu), ms(off.cpu), number(off.fps)]]),
    node('p', '', verdict),
  );
}

/**
 * La hoja del medidor (meter/meter.ts): todo en una pantalla de teléfono, para sacarle una captura. Lo que el
 * navegador no deja leer dice «no disponible»: nada se estima.
 */
export function showSheet({ now, light, renderer, before, compared, walked, close, again }: Content): Sheet {
  const pace = node('dd', '', 'midiendo…');
  const conclusion = node('p', 'ms-verdict', 'midiendo…');
  let smoothing = walked && again ? samples() : null;
  const facts: [string, string | HTMLElement][] = [];
  if (now) {
    // En la prueba que camina sola, esos dos ya van por tramo.
    const times: typeof facts = [
      ['Gráfica', now.gpu === null ? UNKNOWN : `${number(now.gpu, 1)} ms por cuadro`],
      ['Procesador', `${number(now.cpu, 1)} ms por cuadro`],
    ];
    facts.push(
      ['Calidad', quality(now)],
      ['Resolución', resolution(now)],
      ['Pantalla', pace],
      ...(walked ? [] : times),
      ['Memoria', `gráfica, ${memory(now)}${walked ? '' : `; total, ${UNKNOWN}`}`],
      ['Entró en', time(now.entered)],
    );
  }
  facts.push(['Dibuja con', renderer || before?.renderer || UNKNOWN], ['Navegador', browser() || UNKNOWN], ['Juego', version()], ...(walked ? [] : ([['Teléfono', `modelo y temperatura, ${UNKNOWN}`]] as typeof facts)));

  const sheet = node('section', 'meter-sheet');
  sheet.tabIndex = -1;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', 'Medida del juego');
  const when = new Date().toLocaleString('es-EC', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const list = node('dl', walked ? 'ms-facts ms-run' : 'ms-facts');
  for (const [name, value] of facts) list.append(node('dt', '', name), typeof value === 'string' ? node('dd', '', value) : value);

  const leave = (then: () => void): void => {
    window.removeEventListener('resize', fit);
    for (const el of still) el.inert = false;
    sheet.remove();
    then();
  };
  const button = (className: string, text: string, run: () => void): HTMLElement => {
    const el = node('button', className, text) as HTMLButtonElement;
    el.type = 'button';
    el.addEventListener('click', () => leave(run));
    return el;
  };
  const buttons = node('div', 'ms-buttons', button(walked ? '' : 'ms-main', again ? 'Seguir jugando' : 'Cerrar', close));
  if (again) buttons.append(button('', walked ? 'Repetir esta' : 'Medir de nuevo', again));
  const next = walked && nextVariant(location.href);
  if (next) buttons.append(button('ms-main', 'Siguiente prueba', () => location.assign(next.href)));

  sheet.append(
    node(
      'div',
      'ms-page',
      node('header', '', node('h1', '', walked ? 'Prueba de caminar' : 'Medida del juego'), node('span', '', now ? `${when} · ${time(now.all.seconds)} de juego` : when)),
      ...(light ? [node('p', 'ms-light', 'Modo liviano: estos números no se comparan con los del modo normal.')] : []),
      ...(now && !walked ? headline(now) : []),
      ...(walked ? [conclusion, ...route(walked)] : compared ? [comparison(compared)] : now ? [ways(now)] : []),
      ...(smoothing ? [smoothing] : []),
      ...(before ? [died(before, now ? now.restarts : (before.meter?.restarts ?? 0) + 1)] : []),
      list,
      node('footer', '', node('p', '', `Haz una captura de esta pantalla. No se envía nada.${next ? ` Sigue: ${next.name}.` : ''}`), buttons),
    ),
  );
  // Las teclas del juego no le quitan Espacio ni Enter a los botones.
  sheet.addEventListener('keydown', (e) => e.stopPropagation());
  const still = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.inert);
  for (const el of still) el.inert = true;
  if (document.pointerLockElement) document.exitPointerLock();
  document.body.append(sheet);

  /** Todo en una pantalla, sin deslizar: si no cabe, la letra se achica. */
  const fit = (): void => {
    for (let k = 100; k >= 60; k -= 2) {
      sheet.style.setProperty('--k', String(k / 100));
      if (sheet.scrollHeight <= sheet.clientHeight) return;
    }
  };
  fit();
  window.addEventListener('resize', fit);
  void document.fonts.ready.then(fit);
  sheet.focus();

  return {
    screen(interval) {
      const measured = 1000 / interval;
      const rate = SCREENS.find((hz) => Math.abs(measured / hz - 1) < 0.08) ?? Math.round(measured);
      if (interval >= cfg.cappedAboveMs) pace.textContent = `limitada a ${rate} por segundo (ahorro de batería o calor)`;
      else pace.textContent = `${rate} por segundo, sin límite de 30`;
      if (walked) conclusion.textContent = verdict(walked, interval);
      fit();
    },
    samples(costs) {
      const measured = samples(costs);
      smoothing?.replaceWith(measured);
      smoothing = measured;
      fit();
    },
  };
}
