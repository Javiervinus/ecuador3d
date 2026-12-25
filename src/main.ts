// Primero: con qué se avisa si algo de lo que sigue falla, y la config ajustada al dispositivo (perfiles) antes
// de que otro módulo la lea.
import { showBlocked, showElsewhere, showGraphicsLost, showPrevious, showReopened, startFailed, startCovered } from './ui/bootNotice';
import { activeProfiles } from './core/profile';
import { bootGuard, stage } from './core/bootGuard';
import { Turn } from './core/oneCity';
import { fetchAhead, lendAhead } from './core/ahead';
import { downloadAside } from './core/downloads';
import { again, download, forgetReloads, insist, wait } from './core/retry';
import { writeByTurns } from './core/schedulerYield';
import * as THREE from 'three/webgpu';
import assets from '../config/assets.json';
import blocks from '../config/blocks.json';
import districtsConfig from '../config/districts.json';
import game from '../config/game.json';
import materialsConfig from '../config/materials.json';
import peopleConfig from '../config/people.json';
import vehiclesConfig from '../config/vehicles.json';
import { Controls } from './core/controls';
import { Course } from './core/course';
import { currentPosition } from './core/deviceLocation';
import { FrameBudget } from './core/frameBudget';
import { GeoFrame } from './core/geo';
import { InFlight } from './core/inFlight';
import { NearFirst } from './core/nearFirst';
import { calm, giveWay, nextFrame, paced, workHidden } from './core/pace';
import { Input } from './core/input';
import { Rounds } from './core/rounds';
import { Settings } from './core/settings';
import type { ModelConfig, WorldManifest } from './core/types';
import type { Avatar } from './player/avatar';
import { type CameraSubject, FollowCamera } from './player/camera';
import { Roster } from './player/characters';
import { LastPlace, type Place } from './player/lastPlace';
import { PlayerController, type WorldQuery } from './player/controller';
import { createGlider } from './player/glider';
import { cardMegabytes } from './render/cardMemory';
import { Environment } from './render/environment';
import { debutsAreSlow, heldDraws } from './render/firstDraws';
import { firstPart, lastPart, setSplitTextures, splits } from './render/textureFiles';
import { FrameLimiter } from './render/frameLimiter';
import { GpuTimer, timesTheCard } from './render/gpuTimer';
import { lighting } from './render/lightingUniforms';
import { markStill, restHere } from './render/observer';
import { createRenderer } from './render/renderer';
import { loadMaterials, type MaterialStep } from './render/materialArray';
import { Post } from './render/post';
import { AdaptiveQuality, type Quality } from './render/quality';
import { fitScreen } from './render/screen';
import { SteadyQuality } from './render/steadyQuality';
import { TimeOfDay } from './render/timeOfDay';
import { drawToCanvas } from './render/canvasSamples';
import { CardLog } from './render/cardLog';
import { letGo } from './render/deviceLost';
import { Cockpit } from './render/cockpit';
import { Uploads } from './render/uploads';
import { sendOnce } from './render/sendOnce';
import { batchStill } from './render/stillBatch';
import { allCompiled, entered as doneEntering, stillCompiling, stillToCompile } from './render/shortcuts';
import { askUnseen, compileUnseen, drawUnseen, forgetUnseen, stillUnseen, warmShadowPrograms } from './render/warmup';
import { BigMap } from './ui/bigMap';
import { Clock } from './ui/clock';
import { CrashHint } from './ui/crashHint';
import { Hud } from './ui/hud';
import { controlSections, legendFor } from './ui/legend';
import { MapLayers } from './ui/mapLayers';
import { Minimap } from './ui/minimap';
import { PauseMenu, type TimeCard } from './ui/pauseMenu';
import { PlaceSearch, type Origin } from './ui/placeSearch';
import { Search } from './ui/search';
import { SearchBox } from './ui/searchBox';
import { type TouchContext, TouchControls } from './ui/touch';
import './ui/styles.css';
import { Driving } from './vehicles/driving';
import { fleetDraw, shapeVehicles } from './vehicles/fleet';
import { type Pass, Passage } from './vehicles/passage';
import { newSolid, type Solid, type SolidKind, Solids, Surroundings } from './vehicles/solids';
import { streetArrival } from './world/arrival';
import { AvenuePoles, avenueLights } from './world/avenuePoles';
import { AvenueWalls } from './world/avenueWalls';
import { Aerialways } from './world/aerialways';
import { Bridges } from './world/bridges';
import { loadBronzes } from './world/bronzes';
import { blockSample, buildingCrew, Buildings, housesSample, roofTop, skylineSample } from './world/buildings';
import { cityBlocks } from './world/cityBlocks';
import { lightDecks } from './world/deckLight';
import { hangBoards } from './world/overheadBoards';
import { OverheadWires } from './world/overheadWires';
import { districtFinder, loadDistricts } from './world/relief/districts';
import { Plants } from './world/grounds/plants/plants';
import { GroundScene, loadGrounds } from './world/grounds/scene';
import { Structures } from './world/grounds/structures/scene';
import { Tunnels } from './world/tunnels/tunnels';
import { Heightmap } from './world/heightmap';
import { Imagery } from './world/imagery';
import { CurbSide } from './world/curbSide';
import { DestinationMarker } from './world/marker';
import { dropSpares } from './world/monumentParts';
import type { Crossing } from './world/footbridge';
import { MONUMENT_CHUNK, Monuments } from './world/monuments';
import { Palms } from './world/palms';
import { PhotoFacades } from './world/photoFacades';
import { roadCrew, Roads } from './world/roads';
import { SkyOcclusion } from './world/skyOcclusion';
import { StreetCharacter } from './world/streetCharacter';
import { StreetClutter } from './world/streetClutter';
import { StreetLamps, concretePole } from './world/streetLamps';
import { StreetFit } from './world/streets/fit';
import { ParkedCars } from './world/parkedCars';
import { type PedestrianGround, Pedestrians } from './world/pedestrians';
import { Traffic, type TrafficObstacle } from './world/traffic';
import { groundSample, Terrain } from './world/terrain';
import { Trees } from './world/trees';
import { Water } from './world/water';
import { WaterGlints } from './world/waterGlints';
import { WetStreets } from './world/wetStreets';
import { PlaceGuide, placeDirectory, searchLandmarks } from './ui/places';

const hud = new Hud(game.hud.altitudeFrom);
const NOTHING: readonly TrafficObstacle[] = [];

function element(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Falta #${id} en index.html`);
  return node;
}

async function loadManifest(url: string): Promise<WorldManifest> {
  const res = await download(url).catch(() => {
    throw new Error('No hay datos del mundo. Corre "npm run data" para generarlos desde config/region.json.');
  });
  return (await res.json()) as WorldManifest;
}

/**
 * Buscador local con autocompletado (índice del paso `search`): su worker arranca la primera vez
 * que se enfoca la caja, ordena por cercanía al jugador y cada resultado lleva ahí con `goTo`.
 * Lo que escribes y confirmas sin elegir sigue por `Search`, que también le pregunta primero.
 */
function setupPlaceSearch(
  manifestUrl: string,
  manifest: WorldManifest,
  search: Search,
  origin: Origin,
  goTo: (x: number, z: number, label: string) => Promise<void>,
): void {
  const url = manifest.search ? new URL(manifest.search.url, manifestUrl).href : null;
  // Destacados: los lugares con ficha y los del panel (ver searchLandmarks en ui/places.ts).
  const places = new PlaceSearch(url, searchLandmarks(manifest), game.search, origin);
  search.useLocal(places);
  const pick = (result: { x: number; z: number; name: string }): Promise<void> => goTo(result.x, result.z, result.name);
  new SearchBox(game.search, game.mapLinks, game.locale, places, pick, (message) => hud.toast(message));
  if (import.meta.env.DEV) Object.assign(window, { __gyeSearch: places });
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
  let reliefHere = (): void => {};
  const reliefBytes = new Promise<void>((resolve) => (reliefHere = resolve));
  const reliefJob = Heightmap.load(manifestUrl, manifest.heightmap, reliefHere);
  // Si falla, lo dice quien lo espera más abajo.
  reliefJob.catch(() => {});
  // Todo lo que hace falta para entrar baja por tandas, en el orden en que da trabajo: con el relieve (lo pide index.html) se
  // arma la ciudad; las calles, que pesan lo que todo eso junto, van al final. Detrás va lo cercano, en el orden en que se
  // usa: la red no se queda quieta.
  const { traffic: lanes, parking: spots, walks: paths, fit: fitFiles } = manifest;
  const { file: overviewFile } = game.imagery.overview;
  const { first: smallColor, color: wholeColor, surface } = materialsConfig.files;
  const [atWorld, atPage] = [manifestUrl, document.baseURI].map((base) => (file: string | undefined) => (file ? [new URL(file, base).href] : []));
  fetchAhead(
    [
      [manifest.places?.zones, manifest.water?.url, manifest.bridges?.url, manifest.lamps?.url].flatMap(atWorld),
      [overviewFile ? firstPart(overviewFile) : undefined, firstCharacter.modelConfig.publicUrl, splits(wholeColor) ? firstPart(wholeColor) : smallColor].flatMap(atPage),
      // Las casas con relieve miran por dónde se camina.
      [paths?.url, `../streets/${fitFiles?.first ?? 'fit.bin'}`].flatMap(atWorld),
      [
        ...[fitFiles && `../streets/${fitFiles.rest}`, lanes?.url].flatMap(atWorld),
        ...atPage(vehiclesConfig.skin.file),
        ...atWorld(spots?.url),
        ...atPage(lastPart(wholeColor)),
        ...[firstPart(surface), splits(surface) ? lastPart(surface) : undefined].flatMap(atPage),
        ...(paths ? [peopleConfig.files.mesh, peopleConfig.files.bones, peopleConfig.files.color].flatMap(atPage) : []),
        ...atPage(overviewFile && splits(overviewFile) ? lastPart(overviewFile) : undefined),
      ],
    ],
    gate.downloads,
    Promise.race([reliefBytes, reliefJob]),
    downloadAside,
  );
  // Dónde termina cada calzada y va lo que se planta en las veredas; sin el archivo, lo que digan los datos.
  const fitJob = StreetFit.load(manifestUrl, manifest).catch((err: unknown) => (console.warn('[streets] falta correr npm run streets:', err), null));

  stage('renderer');
  await turn.ready;
  const renderer = await createRenderer(container, game.render, timesTheCard(game.quality.gpuTimer));
  const oneByOne = !(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
  bootGuard.renderer = oneByOne ? 'WebGL2' : 'WebGPU';
  const cardLog = new CardLog(renderer, game.bootGuard.errorLength);
  // three.js solo avisa de una pérdida que nadie pidió (no al soltar el renderer).
  let graphicsLost = false;
  const markLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info) => {
    markLost.call(renderer, info);
    if (graphicsLost) return;
    graphicsLost = true;
    void renderer.setAnimationLoop(null);
    showGraphicsLost([info.reason, info.message].filter(Boolean).join(': '));
  };
  turn.onGone(() => {
    graphicsLost = true;
    void renderer.setAnimationLoop(null);
    letGo(renderer);
    showElsewhere();
  });
  showPrevious();
  stage('world');
  const scene = new THREE.Scene();
  // Con ella encendida, three.js recalcula en cada cuadro el lugar de todo lo que hay adentro, aunque nada se mueva.
  scene.matrixAutoUpdate = false;
  const camera = new THREE.PerspectiveCamera(
    game.render.fov,
    container.clientWidth / container.clientHeight,
    game.render.near,
    game.render.far,
  );
  // Hora del día (mañana, mediodía, tarde, noche): el sol y la luna reales sobre la ciudad.
  const daytime = new TimeOfDay(game.render.timeOfDay, manifest.origin.lat, manifest.origin.lon);
  const env = new Environment(scene, renderer, game.render, manifest.origin, daytime.celestial, daytime.instant);
  const gpuTimer = timesTheCard(game.quality.gpuTimer) ? new GpuTimer(renderer) : null;
  const cockpit = new Cockpit(game.render.cockpit, scene, env.sun.shadow);
  // El frame puede tener dos pasadas (mundo y cabina): las estadísticas se reinician por frame.
  renderer.info.autoReset = false;
  // Antes de compilar cualquier material: decide en qué imagen se dibuja el mundo.
  const post = game.render.post.enabled ? new Post(renderer, game.render.post, game.render.grading) : null;
  const quality: Quality = post
    ? new AdaptiveQuality(renderer, post, env.sun, game.quality, game.render.maxPixelRatio, gpuTimer)
    : new SteadyQuality(renderer, env.sun, game.quality, game.render.maxPixelRatio, gpuTimer, game);
  const geo = new GeoFrame(manifest);
  const budget = new FrameBudget(game.frameBudget, 1000 / game.render.frameCap.maxFps);
  const uploads = new Uploads(renderer, budget);
  const flight = new InFlight(game.streaming.atOnce);
  const imagery = new Imagery(manifest, geo, game.imagery, renderer, uploads, flight);
  // Punto de partida: ?lat=&lon= en la URL (un link compartido), o donde quedaste la última
  // vez, o el spawn del manifest, o el centro.
  const lastPlace = new LastPlace(game.resume);
  const fromUrl =
    params.has('lat') && params.has('lon') ? geo.toLocal(Number(params.get('lat')), Number(params.get('lon'))) : null;
  const linked = fromUrl && geo.contains(fromUrl.x, fromUrl.z) ? fromUrl : null;
  const saved = linked ? null : lastPlace.load();
  const resume = saved && geo.contains(saved.x, saved.z) ? saved : null;
  const start = linked ?? resume ?? manifest.spawn ?? { x: 0, z: 0 };
  // Los que arman la ciudad se abren ya: cuando haya qué pedirles, están listos.
  const crews = { roads: manifest.roads ? roadCrew(game.streaming.roadWorkers) : [], buildings: buildingCrew(game.streaming.workers) };
  lendAhead([paths?.url, manifest.bridges?.url, manifest.lamps?.url].flatMap(atWorld), crews.buildings, async (url) => (await insist(url)).blob());
  const canSwitch = roster.list.length > 1;

  // Lo único que se carga completo al inicio: relieve, vista general, agua y el personaje elegido
  // (los demás personajes se descargan la primera vez que se eligen).
  const w = game.loading.weights;
  const loadingLabel = game.loading.label.replace('{world}', manifest.name);
  let progress = 0;
  /** Lo que falta hasta la primera imagen; el resto de la barra es de lo cercano (ver `uncover`). */
  const tell = (share: number, label: string): void => hud.setLoading(share * gate.barBefore, label);
  const step = <T>(weight: number, job: Promise<T>): Promise<T> =>
    job.then((value) => {
      progress += weight;
      tell(progress, loadingLabel);
      return value;
    });
  hud.setLoading(0, loadingLabel);
  // Zonas con su propio suelo, más fino que el relieve (config/grounds/): ahí no va nada de los datos.
  const grounds = loadGrounds();
  const clearedByPlaces = Monuments.clearedTest(game.monuments, geo);
  let tunnels!: Tunnels;
  const heightmapJob = reliefJob.then((hm) => {
    hm.sink(grounds.river);
    for (const { file } of grounds.zones) for (const { ring, height, margin } of file.even ?? []) hm.even(ring, height, margin);
    // Los túneles quitan el relieve en sus rampas y bocas: sus zonas van antes de armar nada.
    tunnels = new Tunnels(hm);
    grounds.add(tunnels.zones());
    hm.grounds = grounds;
    return hm;
  });
  // Barandas, pasarelas, cubiertas y faroles de esas zonas (config/grounds/structures/).
  const structuresJob = heightmapJob.then((hm) => new Structures(hm, manifest.waterLevel));
  // Lugares icónicos: reemplazan a los edificios de los datos en su huella. Solo necesitan el relieve: con internet lento
  // se arman mientras bajan las calles; si ya llegaron, más abajo, con los workers trabajando.
  const buildMonuments = (hm: Heightmap): Monuments => {
    tunnels.build(game.monuments.signs);
    return new Monuments(game.monuments, geo, hm, manifest.waterLevel, game.render.fog);
  };
  let streetsHere = false;
  void fitJob.then(() => (streetsHere = true));
  const earlyMonuments = structuresJob.then(giveWay).then(async () => (streetsHere ? null : buildMonuments(await heightmapJob)));
  // Si falla, lo dice quien lo espera más abajo.
  earlyMonuments.catch(() => {});
  // Puentes: su geometría necesita el relieve (pilas, rampas) y sus postes van al alumbrado.
  const own = Monuments.fromBridges(game.monuments);
  const crossings = Monuments.footbridges(game.monuments, geo);
  const ownDecks = [...crossings.map((c) => c.at), ...own.decks];
  const bridgesJob = heightmapJob.then((hm) => Bridges.load(manifestUrl, manifest, game.bridges, game.roads, hm, ownDecks, own.posts, own.opens));
  const overviewJob = again(() => imagery.loadOverview(manifestUrl));
  const districtsJob = loadDistricts(districtsConfig, manifestUrl, manifest);
  const sky = new SkyOcclusion(manifestUrl, manifest, game.render.lighting.skyOcclusion, uploads, flight);
  let openStreets = (_: StreetFit | null): void => {};
  /** Dónde termina cada calzada, para las calles: cuando ya escuchan todos los que se arman con ellas. */
  const edges = new Promise<StreetFit | null>((resolve) => (openStreets = resolve));
  let edgesNow: StreetFit | null = null;
  void fitJob.then((fit) => (edgesNow = fit));
  // Los programas del suelo y de las casas son los más largos: se piden con una pieza vacía apenas está la vista
  // general, y la tarjeta los compila mientras llega el resto y se arma la ciudad. Con el respaldo van de a uno, después.
  const samplesJob = overviewJob.then(async () => {
    const ask = (sample: THREE.Object3D): Promise<void> => askUnseen(renderer, sample, camera, scene);
    const horizon = oneByOne ? null : skylineSample(game.buildings, manifest, imagery, sky);
    const asked = horizon ? [ask(horizon), ask(blockSample(game.buildings, manifest, imagery, sky))] : [];
    // Los detalles de cerca de las casas llegan al final, y la entrada los esperaba.
    if (horizon && game.buildings.relief.enabled) asked.push(ask(housesSample(game.buildings, manifest, imagery, sky)));
    const roads = new Roads(manifestUrl, manifest, game.roads, game.streaming, uploads, crews.roads, flight, edges);
    if (horizon) asked.push(ask(groundSample(game.terrain, manifest, imagery, roads, sky)));
    await Promise.all(asked);
    return { roads, horizon };
  });
  // Si falla, lo dice quien lo espera más abajo.
  samplesJob.catch(() => {});
  let enter = (): void => {};
  const entered = new Promise<void>((resolve) => (enter = resolve));
  // El dibujo del suelo se pide con lo primero: después, mientras se arma la ciudad y se compilan los shaders, lo que
  // avisa un worker espera varios segundos su turno, y se entraba con el asfalto liso.
  const gateOf = (): { open: () => void; opened: Promise<void> } => {
    let open = (): void => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  const [turnOf, doneOf] = [0, 1].map(() => ({ color: gateOf(), surface: gateOf(), fine: gateOf() }));
  const materials = again(() =>
    loadMaterials(renderer, uploads, { color: turnOf.color.opened, surface: turnOf.surface.opened, fine: turnOf.fine.opened }, (step) => doneOf[step].open()),
  ).catch((err: unknown) => console.error('Materiales:', err));
  /** Da su turno a un paso de los materiales, y espera a que termine (o a que ya no vaya a llegar). */
  const bringMaterials = (step: MaterialStep): Promise<void> => {
    turnOf[step].open();
    return Promise.race([doneOf[step].opened, materials]);
  };
  // Con lo primero que llega se arma casi toda la ciudad. Las calles son lo que más pesa y lo último: hasta tenerlas falta
  // lo de las veredas, los cables y los postes.
  const cityJob = Promise.all([
    step(w.heightmap, heightmapJob),
    step(w.overview, overviewJob),
    step(w.water, Water.load(manifestUrl, manifest, game.water, grounds.river)),
    step(w.avatar, again(() => roster.avatar(firstCharacter))),
    step(w.bridges, bridgesJob),
  ]);
  const streetsJob = Promise.all([
    // Alumbrado público (necesita el relieve para el pie de cada poste, y los de los puentes). Las
    // calles modeladas ponen sus faroles en lugar de los postes de los datos.
    step(
      w.lamps,
      Promise.all([heightmapJob, bridgesJob, fitJob, structuresJob]).then(([hm, deck, edges, built]) =>
        StreetLamps.load(
          manifestUrl,
          manifest,
          hm,
          game.render.lighting.streetLights,
          game.render.fog,
          tunnels.lamps(deck?.lamps ?? null),
          {
            lanterns: avenueLights.lanterns(game.avenuePoles, (x, z) => hm.sample(x, z), built.lanterns(Monuments.lanterns(game.monuments, geo, hm))),
            cleared: (x, z, height) => clearedByPlaces(x, z) || grounds.lampless(x, z) || avenueLights.cleared(game.avenuePoles, x, z) || !!deck?.pierced(x, z, height),
          },
          edges,
        ).then((it) => {
          // Con los postes ya se sabe cuánto alumbran los tableros: es una cuenta larga, y se hace en un worker.
          if (it && deck) it.askDecks(deck.nightJob(it.data, game.render.lighting.streetLights));
          return it;
        }),
      ),
    ),
    fitJob,
  ]);
  // Si falla, lo dice quien lo espera más abajo.
  streetsJob.catch(() => {});
  const [heightmap, overview, water, , bridges] = await cityJob;
  const structures = await structuresJob;
  structures.castWith(env.cityShadow);
  scene.add(structures.group);
  if (bridges) bridges.others = structures;
  const firstAvatar = await roster.avatar(firstCharacter);
  stage('city');
  const { roads, horizon } = await samplesJob;
  const placed = await earlyMonuments;
  const districts = await districtsJob;
  // Lo de alrededor del punto de partida se pide antes de armar nada: los workers trabajan mientras aquí se hace el resto.
  // No se pone nada antes del próximo turno, así que quien escucha a los edificios tiene hasta ahí para apuntarse. Las calles se
  // bajan ya y se arman desde `openStreets`.
  const exclusions = Monuments.exclusions(game.monuments, geo);
  const flatRing = (ring: { x: number; z: number }[]): number[] => ring.flatMap((p) => [p.x, p.z]);
  roads.setDistricts(districts, {
    circles: exclusions,
    polygons: [...Monuments.clearings(game.monuments, geo), ...grounds.outlines(false)].map(flatRing),
    flush: grounds.outlines(true).map(flatRing),
    spans: bridges?.footings(2) ?? [],
  });
  void roads.ensure(start.x, start.z, game.streaming.prepareRoads);
  const buildings = new Buildings(
    manifestUrl,
    manifest,
    imagery,
    sky,
    env.cityShadow,
    game.buildings,
    game.streaming,
    game.collision.gridCell,
    heightmap,
    uploads,
    budget,
    crews.buildings,
    {
      zones: game.buildings.zones.map((z) => ({ ...geo.toLocal(z.lat, z.lon), radius: z.radius, palette: z.palette })),
      exclude: exclusions,
      excludeAreas: [...Monuments.clearings(game.monuments, geo), ...grounds.emptied],
      seats: grounds.seats,
      quiet: grounds.quiet,
      blocks: cityBlocks(blocks, geo),
      portales: {
        polygon: game.buildings.facade.portales.polygon.map(([lat, lon]) => geo.toLocal(lat, lon)),
        minHeight: game.buildings.facade.portales.minHeight,
        minArea: game.buildings.facade.portales.minArea,
        probability: game.buildings.facade.portales.probability,
      },
      measured: PhotoFacades.measured(game.facades, geo),
      relief: game.buildings.relief.enabled
        ? {
            cfg: game.buildings.relief,
            tanks: game.buildings.waterTanks,
            photos: PhotoFacades.walls(game.facades, geo),
          }
        : null,
      districts,
    },
    (x, z, pad) => !!edgesNow && edgesNow.roadway(x, z, pad),
  );
  void buildings.ensure(start.x, start.z, game.streaming.prepareRadius);
  const terrain = new Terrain(manifest, heightmap, imagery, roads, sky, game.terrain, game.streaming, uploads);
  terrain.buildFar(overview);
  const { size: chunkSize, nx, nz, xmin, zmin } = manifest.chunks;
  const wholeMap = { x0: xmin, z0: zmin, width: nx * chunkSize, depth: nz * chunkSize };
  water.setPhoto(overview, wholeMap);
  const groundScene = new GroundScene(heightmap, game.water, water.maps, game.streaming.terrainRadius + game.streaming.terrainHysteresis);
  const monuments = placed ?? buildMonuments(heightmap);
  scene.add(terrain.group, water.group, groundScene.group, tunnels.group);
  scene.add(monuments.group);
  water.setBed(heightmap, [
    ...(bridges?.columns ?? []),
    ...exclusions.map(({ x, z, radius }) => ({ x, z, r: radius })),
    ...(manifest.aerialways?.lines ?? []).flatMap((line) => line.points.map(([, x, z]) => ({ x, z, r: game.water.hyacinth.towerRadius }))),
  ]);
  heightmap.rise = (x, z) => (grounds.covers(x, z) ? 0 : roads.riseAt(x, z));
  for (const monument of monuments.group.children) batchStill(monument);
  const avenueWalls = new AvenueWalls(game.avenueWalls, monuments.material, (x, z) => heightmap.sample(x, z));
  const avenuePoles = new AvenuePoles(game.avenuePoles, game.overheadWires, monuments.material, (x, z) => heightmap.sample(x, z));
  scene.add(avenueWalls.group, avenuePoles.group);
  const nearFirst = new NearFirst([...groundScene.unseen, ...structures.unseen, ...monuments.unseen, ...avenueWalls.unseen, ...avenuePoles.unseen], budget, game.streaming.placesHysteresis, game.streaming.placesKept);
  dropSpares();
  // Autos estacionados (se cargan ya jugando, más abajo): también son obstáculos.
  let parkedCars: ParkedCars | null = null;
  roads.onChange((i, j) => {
    const { size, xmin, zmin } = manifest.chunks;
    buildings.relief.settle(xmin + i * size, zmin + j * size, size);
    parkedCars?.settle(i, j);
  });
  scene.add(buildings.group);
  buildings.index.onAdd = (records) => water.addBuildings(records);
  buildings.relief.details = !oneByOne;
  // Los macizos de los monumentos (el Palacio Municipal) se trepan y se caminan como edificios.
  buildings.index.addChunk(MONUMENT_CHUNK, monuments.records);
  // Fachadas con foto: se bajan al acercarse a su zona.
  const facades = new PhotoFacades(geo, buildings.index, game.facades, renderer.getMaxAnisotropy(), uploads, game.buildings.relief.enabled ? game.buildings.relief.sink : 0, game.buildings.relief.enabled, (mesh) =>
    compileUnseen(renderer, mesh, camera, scene),
  );
  scene.add(facades.group);
  buildings.relief.prepare = (mesh) => compileUnseen(renderer, mesh, camera, scene);
  // Lo que las casas digan antes de que haya postes, para después.
  const lanterns: Parameters<Buildings['onLanterns']>[] = [];
  buildings.onLanterns = (...told) => lanterns.push(told);
  const paint = (): void => {
    // Un programa que falta no detiene la imagen: lo suyo aparece unos cuadros después.
    const drawWorld = (): void => renderer.render(scene, camera);
    const drawCockpit = (): void => cockpit.render(renderer, scene, camera);
    if (post) post.render(camera, drawWorld, drawCockpit);
    else if (cockpit.active) drawToCanvas(drawWorld, drawCockpit);
    else drawToCanvas(drawWorld);
    gpuTimer?.end();
  };
  /**
   * Safari termina cada programa en su primer dibujo (render/firstDraws.ts): se dibuja lo que ya está puesto mientras baja
   * el resto, y al final solo se estrena lo que faltaba.
   */
  let playing = false;
  const rehearse = async (): Promise<void> => {
    camera.position.set(start.x, heightmap.sample(start.x, start.z) + game.camera.minDistance, start.z);
    for (await nextFrame(); !playing; await nextFrame()) {
      fitScreen(camera, renderer);
      env.update(0, camera, game.camera.minDistance);
      drawUnseen(scene, paint);
    }
  };
  // Aerovía: torres, cables y cabinas que recorren la línea real a su velocidad. Sale entera de la configuración y del manifest.
  let cableCars: Promise<Aerialways | null> | null = null;
  const cableway = (): Promise<Aerialways | null> => (cableCars ??= Aerialways.load(manifest, game.aerialways, game.render.fog));
  /** Lo de alrededor de la llegada que se arma al hacer falta (los lugares, su suelo). */
  let placesHere: Promise<void> = Promise.resolve();
  // Mientras llegan las calles se hace todo lo que no las necesita, y se piden los programas de lo que ya está puesto: detrás
  // de la pantalla hacen falta todos.
  if (gate.early && !streetsHere) {
    placesHere = nearFirst.around(start.x, start.z);
    if (!oneByOne) {
      for (const it of [monuments, groundScene, structures, avenueWalls, avenuePoles]) void compileUnseen(renderer, it.group, camera, scene);
      if (gate.rehearse && debutsAreSlow()) void rehearse().catch((err: unknown) => console.warn('[entrada]', err));
    }
    void placesHere.then(shapeVehicles).then(cableway).catch((err: unknown) => console.warn('[entrada]', err));
  }
  const [lamps, fit] = await streetsJob;
  const trees = new Trees(
    manifestUrl,
    manifest,
    game.trees,
    game.streaming,
    env.cityShadow,
    uploads,
    flight,
    (x, z, top) => (bridges ? bridges.deckAt(x, z, top) > -Infinity : false) || monuments.occupied(x, z) || monuments.cleared(x, z) || grounds.taken(x, z) || avenueWalls.on(x, z),
    fit,
  );
  trees.more = (i, j) => avenueWalls.trees(i, j);
  // Los árboles de las veredas de las calles modeladas (siempre cargados).
  trees.addFixed(monuments.streetTrees);
  scene.add(trees.group);
  // Lo que se ve en cualquier vereda y los datos no traen: arbolitos, basura, tachos y macetas.
  const bridged = (x: number, z: number): boolean => (bridges ? bridges.deckAt(x, z, heightmap.sample(x, z) + 8) > -Infinity : false);
  const modeled = (x: number, z: number): boolean => monuments.occupied(x, z) || monuments.cleared(x, z) || grounds.taken(x, z) || bridged(x, z);
  const clutter = new StreetClutter({
    trees,
    index: buildings.index,
    chunks: manifest.chunks,
    shadow: env.cityShadow,
    lamps: lamps?.data ?? null,
    ground: (x, z) => heightmap.ground(x, z),
    built: (x, z) => buildings.settled(x, z),
    taken: modeled,
    bridged,
  });
  roads.onChange((i, j, layer) => clutter.set(i, j, layer?.spots ?? null));
  scene.add(clutter.group);
  if (lamps) {
    scene.add(lamps.group);
    buildings.onLanterns = (chunk, list) => lamps.setLanterns(chunk, list);
    for (const told of lanterns) lamps.setLanterns(...told);
  }
  openStreets(fit);
  // Ya escuchan todos: desde aquí se cede el turno cada tanto. En Safari los workers no bajan nada si no, y en ninguno arrancan.
  await giveWay();
  let traffic: Traffic | null = null;
  /** La red de calles ya llegó, o no se pudo cargar. */
  let trafficTried = !manifest.traffic;
  const curbSide = new CurbSide(roads, buildings.index, modeled, game.roads.crosswalk.length / 2 + 0.6, fit);
  const wires =
    lamps && districts
      ? new OverheadWires(lamps.data, game.overheadWires, {
          buildings: buildings.index,
          district: districtFinder(districts),
          uploads,
          shadow: env.cityShadow,
          concrete: concretePole(game.render.lighting.streetLights.poles),
          ground: (x, z) => heightmap.ground(x, z),
          curb: curbSide,
          streets: () => traffic?.net ?? null,
          ready: (x, z) => trafficTried && buildings.settled(x, z) && roads.surfaceAt(x, z) !== null,
          clear: (x, z) => grounds.poleless(x, z) || avenueWalls.wireless(x, z),
          deck: (x, z) => bridges?.deckAt(x, z, Infinity) ?? -Infinity,
          bare: (x, z) => grounds.wireless(x, z) || avenueWalls.wireless(x, z) || game.overheadWires.bare.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) < r),
        })
      : null;
  if (wires) scene.add(wires.group);
  // Paraderos, puestos con sombrilla, señales y carteles.
  const character =
    wires && districts
      ? new StreetCharacter({
          curb: curbSide,
          buildings: buildings.index,
          district: districtFinder(districts),
          streets: () => traffic?.net ?? null,
          posts: wires.line,
          ground: (x, z) => heightmap.ground(x, z),
          busy: (x, z, reach) => {
            const { size, xmin, zmin } = manifest.chunks;
            return clutter.blocks(x, z) || trees.hasNear(Math.floor((x - xmin) / size), Math.floor((z - zmin) / size), x, z, reach);
          },
          ready: (i, j) => {
            const size = game.overheadWires.cell;
            return wires.ready(i, j) && [0, 1].every((a) => [0, 1].every((b) => clutter.settled((i + a) * size, (j + b) * size)));
          },
          shadow: env.cityShadow,
          uploads,
        })
      : null;
  if (character) scene.add(character.group);
  if (bridges) {
    scene.add(bridges.group);
    if (lamps) {
      // El aviso del worker puede estar esperando su turno. Si todavía no termina, la cuenta se hace aquí.
      await giveWay();
      bridges.bakeNight(lamps.takeDecks() ?? lightDecks(bridges.nightJob(lamps.data, game.render.lighting.streetLights)));
    }
    markStill(bridges.group);
    batchStill(bridges.group);
    const boards = hangBoards(bridges, game.monuments.signs, heightmap);
    if (boards) {
      sendOnce(boards.geometry);
      markStill(boards);
      scene.add(boards);
    }
    await giveWay();
  }
  // Palmeras de los malecones (junto a la baranda de los muelles) y de los retiros de las calles modeladas.
  // Una de muelle que atravesaría el puente que le pasa por encima, no va.
  const palmList = [...(bridges?.palms ?? []).filter((p) => !monuments.cleared(p[0], p[1]) && !bridges?.pierced(p[0], p[1], p[3], p[2])), ...monuments.streetPalms];
  const palms = palmList.length ? new Palms(palmList, game.palms) : null;
  if (palms) scene.add(palms.group);
  // Plantas de las zonas con suelo propio (config/plants.json).
  const plants = new Plants(heightmap, uploads);
  scene.add(plants.group);
  // Reflejos en el río de noche: los postes de las orillas y los puentes, y los LED de La Perla
  // (que giran y cambian de color).
  const glints = lamps
    ? new WaterGlints(
        lamps.data,
        heightmap,
        manifest.waterLevel + game.water.offset,
        { cfg: game.water, maps: water.maps },
        game.render.lighting.streetLights,
        game.render.fog,
        monuments.reflectedCount,
      )
    : null;
  if (glints) scene.add(glints.group);
  await giveWay();

  const outer = game.terrain.outerGround;
  const outerGround = new THREE.Mesh(
    new THREE.PlaneGeometry(outer.size, outer.size).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: outer.color, roughness: 1 }),
  );
  outerGround.position.y = manifest.waterLevel - outer.depthBelowWater;
  outerGround.receiveShadow = true;
  scene.add(outerGround);

  /** Barandas, muros, monumentos y troncos de la ribera, menos lo que `pass` deja atravesar; adentro de un túnel, solo sus paredes. */
  const wallTop = (x: number, z: number, y: number, pass: Pass | null = null): number => {
    if (tunnels.inside(x, z, y)) return tunnels.wallTop(x, z, y);
    return Math.max(
      bridges ? bridges.wallTop(x, z, y, pass) : -Infinity,
      monuments.wallTop(x, z, y, pass),
      tunnels.wallTop(x, z, y),
      plants.wallTop(x, z, y, pass),
      avenueWalls.wallTop(x, z, y),
      // Los muros de las zonas con suelo propio: su piso de arriba no se alcanza de un paso. Las rampas de los túneles ponen los suyos.
      grounds.taken(x, z) && tunnels.curbAt(x, z, y) === null ? heightmap.ground(x, z) : -Infinity,
    );
  };
  const world: WorldQuery = {
    terrainAt: (x, z, y) => {
      // Donde hay un túnel hay dos suelos: el de adentro, para quien va a su altura, y el de arriba.
      const floor = y === undefined ? NaN : tunnels.standAt(x, z, y);
      return Number.isNaN(floor) ? heightmap.ground(x, z) : floor;
    },
    curbAt: (x, z, y) => tunnels.curbAt(x, z, y) ?? heightmap.rise(x, z),
    buildingAt: (x, z, y) => (y !== undefined && tunnels.inside(x, z, y) ? null : buildings.index.at(x, z, y)),
    ceilingAt: (x, z, y) => Math.min(tunnels.ceilingAt(x, z, y), buildings.index.ceilingAt(x, z, y)),
    surfaceAt: (x, z, y) => (y !== undefined && tunnels.inside(x, z, y) ? 'concrete' : roads.surfaceAt(x, z)),
    deckAt: (x, z, maxY, hit) => {
      const other = monuments.deckAt(x, z, maxY, bridges ? bridges.deckAt(x, z, maxY, hit) : -Infinity, hit);
      const slab = tunnels.deckAt(x, z, maxY);
      if (slab <= other) return other;
      if (hit) hit.surface = 'concrete';
      return slab;
    },
    wallTop: (x, z, y, pass) => Math.max(wallTop(x, z, y, pass), parkedCars && !tunnels.inside(x, z, y) ? parkedCars.topAt(x, z, pass) : -Infinity),
    waterLevel: manifest.waterLevel,
    waterAt: (x, z) => water.levelAt(x, z),
    clampToWorld: (x, z) => geo.clamp(x, z, game.player.worldMargin),
  };
  const settings = new Settings(game.settings);
  /** Lo que atraviesan con los choques apagados quien va a pie y el carro. */
  const onFoot = new Passage();
  const byCar = new Passage();
  const walked: WorldQuery = { ...world, wallTop: (x, z, y) => world.wallTop(x, z, y, onFoot.now) };
  const player = new PlayerController(walked, game.player, game.glider, firstCharacter);
  const controls = new Controls(new Input(container), game.controls);
  const touch = new TouchControls(game.touch, controls, container, element('touch'));
  const around = new Surroundings(
    game.vehicles.car.crash.solids,
    () => [trees, lamps, avenuePoles, wires?.line ?? null, character, palms, parkedCars, traffic?.posts ?? null],
    () => [traffic],
  );
  const driving = new Driving(game.vehicles.car, walked, scene, {
    // Los estacionados van con su forma exacta: no se preguntan otra vez punto por punto.
    world: { ...world, wallTop },
    around,
    passage: byCar,
    street: (x, z, reach) => (traffic ? traffic.lanesNear(x, z, reach).filter((p) => !traffic!.busy(p.x, p.z, game.vehicles.car.crash.rescue.apart)) : []),
    rescued: () => {
      follow.snap();
      hud.toast('De vuelta a la calle');
    },
    dark: (x, z, y) => tunnels.shade(x, z, y),
  });

  /** El jugador a pie como caja, con lo que mira hacia adelante. */
  const walkerBox: Solid = { ...newSolid(), halfLength: game.player.probeDistance + game.player.maxStride, halfWidth: game.player.probeDistance + game.player.maxStride };
  const walkerShape = (): Solid => Object.assign(walkerBox, { x: player.position.x, z: player.position.z });
  const nearby = new Solids();
  /** Un ajuste de choques cambió: se nota ya mismo, y lo que alguien tenía encima lo deja salir antes de volver a ser sólido. */
  const setCollision = (id: string, on: boolean): void => {
    if (id === 'people') {
      if (on) pedestrians?.notice(trafficObstacles(0));
      return;
    }
    if (id !== 'cars' && id !== 'props') return;
    const kind: SolidKind = id;
    for (const [passage, body] of [[onFoot, walkerShape()], [byCar, driving.car?.shape ?? null]] as const) {
      if (!on) passage.open(kind);
      else {
        if (body) around.all(body.x, body.z, [monuments, structures.walk, plants], nearby);
        else nearby.clear();
        passage.close(kind, body ?? walkerBox, nearby);
      }
    }
  };
  for (const { id } of settings.options()) if (!settings.on(id)) setCollision(id, false);
  settings.onChange(setCollision);
  const wetStreets = new WetStreets(lamps, buildings.index, trees, game.render.lighting.streetLights);
  const rain = (): void => {
    lighting.uWet.value = settings.on('rain') ? 1 : 0;
  };
  rain();
  settings.onChange(rain);

  // Personaje visible: cada modelo lleva su propia ala delta (el trapecio depende de su altura).
  const gliders = new Map<Avatar, THREE.Group>();
  let avatar = firstAvatar;
  const gliderOf = (a: Avatar): THREE.Group => {
    let g = gliders.get(a);
    if (!g) {
      g = createGlider(game.glider, a.height);
      g.visible = false;
      a.root.add(g);
      gliders.set(a, g);
    }
    return g;
  };
  scene.add(avatar.root);

  /** Qué botones táctiles corresponden a lo que está haciendo el jugador. */
  const touchContext = (): TouchContext => {
    if (driving.active) return 'drive';
    if (player.mode === 'glide') return 'glide';
    if (player.mode === 'climb') return 'climb';
    return 'walk';
  };

  let legendKey = '';
  const refreshLegend = (): void => {
    const key = `${player.character.id}:${driving.active}`;
    if (key === legendKey) return;
    legendKey = key;
    hud.setLegend(legendFor(controls, player.character, driving.active ? driving.car : null, canSwitch));
  };
  refreshLegend();
  hud.setSpeedKeys(controls.label('speedDown'), controls.label('speedUp'));
  /** En pausa el mundo no se redibuja: algo cambió a la vista (la hora, la ventana) y hay que mostrarlo. */
  let needsRender = false;
  daytime.onChange((preset) => {
    pauseMenu.setTime(preset.id);
    hud.toast(preset.label);
    env.beginTransition(daytime.celestial, daytime.instant, daytime.target, daytime.destination);
    if (!daytime.moving) {
      env.apply(daytime.celestial, daytime.instant);
      env.blend(1);
    }
    // En pausa el mundo no se redibuja solo: el cielo nuevo hay que mostrarlo.
    needsRender = true;
  });

  let switching = false;
  const switchCharacter = async (): Promise<void> => {
    if (switching || !canSwitch) return;
    if (driving.active) {
      hud.toast('Bájate del carro para cambiar de personaje');
      return;
    }
    switching = true;
    const next = roster.after(player.character);
    const slow = window.setTimeout(() => hud.toast(`Cargando ${next.name}…`), 150);
    try {
      const nextAvatar = await roster.avatar(next);
      // Con sus shaders listos (también los de sombra) antes de aparecer.
      gliderOf(nextAvatar);
      if (nextAvatar !== avatar && !nextAvatar.root.parent) {
        await uploads.textures(nextAvatar.textures());
        await uploads.tree(nextAvatar.root);
        await compileUnseen(renderer, nextAvatar.root, camera, scene);
        await warmShadowPrograms(renderer, camera, [nextAvatar.root], game.prewarm.shadowMapSize);
      }
      if (driving.active) return;
      avatar.root.removeFromParent();
      avatar = nextAvatar;
      scene.add(avatar.root);
      player.setCharacter(next);
      roster.remember(next);
      hud.toast(next.name);
      refreshLegend();
      pauseMenu.setControls(touch.isEnabled ? game.touch.help : controlSections(controls, player.character, canSwitch, settings));
    } catch (err) {
      console.error(err);
      hud.toast(`No se pudo cargar ${next.name}`);
    } finally {
      window.clearTimeout(slow);
      switching = false;
    }
  };

  /** Superficie visible en (x, z): techo, terreno o agua, lo que esté más alto. */
  const surfaceAt = (x: number, z: number, y = Infinity): number => {
    const floor = tunnels.floorAt(x, z, y);
    if (!Number.isNaN(floor)) return floor;
    const b = buildings.index.at(x, z, y);
    return Math.max(heightmap.ground(x, z), tunnels.deckAt(x, z, y), water.levelAt(x, z), b ? roofTop(b, x, z) : -Infinity);
  };
  const follow = new FollowCamera(camera, game.camera, surfaceAt, (x, z, y) => {
    const b = tunnels.inside(x, z, y) ? null : buildings.index.at(x, z, y);
    return Math.max(b ? roofTop(b, x, z) : -Infinity, monuments.wallTop(x, z, y), tunnels.wallTop(x, z, y));
  }, (at, target) => tunnels.keepClear(at, target));
  const marker = new DestinationMarker(game.destinationMarker);
  scene.add(marker.group);

  const course = new Course(game.streaming);
  /** Viajes en camino: mientras tanto no se carga ni se suelta nada alrededor del jugador, que borraría lo del destino. */
  let traveling = 0;
  /** El último viaje pedido: uno anterior que termina después no mueve al jugador ni suelta lo del nuevo. */
  let lastTrip = 0;
  /** Carga lo de alrededor de un punto antes de llegar (para caer en el techo correcto). Dice si nadie pidió otro mientras tanto. */
  const prepare = async (x: number, z: number): Promise<boolean> => {
    const trip = ++lastTrip;
    traveling++;
    try {
      // Primero las calles de donde se llega: sin ellas el suelo se ve liso y sin bordillos.
      const streets = roads.ensure(x, z, game.streaming.prepareRoads);
      const { prepareRadius } = game.streaming;
      const here = [streets, buildings.ensure(x, z, prepareRadius), terrain.ensure(x, z, prepareRadius), nearFirst.around(x, z, prepareRadius)];
      await budget.during(Promise.all(here).then(() => wires?.arrive(x, z)));
    } finally {
      traveling--;
    }
    if (trip !== lastTrip) return false;
    course.stop();
    terrain.update(x, z, course);
    imagery.update(x, z, 0, course);
    trees.update(x, z, course);
    roads.update(x, z, 0, course);
    sky.update(x, z, course);
    return true;
  };
  const roadway = new Set<string>(game.roads.drawOrder);
  const inStreet = { built: (x: number, z: number) => !!world.buildingAt(x, z), street: (x: number, z: number) => roadway.has(roads.surfaceAt(x, z) ?? '') };
  /** `street`: se llega a la calle y no al techo, con la cámara donde hay espacio (ver world/arrival.ts). */
  const teleport = async (toX: number, toZ: number, label?: string, street = false): Promise<boolean> => {
    if (!(await prepare(toX, toZ))) return false;
    const spot = street ? streetArrival(toX, toZ, follow.yaw, game.arrival, inStreet) : null;
    const { x, z } = spot ?? { x: toX, z: toZ };
    if (spot) {
      follow.yaw = spot.yaw;
      player.facing = spot.yaw;
    }
    if (driving.active && !driving.relocate(player, x, z, follow.yaw)) {
      player.teleport(x, z);
      hud.toast('El carro no cabe ahí: llegaste a pie');
    } else if (!driving.active) {
      player.teleport(x, z);
    }
    follow.snap();
    if (label) hud.toast(`→ ${label}`);
    return true;
  };

  // Mapa dibujado de la ciudad (minimapa y mapa grande): el agua ya está; los parques y las
  // calles (la red del tráfico) se suman apenas llegan.
  const mapLayers = new MapLayers(game.map, manifest);
  const tiles = budget.line('map tiles', 0.5, 3);
  mapLayers.setWater(water.polygons);
  MapLayers.loadParks(manifestUrl, manifest)
    .then((parks) => {
      if (parks) mapLayers.setParks(parks);
    })
    .catch((err: unknown) => console.error('[map]', err));
  const directory = placeDirectory(manifest, manifestUrl);
  const minimap = new Minimap(element('radar'), mapLayers, game.minimap, () => setScreen('map'));
  minimap.setPlaces(directory.entries);

  const search = new Search(manifest, geo, game.mapLinks, game.locale);
  /** Teletransporte a un destino buscado, dejando el pin en el punto exacto. */
  const goTo = async (x: number, z: number, label: string, street = false): Promise<void> => {
    if (!(await teleport(x, z, label, street))) return;
    marker.show(x, surfaceAt(x, z), z);
    minimap.setDestination({ x, z });
    bigMap.setDestination({ x, z });
  };
  /** Ir a un lugar desde la pausa o el mapa grande: se vuelve al juego y se viaja. */
  const travel = (x: number, z: number, label: string): void => {
    setScreen('play');
    void goTo(x, z, label);
  };

  // Pausa (Esc o P; también cuando el navegador suelta el mouse con Esc) y mapa grande (M): el
  // mundo se congela y deja de dibujarse (la GPU descansa) hasta volver al juego.
  type Screen = 'play' | 'pause' | 'map';
  let screen: Screen = 'play';
  /** A dónde vuelve el mapa grande al cerrarse (se abre jugando o desde la pausa). */
  let mapBack: Screen = 'play';
  /** Cuándo el navegador soltó el mouse: si además llega la tecla Esc, no es para seguir. */
  let lockLostAt = -Infinity;
  const pauseMenu = new PauseMenu(element('pause'), element('pause-menu'), {
    resume: () => setScreen('play'),
    openMap: () => setScreen('map'),
    goTo: (entry) => travel(entry.ax, entry.az, entry.name),
    selectTime: (id) => daytime.select(id),
    toast: (message) => hud.toast(message),
    leaveLight: activeProfiles.includes('light') ? () => bootGuard.reopen('normal') : null,
  });
  const bigMap = new BigMap(element('bigmap'), mapLayers, game.map, game.minimap, {
    goTo: (entry) => travel(entry.ax, entry.az, entry.name),
    teleport: (x, z) => {
      setScreen('play');
      void teleport(x, z, 'Teletransporte');
    },
    close: () => setScreen(mapBack),
    toLatLon: (x, z) => geo.toLatLon(x, z),
  });
  const mapPlayer = (): { x: number; z: number; facing: number; cameraYaw: number } => ({
    x: player.position.x,
    z: player.position.z,
    facing: player.facing,
    cameraYaw: follow.yaw,
  });
  /** Dónde estás, para la pestaña Compartir (y el link que abre el juego ahí). */
  let zoneName = manifest.name;
  const shareInfo = (): Parameters<PauseMenu['setShare']>[0] => {
    const ll = geo.toLatLon(player.position.x, player.position.z);
    const url = new URL(window.location.href);
    url.searchParams.set('lat', ll.lat.toFixed(6));
    url.searchParams.set('lon', ll.lon.toFixed(6));
    // El medidor es de quien mide, no de quien recibe el link.
    url.searchParams.delete('medir');
    const maps = game.hud.mapsUrl.replace('{lat}', ll.lat.toFixed(6)).replace('{lon}', ll.lon.toFixed(6));
    return { place: zoneName, lat: ll.lat, lon: ll.lon, link: url.toString(), mapsUrl: maps };
  };
  const setScreen = (next: Screen): void => {
    if (next === screen) return;
    if (next === 'map') mapBack = screen;
    screen = next;
    document.body.classList.toggle('paused', next !== 'play');
    document.body.classList.toggle('map-open', next === 'map');
    pauseMenu.show(next === 'pause');
    if (next === 'pause') {
      pauseMenu.refresh(player.position.x, player.position.z);
      pauseMenu.setShare(shareInfo());
    }
    if (next === 'map') bigMap.show(mapPlayer());
    else if (bigMap.isOpen) bigMap.hide();
    // Con el menú o el mapa, el mouse queda libre para usarlos (y se sueltan los controles táctiles).
    if (next !== 'play') controls.input.release();
    touch.setActive(next === 'play');
  };
  controls.input.onLockLost(() => {
    if (screen !== 'play') return;
    lockLostAt = performance.now();
    setScreen('pause');
  });
  // Un clic en la ciudad (el velo de la pausa lo deja pasar) sigue el juego y vuelve a capturar el mouse.
  container.addEventListener('pointerdown', () => {
    if (screen === 'pause') setScreen('play');
  });
  const clock = new Clock(element('clock'), () => daytime.cycle());
  const cards: Record<string, Omit<TimeCard, 'id' | 'label' | 'time'>> = game.hud.timeCards;
  pauseMenu.setWorldName(manifest.name, app.subtitle);
  pauseMenu.setPlaces(directory.categories, directory.entries);
  pauseMenu.setTimes(
    daytime.presets.map((preset) => {
      const card = cards[preset.id];
      if (!card) throw new Error(`config/game.json → hud.timeCards no tiene la hora "${preset.id}"`);
      return { id: preset.id, label: preset.label, time: preset.time, ...card };
    }),
    daytime.current.id,
  );
  pauseMenu.setControls(controlSections(controls, player.character, canSwitch, settings));
  const shortcuts = settings.shortcuts();
  pauseMenu.setSettings(settings, (action) => controls.label(action));
  pauseMenu.setCredits(app.name, app.about, app.source, [...manifest.attributions, ...app.attributions], PhotoFacades.credits(game.facades));
  bigMap.setPlaces(directory.categories, directory.entries);
  // Las teclas que se ven en el minimapa, el reloj, la pausa y el mapa salen de la config.
  for (const [id, action] of [
    ['map-key', 'map'],
    ['pause-map-key', 'map'],
    ['bigmap-key', 'map'],
    ['clock-key', 'timeOfDay'],
    ['pause-keys', 'pause'],
  ] as const) {
    element(id).textContent = controls.label(action);
  }
  touch.onEnable(() => {
    element('pause-hint').textContent = game.touch.pauseHint;
    pauseMenu.setControls(game.touch.help);
    if (matchMedia('(orientation: portrait)').matches) hud.toast(game.touch.portraitHint, game.touch.portraitHintMs);
  });

  hud.onSearch(async (query) => {
    const hit = await search.resolve(query);
    await goTo(hit.x, hit.z, hit.label, true);
    setScreen('play');
  });
  setupPlaceSearch(manifestUrl, manifest, search, () => player.position, (x, z, label) => {
    setScreen('play');
    return goTo(x, z, label);
  });
  const locateMs = game.geolocation.timeoutMs + game.geolocation.fallbackTimeoutMs;
  hud.onLocate(
    async () => {
      const { coords } = await currentPosition(game.geolocation, () =>
        hud.toast('Acepta el permiso de ubicación que te pide el navegador', locateMs),
      );
      const hit = search.fromDevice(coords.latitude, coords.longitude, coords.accuracy);
      await goTo(hit.x, hit.z, hit.label);
    },
    locateMs,
    game.geolocation.errorToastMs,
  );

  if (resume) {
    follow.yaw = resume.yaw;
    player.facing = resume.yaw;
  }
  tell(progress, 'Cargando los alrededores…');
  stage('around');
  // Los programas de la ciudad son los más largos: se piden con la primera pieza de cada clase, mientras llega el resto.
  const asked = new Set<unknown>();
  for (const group of oneByOne ? [terrain.group, buildings.relief.group] : [terrain.group, buildings.group, buildings.relief.group, trees.group]) {
    // El suelo de cerca y el de lejos son programas distintos, y también las copas de cerca, las de lejos y los troncos.
    const mixed = !oneByOne && (group === terrain.group || group === trees.group);
    const ask = (o: THREE.Object3D): void => {
      const { material } = o as THREE.Mesh;
      if (!material || Array.isArray(material)) return;
      const kind = mixed ? `${material.type}${material.customProgramCacheKey()}` : group;
      if (asked.has(kind)) return;
      asked.add(kind);
      void compileUnseen(renderer, o, camera, scene);
    };
    group.children.forEach(ask);
    group.addEventListener('childadded', ({ child }) => ask(child));
  }
  // Estos ya están completos. Lo de las veredas aparece unos cuadros después del primero, y la entrada esperaba su programa.
  if (!oneByOne) for (const it of [bridges, clutter]) if (it) void compileUnseen(renderer, it.group, camera, scene);
  await placesHere;
  await teleport(start.x, start.z, undefined, !!linked);

  tell(progress, 'Preparando la ciudad…');
  stage('programs');
  const drives = roster.list.some((c) => c.abilities.drive);
  if (resume?.driving && drives) await driving.prewarm(renderer, camera);
  lamps?.update(player.position.x, player.position.z);
  monuments.update(0, daytime.hours, camera);

  // Si ibas manejando, retomas en el carro.
  if (resume?.driving && player.character.abilities.drive) {
    const message = driving.board(player, avatar, follow.yaw, true);
    if (message) hud.toast(message);
    follow.snap();
    refreshLegend();
  }
  const here = (): Place => {
    const car = driving.active ? driving.car : null;
    const p = car ? car.position : player.position;
    return { x: p.x, z: p.z, yaw: car ? car.heading : follow.yaw, driving: car !== null };
  };
  lastPlace.saveOnLeave(here);

  const fitWindow = (): void => {
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    quality.resize(container.clientWidth, container.clientHeight, () => (needsRender = true));
  };
  window.addEventListener('resize', fitWindow);
  // Giró el teléfono mientras cargaba.
  if (Math.abs(camera.aspect - container.clientWidth / container.clientHeight) > 0.01) fitWindow();

  /** Pose y animación del personaje según lo que está haciendo. */
  const syncAvatar = (dt: number): void => {
    const glider = gliderOf(avatar);
    const gliding = player.mode === 'glide';
    if (player.mode !== 'drive') {
      avatar.root.position.copy(player.position);
      avatar.root.rotation.y = player.facing;
    }
    glider.visible = gliding;
    glider.rotation.set(gliding ? -player.glide.pitch * 0.5 : 0, 0, gliding ? -player.glide.bank : 0);
    const speed = player.horizontalSpeed;
    if (player.mode === 'drive') avatar.play('drive');
    else if (gliding) avatar.play('glide');
    else if (player.mode === 'climb') avatar.play('climb', Math.abs(player.velocity.y));
    else if (player.mode === 'swim') avatar.play(speed > 0.3 ? 'swim' : 'swimIdle', speed);
    else if (player.mode === 'air') avatar.play('jump');
    else if (speed < 0.3) avatar.play('idle');
    else avatar.play(speed > avatar.cfg.runThreshold ? 'run' : 'walk', speed);
    // Postura del estado (acostado bajo el ala, de cara al muro al trepar…) y alabeo al planear.
    avatar.setLean(-avatar.posePitch(avatar.state ?? 'idle'), gliding ? -player.glide.bank : 0);
    avatar.update(dt);
    // En primera persona a pie no se ve el cuerpo; manejando sí (manos al volante), sin la cabeza.
    const body = driving.active && avatar.hasHead;
    avatar.root.visible = !follow.firstPerson || body;
    avatar.setHeadHidden(follow.firstPerson && body);
  };

  const subject: CameraSubject = {
    position: new THREE.Vector3(),
    targetHeight: 0,
    eye: new THREE.Vector3(),
    minDistance: 0,
    alignHeading: null,
    alignRate: 0,
    lead: new THREE.Vector3(),
    cabin: null,
  };
  const carCam = game.vehicles.car.camera;
  const cabin = {
    orientation: new THREE.Quaternion(),
    restPitch: THREE.MathUtils.degToRad(carCam.cabinPitchDeg),
    maxLook: THREE.MathUtils.degToRad(carCam.cabinLookDeg),
  };
  /** A quién sigue la cámara: el carro si manejas, si no el personaje. */
  const updateSubject = (): CameraSubject => {
    const view = driving.view();
    const cam = game.camera;
    if (view) {
      const car = game.vehicles.car.camera;
      subject.position.copy(view.position);
      subject.eye.copy(view.eye);
      subject.targetHeight = car.targetHeight;
      subject.minDistance = car.distance;
      subject.alignHeading = view.heading;
      subject.alignRate = car.alignRate;
      // Sin adelanto la cámara quedaría v / followLerp metros atrás (5 m a 180 km/h); se deja una parte.
      subject.lead.copy(view.velocity).multiplyScalar((1 - car.lagShare) / cam.followLerp);
      subject.lead.y = 0;
      cabin.orientation.copy(view.cabin);
      subject.cabin = cabin;
      return subject;
    }
    const p = player.position;
    const gliding = player.mode === 'glide';
    subject.position.copy(p);
    subject.eye.set(p.x, p.y + player.height * game.player.eyeShare, p.z);
    subject.targetHeight = player.height * game.player.cameraTargetShare;
    subject.minDistance = gliding ? cam.gliderDistance : cam.minDistance;
    subject.alignHeading = gliding ? player.glide.heading : null;
    subject.alignRate = cam.autoAlignRate;
    subject.lead.set(0, 0, 0);
    subject.cabin = null;
    return subject;
  };

  const timer = new THREE.Timer();
  timer.connect(document);
  let hudTimer = 0;
  const { position: at } = player;
  const above = ({ x, y, z }: THREE.Vector3): number => y - heightmap.sample(x, z);
  /** Qué hace falta cargar de cada cosa, según dónde está el jugador y hacia dónde va. */
  const streaming = new Rounds(
    [
      () => buildings.update(at.x, at.z, above(at), course),
      () => facades.update(at.x, at.z, course),
      () => terrain.update(at.x, at.z, course),
      () => trees.update(at.x, at.z, course),
      () => roads.update(at.x, at.z, above(at), course),
      () => sky.update(at.x, at.z, course),
      () => imagery.update(camera.position.x, camera.position.z, above(camera.position), course),
    ],
    game.streaming.updateIntervalSeconds,
  );
  container.focus();
  /** Cuadros seguidos con todos los programas de lo que se ve; -1 cuando ya se entró. */
  let covered = 0;
  /** Los primeros dibujos piden los programas de lo que se ve; mientras la tarjeta los compila ya se hace lo cercano. */
  let toDraw = 2;
  let started = false;
  /** Cuándo estuvo lista la primera imagen (ms). */
  let firstAt = 0;
  let begin = (): void => {};
  const first = new Promise<void>((resolve) => (begin = resolve));
  /** Pasos de lo cercano: los que hay y los que ya terminaron. */
  const near = { steps: 0, done: 0 };
  let nearReady = false;
  /** Los estrenos en turno al terminar el último dibujo, y si ese dejó alguno (solo en Safari). */
  let queued = 0;
  let owes = false;
  /**
   * La pantalla de carga se va cuando lo cercano está completo. Primero se dibuja, para pedir los programas de lo que
   * se ve; desde ahí se hace lo demás sin dibujar: los programas de lo que aparece al girar, el tráfico, la gente, los
   * materiales a su tamaño. Si la red no da, se entra a los `maxMs` de la primera imagen y el resto llega ya jugando.
   */
  const uncover = (drawn: boolean): void => {
    if (covered < 0) return;
    owes = heldDraws() !== queued;
    queued = heldDraws();
    covered = !drawn || stillCompiling() || owes ? 0 : covered + 1;
    const now = performance.now();
    if (!started && !toDraw) {
      started = true;
      workHidden(game.frameBudget.coveredMs);
      begin();
      const written = allCompiled().catch((err: unknown) => console.error('[programas]', err));
      void Promise.race([written, wait(game.prewarm.maxWaitMs / 1000)]).then(() => {
        firstAt = performance.now();
        // Lo que apareció mientras tanto pide lo suyo ahora, y no al entrar.
        toDraw = 1;
      });
    }
    if (!firstAt) return;
    const share = Math.min(1, (now - firstAt) / gate.maxMs);
    hud.setLoading(gate.barBefore + (1 - gate.barBefore) * Math.max(share, near.done / near.steps), gate.label);
    if (share < 1 && covered < game.prewarm.quietFrames) return;
    covered = -1;
    workHidden(null);
    hud.setLoading(1, 'Listo');
    hud.hideLoading();
    forgetReloads();
    stage('play');
    doneEntering();
    forgetUnseen();
    if (!nearReady) env.cityShadow.gatherFar();
    budget.covered = false;
    // Lo que ya entró en la vista sin su shader falta en la imagen: casi lo primero.
    const shaders = budget.line('shaders', 0.2, 3);
    writeByTurns(() => shaders.next());
    cardLog.rest();
    quality.entered();
    enter();
  };
  /** Con la primera imagen lista y la pantalla puesta no hace falta dibujar: el tiempo es para lo cercano. */
  const working = (): boolean => {
    if (covered < 0 || nearReady || (firstAt && performance.now() - firstAt > gate.maxMs)) return false;
    if (toDraw) {
      toDraw--;
      return false;
    }
    const { x, z } = camera.position;
    nearReady = firstAt > 0 && near.done === near.steps && !stillUnseen() && !owes && buildings.relief.settled && facades.settled && imagery.settled(x, z, gate.photos);
    // Sin lo que se dibujó solo para estrenarlo.
    if (nearReady) env.cityShadow.redrawFar();
    return !nearReady;
  };
  /** Por dónde va la entrada, para el aviso si se cae ahí (`bootGuard.describe`). */
  const entryStep = (): string => {
    if (!started) return 'primer dibujo';
    if (!firstAt) return `compilando, faltan ${stillToCompile()} programas`;
    return `lo cercano, ${near.done} de ${near.steps}, faltan ${stillToCompile()} programas`;
  };
  let debutAt = 0;
  let idle = 0;
  /**
   * Lo que se preparó sin verse se dibuja una vez aquí detrás (`drawUnseen`): cada `gate.drawEveryMs` mientras la
   * tarjeta compila, y al terminar ella, seguido. Si algo no sale nunca (un programa con error), no se espera más.
   */
  const debut = (): void => {
    const now = performance.now();
    const ready = !stillCompiling();
    if (!started || (!stillUnseen() && !owes) || (!ready && !owes && now < debutAt)) return;
    beforeDraw();
    drawUnseen(scene, paint);
    debutAt = performance.now() + gate.drawEveryMs;
    idle = ready && !stillCompiling() && heldDraws() === queued ? idle + 1 : 0;
    if (idle > game.prewarm.quietFrames) forgetUnseen();
  };
  // Lo que no está a la vista al entrar se compila ya jugando, para no hacer cola delante de la ciudad.
  const compile = (group: THREE.Object3D): Promise<void> => compileUnseen(renderer, group, camera, scene);
  // Con el respaldo los programas se compilan uno tras otro: primero la calle y las casas, y el resto aparece al entrar.
  const laterKinds = new Set<string>(oneByOne ? game.prewarm.later : []);
  const held: THREE.Object3D[] = [];
  const holdBack = (): void => {
    if (started || !laterKinds.size) return;
    scene.traverseVisible((o) => {
      const { material } = o as THREE.Mesh;
      if (material && !Array.isArray(material) && laterKinds.has(material.name || material.type)) held.push(o);
    });
    for (const o of held) o.visible = false;
  };
  void first.then(() => {
    for (const o of held) o.visible = true;
    buildings.relief.details = true;
  });
  /**
   * Lo pesado que no hace falta para la primera imagen: lo cercano (`soon`) detrás de la pantalla de carga y lo demás
   * (`later`) ya jugando. Con `prewarm.inLine` (celular) va de a uno: la memoria que cada paso ocupa de más mientras
   * se arma no se junta con la de los otros.
   */
  const { inLine } = game.prewarm;
  let line: Promise<void> = first;
  const put = <T,>(name: string, start: Promise<void>, load: () => Promise<T | null>, show: (loaded: T) => Promise<void> | void): Promise<void> => {
    const early = inLine ? null : load();
    early?.catch(() => {});
    const step = async (): Promise<void> => {
      if (inLine) await calm(game.prewarm.calm);
      stage(name);
      const loaded = await (early ?? load());
      if (!loaded) return;
      await nextFrame();
      await show(loaded);
    };
    const before = inLine ? line.then(() => start) : start;
    return (line = before.then(step).catch((err: unknown) => console.error(`[${name}]`, err)));
  };
  const later = <T,>(name: string, load: () => Promise<T | null>, show: (loaded: T) => Promise<void> | void): Promise<void> => put(name, entered, load, show);
  const soon = <T,>(name: string, load: () => Promise<T | null>, show: (loaded: T) => Promise<void> | void): Promise<void> => {
    near.steps++;
    return put(name, first, load, show).then(() => void near.done++);
  };
  /**
   * Lo que ya está puesto y aparece con solo girar: los lugares modelados, las lagunas y lo de las veredas. Va antes que el
   * tráfico y la gente: sus shaders se escribían al darles la vista, varios de más de 100 ms seguidos.
   */
  const prepareAround = async (): Promise<void> => {
    for (const it of [monuments, groundScene]) await compile(it.group);
    // En el centro casi no hay cables, paraderos ni puestos: sin esto se compilaban al entrar manejando a un barrio.
    const warm = async (group: THREE.Object3D): Promise<void> => {
      await compile(group);
      await warmShadowPrograms(renderer, camera, [group], game.prewarm.shadowMapSize);
    };
    for (const it of [wires, clutter, character]) await it?.warm(warm);
  };
  void soon('scenery', () => first.then(() => true), prepareAround);
  // Las texturas grandes van por su lado, apenas bajan: se convierten en un worker y suben por partes, y en fila esperaban a los
  // programas de todo lo demás. Donde el entero pesa tanto como todo lo cercano (computadora), se afina ya jugando.
  const bringTextures = async (): Promise<void> => {
    const nearby: MaterialStep[] = inLine ? ['color', 'surface', 'fine'] : ['color', 'surface'];
    near.steps += nearby.length;
    await first;
    for (const step of nearby) {
      await bringMaterials(step);
      near.done++;
    }
    await entered;
    await bringMaterials('fine');
  };
  void bringTextures();
  // Las plantas llegan después, y sus shaders. Lo que va encima de ellas (las iguanas de los ceibos) flotaba mientras tanto.
  void Promise.all([plants.ready, entered]).then(async () => {
    if (!plants.shown) return;
    await compile(plants.group);
    monuments.planted = true;
  });
  /** El carro, los otros personajes, las luces de noche y sus sombras: que usarlos no dé tirones. */
  const prepareRest = async (): Promise<void> => {
    const unseen: THREE.Object3D[] = [gliderOf(avatar)];
    for (const it of [lamps, monuments, palms]) if (it) unseen.push(it.group);
    // De día, la luz de los postes en el suelo y en el río se prepara recién ahora.
    for (const work of [lamps?.prepareNight(), glints?.prepare()]) if (work) await paced(work, game.streaming.uploadBudgetMs);
    for (const it of [lamps, palms, glints]) if (it) await compile(it.group);
    const carModel = drives ? await driving.prewarm(renderer, camera) : null;
    await compile(avatar.root);
    if (carModel && !driving.active) unseen.push(carModel);
    await warmShadowPrograms(renderer, camera, unseen, game.prewarm.shadowMapSize);
  };
  // Lugares con historia: título de zona al entrar a un barrio, marcadores y fichas (ya jugando).
  let places: PlaceGuide | null = null;
  PlaceGuide.load(manifestUrl, manifest, game.places, heightmap, (x, z, label) => void goTo(x, z, label))
    .then((loaded) => {
      loaded.start();
      touch.onEnable(() => loaded.setCompact(true));
      // El barrio arriba a la izquierda (y en Compartir), y los nombres de zonas en el mapa grande.
      loaded.onZone((zone) => {
        hud.setLocation(zone);
        zoneName = zone ? [zone.name, ...zone.above].join(' · ') : manifest.name;
      });
      bigMap.setZones(loaded.zoneLabels());
      places = loaded;
    })
    .catch((err: unknown) => console.error('[places]', err));
  // Tráfico por las calles reales, también ya jugando (sus shaders se compilan antes de mostrarlo). Todas las
  // carrocerías en una geometría pesan 10 MB: suben por partes.
  const trafficGround = {
    heightmap,
    deckAt: (x: number, z: number, maxY: number) => (bridges ? bridges.deckAt(x, z, maxY) : -Infinity),
    walled: (x: number, z: number, y: number) => !!world.buildingAt(x, z, y) || world.wallTop(x, z, y) > y,
    tunnels,
  };
  // Sus calles son las del mapa del HUD, que no espera a los carros ni a la fila: salía vacío varios segundos.
  const streetsOf = (): ReturnType<typeof Traffic.streets> => Traffic.streets(manifestUrl, manifest, game.traffic, trafficGround, game.streaming.uploadBudgetMs);
  const streets = inLine ? first.then(streetsOf) : streetsOf();
  streets.then((net) => net && mapLayers.setRoads(net)).catch((err: unknown) => console.error('[streets]', err));
  void soon('traffic', () => Traffic.load(streets, game.traffic, trafficGround, game.render.fog, fit, game.streaming.uploadBudgetMs), async (loaded) => {
    if (fleetDraw.together) await uploads.tree(loaded.group);
    await compile(loaded.group);
    restHere(loaded.group);
    scene.add(loaded.group);
    loaded.late = covered < 0;
    traffic = loaded;
  }).then(() => {
    trafficTried = true;
  });
  // Autos estacionados junto a las veredas (con el mismo programa de los del tráfico).
  void soon('parked', () => ParkedCars.load(manifestUrl, manifest, game.parking, game.traffic, heightmap, structures.parkingSpots(monuments.parkingSpots), fit, game.streaming.uploadBudgetMs), async (loaded) => {
    if (fleetDraw.together) await uploads.tree(loaded.group);
    await compile(loaded.group);
    restHere(loaded.group);
    scene.add(loaded.group);
    parkedCars = loaded;
  });
  void soon('lights', () => first.then(() => true), prepareRest);
  // Peatones por las veredas y senderos (config/people.json).
  let pedestrians: Pedestrians | null = null;
  const portalFloor = game.buildings.relief.sink + game.buildings.relief.arcade.floorLift;
  const walkable: PedestrianGround = {
    ...trafficGround,
    // El de los portales y el de las veredas y plazas de los lugares modelados.
    floorAt: (x, z, y) => monuments.deckAt(x, z, y, buildings.index.arcadeBase(x, z, y) + portalFloor),
    solid: (x, z, y) => !!buildings.index.at(x, z, y) || (parkedCars?.topAt(x, z) ?? -Infinity) > y || monuments.wallTop(x, z, y) > y || clutter.blocks(x, z) || (character?.blocks(x, z) ?? false),
    roadway: (x, z) => roadway.has(roads.surfaceAt(x, z) ?? ''),
    footbridges: [...crossings, ...own.decks.map((at): Crossing => ({ at, shift: [0, 0] }))],
    *places() {
      if (character) yield* character.places();
      yield* monuments.seats;
    },
  };
  /** Lo de alrededor sube entero, también lo que queda a la espalda: sin esto subía al girar, con la imagen a la vista. */
  void soon('behind', () => first.then(() => true), async () => {
    const sphere = new THREE.Sphere();
    const close: THREE.Object3D[] = [];
    scene.traverseVisible((o) => {
      const bounds = (o as THREE.Mesh).geometry?.boundingSphere;
      if (bounds && sphere.copy(bounds).applyMatrix4(o.matrixWorld).distanceToPoint(player.position) < gate.around) close.push(o);
    });
    for (const o of close) {
      // Con un viaje de por medio, lo que quedó atrás ya se soltó.
      let top = o;
      while (top.parent) top = top.parent;
      if (top === scene) await uploads.tree(o);
    }
  });
  // Al final: lo suyo es lo que más pesa de lo cercano, y con internet lento se entra sin esperarlo (`gate.maxMs`).
  void soon('people', () => Pedestrians.load(manifestUrl, manifest, game.pedestrians, walkable, renderer, uploads, fit, game.streaming.uploadBudgetMs), async (loaded) => {
    // Sus shaders (también los de sombra) se compilan antes de que aparezca el primero.
    await loaded.warm(compile);
    await nextFrame();
    await loaded.warm((group) => warmShadowPrograms(renderer, camera, [group], game.prewarm.shadowMapSize));
    restHere(loaded.group);
    scene.add(loaded.group);
    pedestrians = loaded;
  });
  // El Hemiciclo de La Rotonda, ya hecho. Se espera solo si se entra al lado. Al final de lo cercano: en fila (`inLine`),
  // lo que viene detrás de algo que espera a entrar también esperaría.
  const { x: rx, z: rz } = monuments.group.getObjectByName('rotonda')?.position ?? { x: Infinity, z: 0 };
  void (Math.hypot(rx - start.x, rz - start.z) < gate.bronzes ? soon : later)('bronzes', () => loadBronzes(uploads), async (loaded) => {
    await compile(new THREE.Group().add(loaded.near, loaded.far));
    monuments.setBronzes(loaded);
  });
  // La vista general entró a la mitad de tamaño: el resto pesa tres cuartas partes, y se afina de a poco.
  void later('overview', () => imagery.sharpenOverview(), (whole) => {
    terrain.setFarPhoto(whole);
    water.setPhoto(whole, wholeMap);
  });
  let aerialways: Aerialways | null = null;
  void later('aerialways', cableway, async (loaded) => {
    await compile(loaded.group);
    scene.add(loaded.group);
    aerialways = loaded;
  });
  // Horizonte lejano (edificios altos de toda la ciudad), de a poco.
  void later('skyline', () => entered.then(() => true), () => buildings.loadSkyline(compile)).then(() => horizon?.dispose());
  void line.then(() => {
    stage('play');
    quality.loaded();
  });
  // Ante qué frena el tráfico: el jugador a pie en el suelo y su carro (manejándolo o estacionado).
  const walker: TrafficObstacle = { x: 0, z: 0, radius: game.traffic.obstacles.walk };
  const parked: TrafficObstacle = { x: 0, z: 0, radius: game.traffic.obstacles.car };
  const obstacles: TrafficObstacle[] = [];
  const trafficObstacles = (dt: number): TrafficObstacle[] => {
    obstacles.length = 0;
    walker.loose = parked.loose = !settings.on('cars');
    const wait = (o: TrafficObstacle, speed: number): number => (o.still = speed < game.traffic.obstacles.stopped ? (o.still ?? 0) + dt : 0);
    const car = driving.car;
    if (car && car.model.group.visible) {
      parked.x = car.position.x;
      parked.z = car.position.z;
      parked.shape = car.shape;
      wait(parked, car.speed);
      obstacles.push(parked);
    }
    if (player.mode === 'ground') {
      walker.x = player.position.x;
      walker.z = player.position.z;
      wait(walker, player.horizontalSpeed);
      obstacles.push(walker);
    }
    return obstacles;
  };

  // De estos nada cambia de lugar una vez puesto: lo que se mueve va en los datos de sus piezas repetidas.
  for (const it of [buildings, trees, clutter, wires, character, lamps, palms, terrain, structures, groundScene, tunnels, avenueWalls, avenuePoles, bridges, plants]) if (it) restHere(it.group);

  // Desde aquí, un lugar nuevo sube antes de mostrarse; durante la carga, eso solo haría esperar más.
  // En un viaje alguien espera por ese lugar: va antes que lo que se carga alrededor.
  monuments.upload = (root) => uploads.tree(root, traveling ? uploads.line('uploads', 0) : undefined);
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
      entered,
      way: () => (driving.active ? 'drive' : player.mode === 'glide' ? 'fly' : 'walk'),
      pause: (on) => setScreen(on ? 'pause' : 'play'),
      hour: () => daytime.current.label,
      farDraws: () => env.cityShadow.farDraws,
      walker: {
        position: player.position,
        controls,
        look: (yaw) => (follow.yaw = yaw),
        speed: (pace) => player.character.movement[pace === 'run' ? 'runSpeed' : 'walkSpeed'],
        arrive: (x, z) => {
          if (driving.active) driving.toggle(player, avatar, follow.yaw, controls.label('character'));
          player.setCharacter(player.character);
          return teleport(x, z);
        },
      },
    });
  bootGuard.describe = () => {
    const { x, y, z } = player.position;
    const altitude = Math.round(y - heightmap.sample(x, z));
    const { programs } = renderer.info.memory;
    const verb = driving.active ? 'manejando' : player.mode === 'glide' ? `volando a ${altitude} m` : 'a pie';
    const doing = covered < 0 ? verb : entryStep();
    return { doing, memory: `${cardMegabytes(renderer)} MB o más, ${programs} programas`, card: cardLog.describe(), meter: meter?.report() };
  };

  const { hint } = game.settings;
  const crashHint = new CrashHint(hint, settings, () => hud.toast(touch.isEnabled ? hint.touchText : hint.text.replace('{key}', controls.label('settings')), hint.ms));
  const limiter = new FrameLimiter(game.render.frameCap);
  /** Avisos por cada frame dibujado (solo los usa el banco de pruebas en desarrollo). */
  const frameHooks = new Set<(frameMs: number) => void>();
  /** Tiempo del mundo (s): corre solo jugando (en pausa el agua y el marcador quedan quietos). */
  let worldTime = 0;
  /** Velocidad que se muestra (m/s): la del carro, la del vuelo o la del paso. */
  const shownSpeed = (): number => {
    const car = driving.active ? driving.car : null;
    if (car) return car.speed;
    return player.mode === 'glide' ? player.velocity.length() : player.horizontalSpeed;
  };
  const radarSubject = { x: 0, z: 0, facing: 0, cameraYaw: 0, speed: 0 };
  const updateRadar = (dt: number): void => {
    radarSubject.x = player.position.x;
    radarSubject.z = player.position.z;
    radarSubject.facing = player.facing;
    radarSubject.cameraYaw = follow.yaw;
    radarSubject.speed = shownSpeed();
    minimap.update(dt, radarSubject);
  };
  const updateClock = (): void => {
    const arc = daytime.dayArc();
    clock.update(daytime.hours, daytime.current.label, arc.day, arc.progress);
  };
  const { cityShadow } = env;
  cityShadow.movers = () => [avatar.root, driving.active ? driving.car!.model.group : null, traffic?.cars, parkedCars?.cars, pedestrians?.group];
  for (const group of [buildings.group, buildings.relief.group, trees.group, plants.group, groundScene.group, structures.group, avenueWalls.group, avenuePoles.group, ...monuments.group.children]) cityShadow.watch(group);
  const beforeDraw = (): void => {
    fitScreen(camera, renderer);
    cockpit.set(driving.active && follow.firstPerson ? driving.car!.model.group : null);
    monuments.cull(camera, cityShadow.far);
    cityShadow.farMoving = player.mode === 'glide' || player.mode === 'air' ? 'flyer' : aerialways?.casting ? 'cabins' : 'nothing';
    buildings.relief.update(camera.position, course);
    renderer.info.reset();
    holdBack();
  };
  const draw = (): void => {
    beforeDraw();
    paint();
  };
  /** Luces y cielo de lo que se ve (la hora cambió en pausa): todo quieto, `dt` 0. */
  const redrawFrozen = (): void => {
    const cam = camera.position;
    env.update(0, camera, cam.y - heightmap.sample(cam.x, cam.z));
    lamps?.update(player.position.x, player.position.z);
    wetStreets.update(0, camera);
    wires?.update(player.position.x, player.position.z, player.position.y - heightmap.sample(player.position.x, player.position.z));
    monuments.update(0, daytime.hours, camera);
    if (glints) {
      const b = glints.movingBuffers;
      glints.commitMoving(monuments.reflectedLights(b.head, b.tint, b.power));
      glints.update(0, camera, renderer);
    }
    aerialways?.update(0, daytime.hours, camera);
    draw();
  };
  updateClock();
  playing = true;
  if (graphicsLost) return;
  // Antes del primer cuadro: sin esto las barras finas recién se veían en el segundo, y sus programas se pedían tarde.
  fitScreen(camera, renderer);
  renderer.setAnimationLoop((timestamp) => {
    if (!limiter.accept(timestamp)) return;
    const began = performance.now();
    timer.update(timestamp);
    const frameSeconds = timer.getDelta();

    // Pausa, mapa y hora funcionan en cualquier pantalla. Si el navegador acaba de soltar el
    // mouse con Esc (y ya pausó), esa misma Esc no cuenta para seguir.
    if (controls.consume('pause') && performance.now() - lockLostAt > game.hud.lockGraceMs) {
      setScreen(screen === 'map' ? mapBack : screen === 'play' ? 'pause' : 'play');
    }
    if (controls.consume('map')) setScreen(screen === 'map' ? mapBack : 'map');
    if (controls.consume('timeOfDay')) daytime.cycle();
    if (controls.consume('settings')) {
      if (screen === 'pause' && pauseMenu.tab === 'settings') setScreen('play');
      else {
        setScreen('pause');
        pauseMenu.open('settings');
      }
    }
    for (const { id, action, on, off } of shortcuts) {
      if (screen === 'map' || !controls.consume(action)) continue;
      settings.set(id, !settings.on(id));
      hud.toast(settings.on(id) ? on : off);
    }

    if (screen !== 'play') {
      // Congelado: nada se mueve ni se redibuja, salvo el time-lapse de la hora (se ve el cielo
      // cambiar) o si la ventana cambió de tamaño. Los mapas sí (son 2D y livianos).
      if (daytime.update(frameSeconds)) {
        env.apply(daytime.celestial, daytime.instant);
        env.blend(daytime.blend);
        needsRender = true;
      }
      if (needsRender) {
        needsRender = false;
        redrawFrozen();
      }
      updateClock();
      if (screen !== 'map') updateRadar(0);
      bigMap.update();
      mapLayers.pump(game.map.big.tileBudgetMs);
      budget.pump(frameSeconds * 1000, performance.now() - began);
      controls.input.endFrame();
      return;
    }

    quality.update(performance.now(), frameSeconds * 1000);
    const dt = Math.min(frameSeconds, 0.05);
    worldTime += dt;

    if (controls.consume('character')) void switchCharacter();
    if (daytime.update(frameSeconds)) {
      env.apply(daytime.celestial, daytime.instant);
      env.blend(daytime.blend);
      updateClock();
    }
    if (controls.consume('vehicle')) {
      const message = driving.toggle(player, avatar, follow.yaw, controls.label('character'));
      if (message) hud.toast(message);
    }
    if (driving.active) driving.update(dt, controls, player);
    else {
      player.update(dt, controls, follow.yaw);
      driving.update(dt, controls, player);
      if (onFoot.now) onFoot.leave(walkerShape(), null);
    }
    if (driving.active && driving.car) crashHint.update(dt, driving.car.hits);
    driving.updateHeadlights();
    refreshLegend();
    touch.setContext(touchContext(), player.character.abilities);
    syncAvatar(dt);

    follow.update(dt, controls, updateSubject());
    const cam = camera.position;
    env.indoors = tunnels.shade(cam.x, cam.z, cam.y);
    env.update(dt, camera, cam.y - heightmap.sample(cam.x, cam.z));
    lamps?.update(player.position.x, player.position.z);
    wetStreets.update(dt, camera);
    wires?.update(player.position.x, player.position.z, player.position.y - heightmap.sample(player.position.x, player.position.z));
    if (!traveling) nearFirst.pump(cam.x, cam.z, course);
    monuments.update(dt, daytime.hours, camera);
    palms?.update(dt, camera);
    structures.update(camera);
    plants.update(dt, camera);
    if (glints) {
      const b = glints.movingBuffers;
      glints.commitMoving(monuments.reflectedLights(b.head, b.tint, b.power));
      glints.update(worldTime, camera, renderer);
    }
    // Los peatones se detienen ante el jugador y su carro; los carros, además, ante quien cruza.
    const blockers = trafficObstacles(dt);
    pedestrians?.update(dt, player.position.x, player.position.z, daytime.hours, camera, traffic, settings.on('people') ? blockers : NOTHING);
    pedestrians?.obstacles(blockers);
    traffic?.update(dt, player.position.x, player.position.z, camera, blockers, daytime.hours);
    parkedCars?.update(camera, driving.car?.shape);
    aerialways?.update(dt, daytime.hours, camera);
    places?.update(dt, player.position, camera);
    if (driving.active && driving.car) clutter.knock(driving.car.shape);
    clutter.update(camera, camera.position.y - heightmap.sample(camera.position.x, camera.position.z), dt);
    character?.update(camera, camera.position.y - heightmap.sample(camera.position.x, camera.position.z));
    trees.draw(camera);
    water.update(worldTime, camera);
    groundScene.water.time.value = worldTime;
    marker.update(worldTime);

    // Carga por partes alrededor del jugador y por delante, y armado de meshes (tope por frame).
    if (!traveling) {
      course.advance(dt, player.velocity.x, player.velocity.z);
      streaming.tick(dt);
      terrain.updateCurbs(cam.x, cam.z, above(cam), course);
    }
    terrain.fade(dt);
    buildings.pump(dt);

    lastPlace.tick(dt, here);
    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = game.hudRefreshSeconds;
      const p = player.position;
      const ground = player.groundAt(p.x, p.z, p.y + player.stepHeight);
      const car = driving.active ? driving.car : null;
      let detail = '';
      if (car?.stalled) detail = 'MOTOR AHOGADO';
      else if (car?.reversing) detail = 'REVERSA';
      else if (car?.escActive) detail = 'CONTROL DE ESTABILIDAD';
      hud.setStatus({
        mode: player.mode,
        speed: shownSpeed(),
        speedMultiplier: car ? (car.canBoost ? car.boost : null) : player.canBoost ? player.speedMultiplier : null,
        modeDetail: detail,
        heightAboveGround: Math.max(0, p.y - Math.max(ground, water.levelAt(p.x, p.z))),
      });
      updateClock();
    }
    updateRadar(dt);
    mapLayers.offer(tiles);

    const hidden = working();
    if (hidden) {
      buildings.relief.update(camera.position, course);
      debut();
    } else draw();
    const worked = performance.now() - began;
    quality.worked(worked);
    uncover(!hidden);
    budget.pump(frameSeconds * 1000, worked);
    meter?.frame(frameSeconds * 1000, worked);
    controls.input.endFrame();
    for (const hook of frameHooks) hook(frameSeconds * 1000);
  });

  if (import.meta.env.DEV) {
    // Acceso para depurar desde la consola del navegador; el banco de pruebas se carga aparte
    // (import dinámico) para que no entre al build de producción.
    const { createBench } = await import('./dev/bench');
    const { createShots } = await import('./dev/shots');
    const onFrame = (hook: (frameMs: number) => void): (() => void) => {
      frameHooks.add(hook);
      return () => frameHooks.delete(hook);
    };
    const bench = createBench({ renderer, gpuTimer, onFrame, player, follow, driving, roads, buildings, heightmap, geo, teleport });
    const shots = createShots({
      follow,
      player,
      daytime,
      teleport,
      lamps: lamps?.data ?? null,
      armShare: game.render.lighting.streetLights.armShare,
      container,
    });
    Object.assign(window, {
      __gye: {
        bench,
        shots,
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
        teleport,
        goTo,
        marker,
        search,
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
        traffic: () => traffic,
        pedestrians: () => pedestrians,
        parkedCars: () => parkedCars,
        aerialways: () => aerialways,
        sky,
        roster,
        driving,
        controls,
        settings,
        quality,
        post,
        limiter,
        budget,
        gpuTimer,
        renderCfg: game.render,
        fleetDraw,
        avatar: () => avatar,
        screen: () => screen,
        setScreen,
        mapLayers,
        minimap,
        bigMap,
        pauseMenu,
      },
    });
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
