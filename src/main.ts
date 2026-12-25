// Primero: con qué se avisa si algo de lo que sigue falla, y la config ajustada al dispositivo (perfiles) antes
// de que otro módulo la lea.
import { showBlocked, showPrevious, showReopened, startFailed, startCovered } from './ui/bootNotice';
import { bootGuard, stage } from './core/bootGuard';
import { Turn } from './core/oneCity';
import { fetchAhead } from './core/ahead';
import { downloadAside } from './core/downloads';
import { again, download } from './core/retry';
import assets from '../config/assets.json';
import districtsConfig from '../config/districts.json';
import game from '../config/game.json';
import { Coming } from './core/coming';
import { once } from './core/once';
import { Signal } from './core/signal';
import type { ModelConfig, WorldManifest } from './core/types';
import { Roster } from './player/characters';
import { LastPlace } from './player/lastPlace';
import { cardMegabytes } from './render/cardMemory';
import { setSplitTextures } from './render/textureFiles';
import { lighting } from './render/lightingUniforms';
import { restHere } from './render/observer';
import { fitScreen } from './render/screen';
import { CrashHint } from './ui/crashHint';
import { Hud } from './ui/hud';
// Trae los estilos de la búsqueda, que van antes que los generales.
import { openInterface } from './app/boot/openInterface';
import './ui/styles.css';
import { fleetDraw } from './vehicles/fleet';
import { Aerialways } from './world/aerialways';
import { loadDistricts } from './world/relief/districts';
import { loadGrounds } from './world/grounds/scene';
import { Heightmap } from './world/heightmap';
import { drives, workBehind } from './app/boot/behind';
import { StreetLife } from './app/boot/streetLife';
import { openGuide } from './app/guide';
import { StreetFit } from './world/streets/fit';
import { Water } from './world/water';
import { WetStreets } from './world/wetStreets';
import { Card } from './app/boot/card';
import { workEarly } from './app/boot/early';
import { entryFiles } from './app/boot/entryFiles';
import { EntryGate } from './app/boot/entryGate';
import { Errands } from './app/boot/errands';
import { HeldBack } from './app/boot/heldBack';
import type { City } from './app/boot/city';
import { openCrews } from './app/boot/crews';
import { dressCity } from './app/boot/dress';
import { askAsTheyArrive } from './app/boot/firstPrograms';
import { LandJobs } from './app/boot/landJobs';
import { LoadingBar } from './app/boot/loadingBar';
import { askLongest } from './app/boot/longest';
import { MaterialTurns } from './app/boot/materialTurns';
import { bringTextures, prepareAround } from './app/boot/nearby';
import { openPlayer } from './app/boot/openPlayer';
import { openTrips } from './app/boot/openTrips';
import { raiseCity } from './app/boot/raise';
import { solidCity } from './app/boot/solid';
import { openStage } from './app/boot/stage';
import { startPoint } from './app/boot/startPoint';
import { openTools } from './app/boot/tools';
import { Subject } from './app/cameraSubject';
import { CharacterSwitch } from './app/characterSwitch';
import { Actions } from './app/play/actions';
import { Body } from './app/play/body';
import { Loop } from './app/play/loop';
import { openWorld } from './app/play/openWorld';
import { castShadows } from './app/play/shadows';
import { Turns } from './app/play/turns';
import { View } from './app/play/view';
import { Hours } from './app/play/hours';
import { Status } from './app/play/status';
import { type Screen } from './app/screens';

const hud = new Hud(game.hud.altitudeFrom);

async function loadManifest(url: string): Promise<WorldManifest> {
  const res = await download(url).catch(() => {
    throw new Error('No hay datos del mundo. Corre "npm run data" para generarlos desde config/region.json.');
  });
  return (await res.json()) as WorldManifest;
}

/** El link con el que se abrió la página. */
const params = new URLSearchParams(window.location.search);
/** `?medir=1`: cuenta los cuadros mientras se juega y los muestra en una hoja; `?medir=ruta`, caminando solo. Solo así se baja ese código, y sin él se juega igual. */
const meterCode = params.has('medir') ? import('./meter/meter').catch(() => null) : null;

async function main(): Promise<void> {
  // Se pide ya: si otra pestaña tiene la ciudad, la suelta mientras aquí baja lo primero.
  const turn = new Turn();
  const container = document.getElementById('world');
  if (!container) throw new Error('Falta #world');
  const manifestUrl = new URL(game.worldUrl, document.baseURI).href;
  const manifest = await loadManifest(manifestUrl);
  setSplitTextures(manifest.split);
  const app = game.app;
  hud.setWorldName(manifest.name, app.name, app.titleFormat.replace('{world}', manifest.name).replace('{name}', app.name));
  hud.setCredits(game.hud.shortCredits);

  const models: Record<string, ModelConfig> = assets.characters;
  const roster = new Roster(game.characters, models, document.baseURI);
  const firstCharacter = roster.initial();
  const { gate } = game.prewarm;
  // El relieve y las calles no necesitan la tarjeta gráfica: se abren mientras el navegador la entrega.
  const reliefBytes = new Signal();
  const reliefJob = Heightmap.load(manifestUrl, manifest.heightmap, reliefBytes.give);
  // Si falla, lo dice quien lo espera más abajo.
  reliefJob.catch(() => {});
  fetchAhead(entryFiles(manifest, manifestUrl, firstCharacter.modelConfig.publicUrl), gate.downloads, Promise.race([reliefBytes.given, reliefJob]), downloadAside);
  // Dónde termina cada calzada y va lo que se planta en las veredas; sin el archivo, lo que digan los datos.
  const streetFit = new Coming(StreetFit.load(manifestUrl, manifest).catch((err: unknown) => (console.warn('[streets] falta correr npm run streets:', err), null)));

  stage('renderer');
  const card = await Card.open(container, turn);
  const { renderer, oneByOne } = card;
  showPrevious();
  stage('world');
  const view = openStage(renderer, manifest, container);
  const { scene, camera, programs, daytime, env, cockpit, gpuTimer, post, quality, picture } = view;
  const tools = openTools(renderer, manifest, manifestUrl);
  const { geo, budget, uploads, imagery, sky } = tools;
  const lastPlace = new LastPlace(game.resume);
  const start = startPoint(params, geo, lastPlace, manifest.spawn);
  const crews = openCrews(manifest, manifestUrl);
  const canSwitch = roster.list.length > 1;

  // Lo único que se carga completo al inicio: relieve, vista general, agua y el personaje elegido
  // (los demás personajes se descargan la primera vez que se eligen).
  const w = game.loading.weights;
  const bar = new LoadingBar(hud, gate.barBefore, game.loading.label.replace('{world}', manifest.name));
  // Zonas con su propio suelo, más fino que el relieve (config/grounds/): ahí no va nada de los datos.
  const grounds = loadGrounds();
  const jobs = new LandJobs({ manifest, manifestUrl, geo, grounds, relief: reliefJob, fit: streetFit });
  const overviewJob = again(() => imagery.loadOverview(manifestUrl));
  const districtsJob = loadDistricts(districtsConfig, manifestUrl, manifest);
  /** Dónde termina cada calzada, para las calles: cuando ya escuchan todos los que se arman con ellas. */
  const edges = new Signal<StreetFit | null>();
  const samplesJob = overviewJob.then(() => askLongest(oneByOne ? null : programs, { ...tools, crew: crews.roads, edges: edges.given }));
  // Si falla, lo dice quien lo espera más abajo.
  samplesJob.catch(() => {});
  // El dibujo del suelo se pide con lo primero: después, mientras se arma la ciudad y se compilan los shaders, lo que
  // avisa un worker espera varios segundos su turno, y se entraba con el asfalto liso.
  const materials = new MaterialTurns(renderer, uploads);
  // Con lo primero que llega se arma casi toda la ciudad. Las calles son lo que más pesa y lo último: hasta tenerlas falta
  // lo de las veredas, los cables y los postes.
  const cityJob = Promise.all([
    bar.step(w.heightmap, jobs.land),
    bar.step(w.overview, overviewJob),
    bar.step(w.water, Water.load(manifestUrl, manifest, game.water, grounds.river)),
    bar.step(w.avatar, again(() => roster.avatar(firstCharacter))),
    bar.step(w.bridges, jobs.bridges),
  ]);
  const streetsJob = Promise.all([bar.step(w.lamps, jobs.lamps()), streetFit.job]);
  // Si falla, lo dice quien lo espera más abajo.
  streetsJob.catch(() => {});
  const [land, overview, water, , bridges] = await cityJob;
  const { heightmap, tunnels } = land;
  const structures = await jobs.structures;
  structures.castWith(env.cityShadow);
  scene.add(structures.group);
  if (bridges) bridges.others = structures;
  const firstAvatar = await roster.avatar(firstCharacter);
  stage('city');
  const { roads, horizon } = await samplesJob;
  const placed = await jobs.early;
  const districts = await districtsJob;
  const arrived = { land, overview, water, bridges, structures, roads, districts, placed };
  const raised = raiseCity(start, { arrived, tools, stage: view, renderer, grounds, crew: crews.buildings, fit: streetFit, build: (land) => jobs.build(land) });
  const { buildings, facades, terrain, groundScene, monuments, avenueWalls, avenuePoles, nearFirst, late } = raised;
  buildings.relief.details = !oneByOne;
  // Aerovía: torres, cables y cabinas que recorren la línea real a su velocidad. Sale entera de la configuración y del manifest.
  const cableway = once(() => Aerialways.load(manifest, game.aerialways, game.render.fog));
  let started = false;
  const early = gate.early && !streetFit.here ? workEarly(start, { city: raised, stage: view, renderer, oneByOne, cableway, over: () => started }) : null;
  const [lamps, fit] = await streetsJob;
  const dressed = await dressCity({ city: raised, tools, stage: view, districts, lamps, fit, edges });
  const { trees, clutter, wires, character, palms, plants, glints } = dressed;

  const city: City = { ...raised, ...dressed };
  const solid = solidCity(city, manifest, geo);
  const playing = openPlayer({ container, scene, camera, hud, city, solid, character: firstCharacter, avatar: firstAvatar }, canSwitch);
  const { controls, touch, settings, player, driving, collisions, figure, hints, follow, boarding } = playing;
  const wetStreets = new WetStreets(lamps, buildings.index, trees, game.render.lighting.streetLights);
  const rain = (): void => {
    lighting.uWet.value = settings.on('rain') ? 1 : 0;
  };
  rain();
  settings.onChange(rain);

  const characters = new CharacterSwitch({
    roster,
    figure,
    player,
    driving,
    hud,
    prepare: async (avatar) => {
      await uploads.textures(avatar.textures());
      await uploads.tree(avatar.root);
      await programs.whole(avatar.root);
    },
    changed: () => {
      hints.legend();
      ui.controlsPage.write();
    },
  });

  const travel = openTrips({ scene, tools, city, solid, playing, hud, pinned: (x, z) => ui.maps.pin(x, z) });
  const { course, trips, marker } = travel;
  const ui = openInterface({ container, hud, tools, daytime, water, playing, trips }, canSwitch);
  const { maps, screens, clock, where, sharing } = ui;

  const { resume } = start;
  if (resume) follow.yaw = player.facing = resume.yaw;
  bar.say('Cargando los alrededores…');
  stage('around');
  askAsTheyArrive(
    programs,
    oneByOne
      ? [
          [terrain.group, 'alike'],
          [buildings.relief.group, 'alike'],
        ]
      : [
          [terrain.group, 'mixed'],
          [buildings.group, 'alike'],
          [buildings.relief.group, 'alike'],
          [trees.group, 'mixed'],
        ],
  );
  // Estos ya están completos. Lo de las veredas aparece unos cuadros después del primero, y la entrada esperaba su programa.
  if (!oneByOne) for (const it of [bridges, clutter]) if (it) void programs.compile(it.group);
  await early;
  await trips.teleport(start.x, start.z, undefined, start.linked);

  bar.say('Preparando la ciudad…');
  stage('programs');
  if (resume?.driving && drives) await driving.prewarm(programs);
  lamps?.update(player.position.x, player.position.z);
  monuments.update(0, daytime.hours, camera);

  if (resume?.driving && player.character.abilities.drive) {
    boarding.resume();
    hints.legend();
  }
  lastPlace.saveOnLeave(() => where.place());

  const fitWindow = (): void => {
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    quality.resize(container.clientWidth, container.clientHeight, () => (image.stale = true));
  };
  window.addEventListener('resize', fitWindow);
  // Giró el teléfono mientras cargaba.
  if (Math.abs(camera.aspect - container.clientWidth / container.clientHeight) > 0.01) fitWindow();

  const subject = new Subject(player, driving, game.player, game.camera, game.vehicles.car.camera);
  const world = openWorld({ renderer, stage: view, tools, city, wetStreets, playing, travel });
  container.focus();
  const entry = new EntryGate({
    hud,
    budget,
    shadow: env.cityShadow,
    settled: () => buildings.relief.settled && facades.settled && imagery.settled(camera.position.x, camera.position.z, gate.photos),
    debut: () => image.debut(),
    entered: () => {
      card.log.rest();
      quality.entered();
    },
    hiddenMs: game.frameBudget.coveredMs,
    cfg: game.prewarm,
  });
  const held = new HeldBack(scene, new Set(oneByOne ? game.prewarm.later : []));
  const { cityShadow } = env;
  const markMoving = castShadows(cityShadow, city, playing);
  const image = new View({
    renderer,
    camera,
    picture,
    before: [
      () => cockpit.set(driving.active && follow.firstPerson ? driving.car!.model.group : null),
      () => monuments.cull(camera, cityShadow.far),
      markMoving,
      () => buildings.relief.update(camera.position, course),
      () => held.hide(),
    ],
  });
  const hours = new Hours({ daytime, env, clock, pauseMenu: ui.pauseMenu, hud, changed: () => (image.stale = true) });
  void entry.first.given.then(() => {
    held.release();
    buildings.relief.details = true;
  });
  const { inLine } = game.prewarm;
  const errands = new Errands(entry, game.prewarm);
  void errands.prepare('scenery', () => prepareAround(programs, [monuments, groundScene], [wires, clutter, character]));
  // Donde el entero pesa tanto como todo lo cercano (computadora), se afina ya jugando.
  void bringTextures(entry, materials, inLine ? ['color', 'surface', 'fine'] : ['color', 'surface']);
  // Las plantas llegan después, y sus shaders. Lo que va encima de ellas (las iguanas de los ceibos) flotaba mientras tanto.
  void Promise.all([plants.ready, entry.entered.given]).then(async () => {
    if (!plants.shown) return;
    await programs.compile(plants.group);
    monuments.planted = true;
  });
  openGuide({ manifest, manifestUrl, heightmap, trips, touch, hud, sharing, maps })
    .then((guide) => (late.guide = guide))
    .catch((err: unknown) => console.error('[places]', err));
  // Las calles de los carros son las del mapa del HUD, que no espera a que lleguen ni a la fila: salía vacío varios segundos.
  const life = new StreetLife({ renderer, tools, city, solid, fit, footbridges: jobs.footbridges }, inLine ? entry.first.given : null);
  life.streets.then((net) => net && maps.layers.setRoads(net)).catch((err: unknown) => console.error('[streets]', err));
  workBehind({ errands, stage: view, tools, city, playing, life, cableway, start });
  void errands.last.then(() => {
    horizon?.dispose();
    stage('play');
    quality.loaded();
  });
  // De estos nada cambia de lugar una vez puesto: lo que se mueve va en los datos de sus piezas repetidas.
  for (const it of [buildings, trees, clutter, wires, character, lamps, palms, terrain, structures, groundScene, tunnels, avenueWalls, avenuePoles, bridges, plants]) if (it) restHere(it.group);

  // Desde aquí, un lugar nuevo sube antes de mostrarse; durante la carga, eso solo haría esperar más.
  // En un viaje alguien espera por ese lugar: va antes que lo que se carga alrededor.
  monuments.upload = (root) => uploads.tree(root, trips.underway ? uploads.line('uploads', 0) : undefined);
  // Lo que está lejos sube antes de entrar en la vista (y lo que se carga después, al aparecer en la escena).
  if (game.streaming.uploadAhead) {
    for (const child of scene.children) void uploads.treeLater(child);
    scene.addEventListener('childadded', ({ child }) => void uploads.treeLater(child));
  }

  const meter =
    meterCode &&
    (await meterCode)?.startMeter({
      what: params.get('medir')!,
      config: game,
      renderer,
      quality,
      gpuTimer,
      camera,
      entered: entry.entered.given,
      way: () => (driving.active ? 'drive' : player.mode === 'glide' ? 'fly' : 'walk'),
      pause: (on) => screens.set(on ? 'pause' : 'play'),
      hour: () => daytime.current.label,
      farDraws: () => env.cityShadow.farDraws,
      walker: {
        position: player.position,
        controls,
        look: (yaw) => (follow.yaw = yaw),
        speed: (pace) => player.character.movement[pace === 'run' ? 'runSpeed' : 'walkSpeed'],
        arrive: (x, z) => {
          boarding.leave();
          player.setCharacter(player.character);
          return trips.teleport(x, z);
        },
      },
    });
  bootGuard.describe = () => {
    const { x, y, z } = player.position;
    const altitude = Math.round(y - heightmap.sample(x, z));
    const { programs } = renderer.info.memory;
    const verb = driving.active ? 'manejando' : player.mode === 'glide' ? `volando a ${altitude} m` : 'a pie';
    const doing = entry.playing ? verb : entry.describe();
    return { doing, memory: `${cardMegabytes(renderer)} MB o más, ${programs} programas`, card: card.log.describe(), meter: meter?.report() };
  };

  const { hint } = game.settings;
  const crashHint = new CrashHint(hint, settings, () => hud.toast(touch.isEnabled ? hint.touchText : hint.text.replace('{key}', controls.label('settings')), hint.ms));
  const actions = new Actions(controls, characters, boarding);
  const body = new Body({ controls, player, driving, collisions, hints, figure, follow, subject });
  const status = new Status({ hud, player, driving, water, where, hours, crashHint, every: game.hudRefreshSeconds });
  const turns = new Turns({ hours, actions, body, world, view: image, status, lastPlace, ui });
  const covered = (): void => buildings.relief.update(camera.position, course);
  const loop = new Loop({ ui, input: controls.input, turns, view: image, entry, quality, budget, covered });
  loop.meter = meter ?? null;
  hours.show();
  started = true;
  if (card.lost) return;
  // Antes del primer cuadro: sin esto las barras finas recién se veían en el segundo, y sus programas se pedían tarde.
  fitScreen(camera, renderer);
  void renderer.setAnimationLoop(loop.frame);

  if (import.meta.env.DEV) {
    // Se ve desde la consola como `__gye: { bench, shots, …todo esto }`.
    const { openConsole } = await import('./app/devtools');
    const reach = {
      geo,
      player,
      follow,
      imagery,
      uploads,
      terrain,
      buildings,
      facades,
      trees,
      clutter,
      roads,
      heightmap,
      teleport: (x: number, z: number, label?: string, street?: boolean) => trips.teleport(x, z, label, street),
      goTo: (x: number, z: number, label: string, street?: boolean) => trips.goTo(x, z, label, street),
      marker,
      search: ui.search,
      renderer,
      scene,
      daytime,
      env,
      lamps,
      wires,
      character,
      bridges,
      structures,
      tunnels,
      monuments,
      avenueWalls,
      avenuePoles,
      nearFirst,
      palms,
      plants,
      glints,
      traffic: () => late.traffic,
      pedestrians: () => late.pedestrians,
      parkedCars: () => late.parkedCars,
      aerialways: () => late.aerialways,
      sky,
      roster,
      driving,
      controls,
      settings,
      quality,
      post,
      limiter: loop.limiter,
      budget,
      gpuTimer,
      renderCfg: game.render,
      fleetDraw,
      avatar: () => figure.avatar,
      screen: () => screens.now,
      setScreen: (next: Screen) => screens.set(next),
      mapLayers: maps.layers,
      minimap: maps.radar,
      bigMap: maps.big,
      pauseMenu: ui.pauseMenu,
    };
    openConsole(reach, loop.hooks, container);
  }
}

startCovered();
if (bootGuard.blocked) {
  showBlocked();
  void meterCode?.then((code) => code?.showLast());
} else {
  showReopened();
  main().catch((err: unknown) => {
    console.error(err);
    startFailed(err);
  });
}
