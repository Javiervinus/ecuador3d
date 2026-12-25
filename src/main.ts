// Primero: con qué se avisa si algo de lo que sigue falla, y la config ajustada al dispositivo (perfiles) antes
// de que otro módulo la lea.
import { showBlocked, showReopened, startFailed, startCovered } from './ui/bootNotice';
import './core/profile';
import { bootGuard } from './core/bootGuard';
import game from '../config/game.json';
import { Turn } from './core/oneCity';
import { LastPlace } from './player/lastPlace';
import { fitScreen } from './render/screen';
import { Hud } from './ui/hud';
// Trae los estilos de la búsqueda, que van antes que los generales.
import { openGame } from './app/boot/openGame';
import './ui/styles.css';
import { askFirst } from './app/boot/firstAsks';
import { loadCity } from './app/boot/loadCity';
import { LoadingBar } from './app/boot/loadingBar';
import { openRenderer } from './app/boot/openRenderer';
import { prepareNearby } from './app/boot/prepareNearby';
import { startPlaying } from './app/boot/startPlaying';
import { startPoint } from './app/boot/startPoint';

/** El link con el que se abrió la página. */
const params = new URLSearchParams(window.location.search);
const what = params.get('medir');
/** `?medir=1`: cuenta los cuadros mientras se juega y los muestra en una hoja; `?medir=ruta`, caminando solo. Solo así se baja ese código, y sin él se juega igual. */
const measuring = what === null ? null : { what, code: import('./meter/meter').catch(() => null) };

async function main(): Promise<void> {
  // Se pide ya: si otra pestaña tiene la ciudad, la suelta mientras aquí baja lo primero.
  const turn = new Turn();
  const container = document.getElementById('world');
  if (!container) throw new Error('Falta #world');
  const hud = new Hud(game.hud.altitudeFrom);
  const first = await askFirst(hud);
  const drawing = await openRenderer(container, turn, first);
  const { card, stage, tools } = drawing;
  const lastPlace = new LastPlace(game.resume);
  const start = startPoint(params, tools.geo, lastPlace, first.manifest.spawn);
  let playing = false;
  const bar = new LoadingBar(hud, game.prewarm.gate.barBefore, game.loading.label.replace('{world}', first.manifest.name));
  const loaded = await loadCity({ first, drawing, bar, start, over: () => playing });
  const { city } = loaded;
  const opened = openGame({ container, hud, first, drawing, loaded });
  await prepareNearby({ drawing, city, playing: opened.playing, trips: opened.travel.trips, bar, start, around: loaded.around });
  lastPlace.saveOnLeave(() => opened.ui.where.place());
  const loop = await startPlaying({ container, hud, drawing, loaded, opened, start, lastPlace, measuring });
  playing = true;
  if (card.lost) return;
  // Antes del primer cuadro: sin esto las barras finas recién se veían en el segundo, y sus programas se pedían tarde.
  fitScreen(stage.camera, card.renderer);
  void card.renderer.setAnimationLoop(loop.frame);

  if (import.meta.env.DEV) {
    // Se ve desde la consola como `__gye: { bench, shots, …todo esto }`.
    const { openConsole } = await import('./app/boot/devtools');
    openConsole({ container, drawing, city, opened, roster: first.roster, loop });
  }
}

startCovered();
if (bootGuard.blocked) {
  showBlocked();
  void measuring?.code.then((code) => code?.showLast());
} else {
  showReopened();
  main().catch((err: unknown) => {
    console.error(err);
    startFailed(err);
  });
}
