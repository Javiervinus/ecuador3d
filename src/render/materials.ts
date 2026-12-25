import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import pavement from '../../config/pavement.json';
import { PITCH_SPORT } from '../formats/ground';
import { TURN } from './drawOrder';
import { facadeValues } from './facade';
import { lighting } from './lightingUniforms';
import { nightIrradiance, nightLight } from './nightLight';
import { facadeShading } from './shading/facades';
import { createSkin, finishLayer, finishLook, readSkin, wetSkin } from './shading/pavement';
import { fieldGreen, groundShading } from './shading/ground';
import { reliefPosition, reliefShading } from './shading/relief';
import { facadeReflection, lampReflection, soakShade } from './shading/rain';
import { roadShading } from './shading/roads';
import { tideMark } from './shading/waterLine';
import { gyeSkyAt, skyAmbient } from './shading/skyMap';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { type Node, once, own, ownTexture, sharedTexture, tsl } from './tsl';

/** Chunk al que pertenece un material de edificios (origen y lado en metros). */
export interface ChunkRect {
  x0: number;
  z0: number;
  size: number;
}

/** Imagen satelital de un chunk: textura + matriz UV local del chunk -> UV de la textura. */
export interface PhotoImage {
  texture: THREE.Texture;
  matrix: THREE.Matrix3;
}

const color = (hex: string): THREE.Color => new THREE.Color(hex);
/** Un color (luz lineal) con un número al lado. */
const colorAnd = (hex: string, w: number): THREE.Vector4 => {
  const c = new THREE.Color(hex);
  return new THREE.Vector4(c.r, c.g, c.b, w);
};

/** Patrón de cada material de calle en el shader (config/game.json → roads.materials[*].style). */
const ROAD_STYLES: Record<string, number> = { asphalt: 0, slabs: 1, pavers: 2, dirt: 3 };

/** Estilo de las calles, compartido por todos los chunks de terreno (ver src/world/roadWorker.ts). */
export interface RoadShading {
  /** Aspecto de la calzada (lo comparten los puentes) y de lo que solo hay en el suelo. */
  surface: ReturnType<typeof roadSurfaceUniforms>;
  layout: ReturnType<typeof roadLayoutValues>;
  /** Hasta dónde llegan las distancias de las texturas (m). */
  influence: number;
  /** Cada cuántos metros vuelve a empezar la posición a lo largo de una calle. */
  period: number;
  /** Material de cada canal de T0. */
  drawOrder: string[];
  /** Textura vacía para los chunks sin calles cargadas. */
  empty: THREE.Texture;
}

/** Texturas de calles de un chunk, en el formato de src/world/roadWorker.ts. */
export interface RoadLayerTextures {
  textures: THREE.Texture[];
}

/**
 * Uniformes del aspecto de una calzada (color, grano y patrón de cada material, veredas y
 * marcas), por canal en el orden de `drawOrder`: los comparten el terreno y los tableros de
 * los puentes (el dibujo está en shading/roadSurface.ts).
 */
export function roadSurfaceUniforms(cfg: GameConfig['roads']) {
  const perChannel = cfg.drawOrder.map((name) => {
    const mat = (cfg.materials as Record<string, (typeof cfg.materials)['asphalt'] | undefined>)[name];
    const style = mat ? ROAD_STYLES[mat.style] : undefined;
    if (!mat || style === undefined) throw new Error(`Material de calle mal configurado en config/game.json: ${name}`);
    return { mat, style };
  });
  const { slabs, dirt, sidewalk: walk, markings: mk } = cfg;
  return {
    uRoadColor: { value: perChannel.map(({ mat }) => color(mat.color)) },
    uRoadStyle: { value: perChannel.map(({ style }) => style) },
    uRoadMarkable: { value: perChannel.map(({ mat }) => (mat.marked ? 1 : 0)) },
    uRoadSlabs: { value: new THREE.Vector3(slabs.length, slabs.joint, slabs.jointShade) },
    uRoadDirt: { value: new THREE.Vector3(dirt.rutOffset, dirt.rutWidth, dirt.rutShade) },
    uRoadSidewalk: { value: color(walk.color) },
    uRoadCurb: { value: color(walk.curbColor) },
    uRoadWalk: { value: new THREE.Vector4(walk.curbWidth, walk.tile, walk.joint, walk.jointShade) },
    uRoadWhite: { value: color(mk.white) },
    uRoadYellow: { value: color(mk.yellow) },
    uRoadMark: { value: new THREE.Vector4(mk.lineWidth, mk.doubleGap, mk.dash, mk.edgeInset) },
    uRoadMarkMisc: {
      value: new THREE.Vector4(cfg.raster.period, cfg.raster.laneCodeStride, mk.junctionFade, mk.wear),
    },
    uRoadMarkRules: {
      value: new THREE.Vector4(mk.doubleCenterMinLanes, mk.edgeLinesMinLanes, mk.edgeLinesMinLanesOneway, mk.frameTolerance),
    },
    uRoadMarkMisc2: { value: new THREE.Vector2(mk.wearScale, mk.stableTolerance) },
  };
}

/** Valores de lo que va sobre el suelo: parques, canchas, líneas y pasos cebra. */
function roadLayoutValues(cfg: GameConfig['roads'], cells: number, side: number) {
  const { crosswalk: cw, parks, pitches } = cfg;
  const lineWidth = pitches.lineWidth as Record<keyof typeof PITCH_SPORT, number>;
  const sportWidths = (Object.keys(PITCH_SPORT) as (keyof typeof PITCH_SPORT)[])
    .sort((a, b) => PITCH_SPORT[a] - PITCH_SPORT[b])
    .map((name) => {
      if (lineWidth[name] === undefined) throw new Error(`Falta roads.pitches.lineWidth.${name} en config/game.json`);
      return lineWidth[name];
    });
  return {
    uRoadGrid: { value: new THREE.Vector2(cells, side) },
    uRoadFade: { value: new THREE.Vector2(cfg.fade.start, cfg.fade.end) },
    uRoadFeather: { value: cfg.feather },
    uRoadCross: { value: new THREE.Vector3(cw.length, cw.stripePeriod, cw.stripeDuty) },
    uParkTile: { value: new THREE.Vector4(parks.tile, parks.joint, parks.jointShade, parks.variation) },
    uParkColor: { value: color(parks.color) },
    uParkMix: { value: parks.colorMix },
    uParkFade: { value: new THREE.Vector2(parks.fade.start, parks.fade.end) },
    uPitchLineColor: { value: color(pitches.lineColor) },
    uPitchLineW: { value: sportWidths },
    uPitchSurface: {
      value: new THREE.Vector4(pitches.stripeWidth, pitches.stripeShade, pitches.hardGrain, pitches.wear),
    },
    uPitchLawn: { value: colorAnd(pitches.lawn.color, pitches.lawn.light) },
    uPitchTurf: { value: colorAnd(pitches.turf.color, pitches.turf.below) },
    uPitchBlueTurf: { value: color(pitches.blueTurf) },
    uPitchBlue: { value: pitches.blue.map(color) },
    uPitchTeal: { value: pitches.teal.map(color) },
    uPitchBrightest: { value: pitches.hardBrightest },
    uPitchScales: { value: new THREE.Vector2(pitches.hardGrainScale, pitches.wearScale) },
  };
}

export function createRoadShading(cfg: GameConfig['roads'], cells: number, side: number): RoadShading {
  const empty = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  // Con el mismo filtro que las de verdad: el shader se compila con esta puesta.
  empty.magFilter = THREE.LinearFilter;
  empty.minFilter = THREE.LinearFilter;
  empty.needsUpdate = true;
  return { empty, drawOrder: cfg.drawOrder, influence: cfg.raster.influence, period: cfg.raster.period, surface: roadSurfaceUniforms(cfg), layout: roadLayoutValues(cfg, cells, side) };
}

/** Texturas por chunk que arma src/world/roadWorker.ts (T0…T4). */
export const ROAD_TEXTURES = 5;

/** Pone (o quita, con null) las texturas de calles de un chunk en su material de terreno. */
export function setRoadLayer(material: THREE.Material, layer: RoadLayerTextures | null): void {
  if (!(material instanceof TerrainMaterial) || !material.roads) return;
  for (let k = 0; k < ROAD_TEXTURES; k++) material.setData(`road${k}`, layer?.textures[k] ?? material.roads.empty);
  material.setData('roadOn', layer ? 1 : 0);
}

/** Cuánto se ve de las calles de un chunk (0…1): recién llegadas aparecen de a poco. */
export function showRoads(material: THREE.Material, amount: number): void {
  if (material instanceof TerrainMaterial) material.setData('roadOn', amount);
}

/** Desde qué detalle se ve la foto de un chunk (m por píxel; 0: todo el que tiene). */
export function softenPhoto(material: THREE.Material, soft: number): void {
  if (material instanceof TerrainMaterial) material.setData('photoSoft', soft);
}

const skyRect = (rect: ChunkRect): THREE.Vector3 => new THREE.Vector3(rect.x0, rect.z0, rect.size);

/** Desde qué color de la foto un suelo es pasto o tierra (config/game.json → terrain.ground). */
function groundValues(cfg: GameConfig['terrain']) {
  const { green, soil } = cfg.ground;
  return { uGroundClass: { value: new THREE.Vector4(green[0], green[1], soil[0], soil[1]) } };
}

export type GroundValues = ReturnType<typeof groundValues>;

const terrainValues = once(groundValues);

/** La foto satelital del suelo, con la parte de la imagen que le toca al tramo. */
const photoMap = ownTexture('photo');
const photo = photoMap.sample(own('photoMatrix', 'mat3').mul(tsl.vec3(tsl.uv(), 1)).xy);

/**
 * Terreno: la foto satelital ya trae luz y sombras reales, así que se muestra
 * casi sin iluminar (autoiluminación) y solo una parte recibe la luz del sol,
 * que es la que aporta las sombras de nuestros edificios. De cerca manda un material con relieve
 * según el color de la foto (pasto, tierra o cemento), iluminado como todo lo demás; donde hay datos de
 * calles (texturas de src/world/roadWorker.ts) se dibujan encima parques, canchas y calles.
 */
export class TerrainMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'TerrainMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['terrain'],
    image: PhotoImage,
    rect: ChunkRect,
    readonly roads: RoadShading | null,
    sky: THREE.Texture,
  ) {
    super(
      { color: new THREE.Color(cfg.litShare, cfg.litShare, cfg.litShare), roughness: cfg.roughness, metalness: 0 },
      { photo: image.texture, photoMatrix: image.matrix },
    );
    const data = this.userData;
    data.skyMap = sky;
    data.skyRect = skyRect(rect);
    // Ruido en coordenadas locales al chunk: con coordenadas de mundo grandes el float pierde precisión.
    data.groundOrigin = new THREE.Vector2(rect.x0, rect.z0);
    const { places } = pavement.ground.hill;
    const place = places.find(([x, z, r]) => Math.abs(x - rect.x0 - rect.size / 2) < rect.size / 2 + r && Math.abs(z - rect.z0 - rect.size / 2) < rect.size / 2 + r);
    data.hill = place ? new THREE.Vector3(place[0] - rect.x0, place[1] - rect.z0, place[2]) : new THREE.Vector3();
    data.roadOn = 0;
    data.photoSoft = 0;
    data.roadRect = new THREE.Vector4(rect.x0, rect.z0, rect.size, 0);
    if (roads) for (let k = 0; k < ROAD_TEXTURES; k++) data[`road${k}`] = roads.empty;
  }

  customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|${this.roads ? 'roads' : ''}`;
  }

  protected surface(builder: Node): Surface {
    const { If, float, fwidth, length, mix, normalWorldGeometry, positionView, positionWorld, vec2, vec3 } = tsl;
    const world = positionWorld.xz;
    const local = world.sub(tsl.materialReference('userData.groundOrigin', 'vec2')).toVar();
    const aa = length(fwidth(world)).toVar();
    const dist = length(positionView).toVar();
    const up = normalWorldGeometry.toVar();
    const green = float(0).toVar();
    const near = float(0).toVar();
    const skin = createSkin(local);
    const photoUv = own('photoMatrix', 'mat3').mul(vec3(tsl.uv(), 1)).xy;
    // Una foto recién llegada empieza en el nivel que se parece a la que reemplaza y se va aclarando.
    const pixel = tsl.min(length(tsl.dFdx(world)), length(tsl.dFdy(world))).max(0.001);
    const image = photo.bias(tsl.max(own('photoSoft', 'float').div(pixel), 1).log2()).rgb.toVar();
    const blurred = photoMap.sample(photoUv).level(pavement.ground.photoBlur).rgb.toVar();
    // En la ladera, lo que la foto trae de los techos (blanco, azulado) cae en franjas sobre el monte: ahí va el tono del cerro.
    const hill = pavement.ground.hill;
    const place = tsl.materialReference('userData.hill', 'vec3');
    const onHill = up.y.smoothstep(hill.flat[0], hill.flat[1]).oneMinus().mul(length(local.sub(place.xy)).smoothstep(place.z.mul(0.9), place.z.add(0.01)).oneMinus());
    const tone = new THREE.Color(hill.color);
    const natural = (c: Node) => {
      const high = c.r.max(c.g);
      const odd = high.smoothstep(hill.bright[0], hill.bright[1]).max(c.b.div(high.max(0.004)).smoothstep(hill.blue[0], hill.blue[1])).max(c.r.div(high.max(0.004)).smoothstep(hill.red[0], hill.red[1]).oneMinus());
      const light = tsl.clamp(high.div(tone.g), hill.range[0], hill.range[1]);
      return mix(c, vec3(tone.r, tone.g, tone.b).mul(light), odd.mul(onHill));
    };
    image.assign(natural(image));
    blurred.assign(natural(blurred));
    const { groundCover } = groundShading(terrainValues(this.cfg));
    const roads = this.roads ? roadShading(this.roads) : null;
    const known = roads?.groundRead(world);
    const ground = groundCover(image, blurred, known?.piece ?? float(-1), local, dist, green, near, skin).toVar();
    const sky = gyeSkyAt(world).x.toVar();
    if (roads && known) {
      const tone = photoMap.sample(photoUv).level(pavement.ground.pitchBlur).rgb.toVar();
      const cover = float(0).toVar();
      roads.groundAreas(known.t3, known.t4, local, aa, dist, green, ground, tone, near, cover);
      for (const [k, finish] of [pavement.ground.pitchLawn, pavement.ground.pitchCourt].entries()) {
        If(tsl.abs(cover.sub(k + 1)).lessThan(0.5), () => {
          skin.layer.assign(tsl.int(finishLayer(finish)));
          skin.look.assign(finishLook(finish));
          skin.look.x.mulAssign(near);
          skin.look.y.mulAssign(near);
        });
      }
    }
    const roadColor = vec3(0).toVar();
    const roadAlpha = float(0).toVar();
    roads?.roadMain(roadColor, roadAlpha, skin, dist, up.y.lessThan(0.5));

    // En la cara del bordillo el dibujo va a lo largo y hacia arriba.
    const face = up.y.lessThan(0.5).toVar();
    const metres = tsl.select(face, vec2(local.x.add(local.y), positionWorld.y), local).toVar();
    If(face, () => {
      skin.at.assign(metres);
    });
    wetSkin(skin, sky);
    const read = readSkin(skin, metres, up, dist);
    // Cuánto recibe de la luz del cuadro y cuánto trae puesto (la foto ya viene iluminada).
    const share = mix(vec2(this.cfg.litShare, this.cfg.selfLight), vec2(pavement.ground.light.lit, pavement.ground.light.self), near).toVar();
    share.assign(mix(share, vec2(pavement.light.lit, pavement.light.self), roadAlpha));
    const shore = tideMark(mix(ground, roadColor, roadAlpha).mul(read.tint), read.roughness, roadAlpha.oneMinus(), 'bank');
    const albedo = shore.color.toVar();

    // La luz propia de la foto sube también con la luz de los postes (en la misma escala que la del cielo).
    const night = nightIrradiance(builder, float(0));
    const self = lighting.uSelfLight.mul(mix(1, sky, lighting.uSkyLook.z)).add(night.mul(nightLight.uNightSurface.z)).toVar();
    return {
      color: albedo.mul(share.x),
      emissive: albedo.mul(share.y).mul(self),
      roughness: shore.roughness,
      normal: tsl.transformNormalToView(read.normal).normalize(),
      ambient: (light) => {
        skyAmbient(sky.mul(read.occlusion))(light);
        light.indirectSpecular.mulAssign(facadeReflection(skin.film, skin.damp));
        light.indirectSpecular.addAssign(lampReflection(read.normal, skin.film, skin.damp));
      },
    };
  }
}

export function createTerrainMaterial(
  cfg: GameConfig['terrain'],
  image: PhotoImage,
  rect: ChunkRect,
  roads: RoadShading | null,
  sky: THREE.Texture,
): THREE.MeshStandardMaterial {
  return new TerrainMaterial(cfg, image, rect, roads, sky) as unknown as THREE.MeshStandardMaterial;
}

/**
 * Terreno lejano: la vista general de todo el mundo, sin grano de detalle, y se
 * descarta donde la máscara marca que ya hay un chunk detallado.
 */
class FarTerrainMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'FarTerrainMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['terrain'],
    overview: THREE.Texture,
    private readonly mask: THREE.DataTexture,
    private readonly chunks: { size: number; nx: number; nz: number; xmin: number; zmin: number },
  ) {
    super(
      { color: new THREE.Color(cfg.litShare, cfg.litShare, cfg.litShare), roughness: cfg.roughness, metalness: 0 },
      { photo: overview, photoMatrix: new THREE.Matrix3(), cuts: true },
    );
  }

  protected surface(builder: Node): Surface {
    const { float, floor, positionWorld, vec2 } = tsl;
    const { size, nx, nz, xmin, zmin } = this.chunks;
    const cell = floor(positionWorld.xz.sub(vec2(xmin, zmin)).div(size));
    sharedTexture(this.mask).sample(cell.add(0.5).div(vec2(nx, nz))).r.greaterThan(0.5).discard();
    const image = fieldGreen(photo.rgb, ...(this.cfg.ground.green as [number, number])).mul(soakShade(lighting.uWet.mul(pavement.rain.film.open), 0)).toVar();
    const night = nightIrradiance(builder, float(0));
    return {
      color: tsl.materialReference('color', 'color').mul(image),
      emissive: image.mul(this.cfg.selfLight).mul(lighting.uSelfLight.add(night.mul(nightLight.uNightSurface.z))),
    };
  }
}

export function createFarTerrainMaterial(
  cfg: GameConfig['terrain'],
  overview: THREE.Texture,
  mask: THREE.DataTexture,
  chunks: { size: number; nx: number; nz: number; xmin: number; zmin: number },
): THREE.MeshStandardMaterial {
  return new FarTerrainMaterial(cfg, overview, mask, chunks) as unknown as THREE.MeshStandardMaterial;
}

/** Valores de los edificios (config/buildings.json): los comparten todos los tramos. */
const buildingValues = once((cfg: GameConfig['buildings']) => {
  const ind = cfg.industrial;
  const facade = facadeValues(cfg.facade);
  return {
    counts: facade.counts,
    shopFallback: facade.shopFallback,
    values: {
      uFloorH: { value: cfg.floorHeight },
      uWinW: { value: cfg.windowSpacing },
      uAO: { value: cfg.aoStrength },
      uWindowColor: { value: color(cfg.windowColor) },
      uGlassColor: { value: color(cfg.glassColor) },
      uGlassRough: { value: cfg.glassRoughness },
      uRoofShade: { value: cfg.roofShade },
      uRoofTrim: { value: cfg.trimShade },
      uShedA: { value: new THREE.Vector4(ind.ribPeriod, ind.ribShade, ind.plinthHeight, ind.plinthShade) },
      uShedB: { value: new THREE.Vector4(ind.bandTop, ind.bandBottom, ind.bandWindow, ind.doorSpacing) },
      uShedC: { value: new THREE.Vector4(ind.doorWidth, ind.doorHeight, ind.doorProbability, ind.doorShade) },
      uShedSlat: { value: ind.slat },
      // Gradería: canto de cada fila (m) y cuánto más claro; pie del muro (m) y cuánto más oscuro.
      uStand: {
        value: new THREE.Vector4(cfg.stands.nosing, cfg.stands.nosingShade, cfg.stands.baseHeight, cfg.stands.baseShade),
      },
      // Respaldos de los asientos: alto de la franja (m), ancho de un asiento (m), parte que es
      // junta y cuánto más oscura.
      uStandSeat: {
        value: new THREE.Vector4(cfg.stands.seatBand, cfg.stands.seatWidth, cfg.stands.seatGap, cfg.stands.seatGapShade),
      },
      ...facade.values,
    },
  };
});

export type BuildingValues = ReturnType<typeof buildingValues>;

/**
 * Edificios: fachadas procedurales (pisos, ventanas, vidrio, locales, oclusión en la base)
 * y techos con la foto satelital proyectada desde arriba (también en las aguas de teja).
 * Atributos: aFacade = (u perímetro, v altura, alto del muro, superficie + registro de locales y
 *            azar del edificio: ver SURFACE), aTint = (rgb, estilo: bajo/alto/vidrio/casa de
 *            teja/tanque/galpón). Códigos en formats/buildings.ts. `shops` = tabla de locales del
 *            chunk (ver render/facade.ts → shopTableTexture).
 * Luz ambiente y reflejos: el entorno de la escena (cielo + rebote del suelo, ver environment.ts).
 */
class BuildingMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'BuildingMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['buildings'],
    roof: PhotoImage,
    rect: ChunkRect,
    sky: THREE.Texture,
    shops: THREE.Texture,
  ) {
    super(
      { roughness: cfg.roughness, metalness: 0, flatShading: true },
      {
        roofMap: roof.texture,
        roofMatrix: roof.matrix,
        roofRect: new THREE.Vector4(rect.x0, rect.z0, rect.size, cfg.roofImageryMix),
        shopTable: shops,
        skyMap: sky,
        skyRect: skyRect(rect),
      },
    );
  }

  protected surface(): Surface {
    const { attribute, float, materialRoughness, mix, normalWorld, select, vec3 } = tsl;
    const { buildingSurface, gyeFacadeSky, uGlassRough, uFacRoom } = facadeShading(buildingValues(this.cfg));
    const base = vec3(1).toVar();
    const glass = float(0).toVar();
    // Hueco (el vano de un portal): lo que se ve es lo de adentro, sin el brillo de la fachada.
    const hole = float(0).toVar();
    const lit = vec3(0).toVar();
    const inside = vec3(0).toVar();
    const glow = vec3(0).toVar();
    buildingSurface(base, glass, hole, lit, inside, glow);
    const facade = attribute('aFacade', 'vec4');
    return {
      color: base,
      roughness: mix(materialRoughness, uGlassRough, glass),
      hole,
      emissive: lit.mul(lighting.uWindowGlow).add(inside.mul(lighting.uSelfLight).mul(uFacRoom.z)).add(glow),
      // Altura sobre el suelo: la del punto en el muro; los techos, la del muro.
      above: select(facade.w.greaterThan(0.5), facade.z, facade.y),
      ambient: (light) => skyAmbient(gyeFacadeSky(normalWorld).toVar())(light),
    };
  }
}

export function createBuildingMaterial(
  cfg: GameConfig['buildings'],
  roof: PhotoImage,
  rect: ChunkRect,
  sky: THREE.Texture,
  shops: THREE.Texture,
): THREE.MeshStandardMaterial {
  return new BuildingMaterial(cfg, roof, rect, sky, shops) as unknown as THREE.MeshStandardMaterial;
}

/** Dibujo de las fachadas con volumen: uno para todos los tramos. */
const reliefSurface = once((cfg: GameConfig['buildings']) => reliefShading(buildingValues(cfg), cfg.relief, cfg.roughness));

/**
 * Edificios con volumen: la misma tabla con la que el worker armó sus piezas dice qué se pinta en cada
 * muro (ver formats/relief.ts). `near` = las piezas que solo se ven de cerca, con sus barandas.
 */
class ReliefMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'ReliefMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['buildings'],
    near: boolean,
    data: Record<string, unknown>,
  ) {
    super(
      { roughness: cfg.roughness, metalness: 0, flatShading: true, alphaToCoverage: near, side: near ? THREE.DoubleSide : THREE.FrontSide, shadowSide: THREE.DoubleSide },
      data,
    );
    this.positionNode = near ? reliefPosition.near : reliefPosition.volume;
    // Las piezas de cerca llevan su propio paño delante del muro liso: si van antes, el muro no se pinta dos veces.
    this.userData.turn = TURN.facades;
    this.userData.behind = !near;
  }

  protected surface(): Surface {
    const { cameraViewMatrix, float, max, mix, normalWorldGeometry, normalize, step, vec2, vec3, vec4 } = tsl;
    const values = buildingValues(this.cfg).values;
    const s = reliefSurface(this.cfg)();
    const normal = normalWorldGeometry.toVar();
    const { depth } = this.cfg.relief;
    const { r, g, b } = new THREE.Color(this.cfg.relief.bounce.color).multiplyScalar(this.cfg.relief.bounce.gain);
    const bounce = vec3(r, g, b);
    const street = new THREE.Color(this.cfg.relief.bounce.street.color);
    return {
      color: s.color,
      alpha: this.alphaToCoverage ? s.alpha : undefined,
      roughness: mix(s.roughness, values.uGlassRough.value as number, s.glass),
      normal: normalize(cameraViewMatrix.mul(vec4(s.normal, 0)).xyz),
      emissive: s.lit
        .mul(lighting.uWindowGlow)
        .add(s.inside.mul(lighting.uSelfLight).mul((values.uFacRoom.value as THREE.Vector4).z))
        .add(s.glow),
      above: s.above,
      ambient: (light) => {
        skyAmbient(s.sky)(light);
        // Bajo techo la luz que llega es la que rebota de la calle, no el azul del cielo.
        light.indirectDiffuse.mulAssign(mix(vec3(1), bounce, s.sky.oneMinus()));
        // Un portal ve poco cielo pero mucha calle: lo que ella devuelve del sol no lo tapa el edificio.
        const sunny = lighting.uSelfLight.div(nightLight.uNightSurface.z).mul(nightLight.uLightsOn.oneMinus());
        light.indirectDiffuse.addAssign(s.color.mul(vec3(street.r, street.g, street.b)).mul(sunny).mul(s.street).div(Math.PI));
      },
      // Sombra del espesor del muro sobre el vidrio: se ve igual de cerca y de lejos, sin gastar mapa de sombras.
      sunlit: (direction) => {
        const world = vec4(direction, 0).mul(cameraViewMatrix).xyz;
        const along = vec3(normal.z, 0, normal.x.negate());
        const reach = vec2(world.dot(along), world.y).mul(float(depth).div(max(world.dot(normal), 0.05))).toVar();
        const soft = 0.012;
        const inside = tsl
          .smoothstep(s.recess.x.sub(soft), s.recess.x.add(soft), reach.x)
          .mul(tsl.smoothstep(s.recess.z.sub(soft), s.recess.z.add(soft), reach.x).oneMinus())
          .mul(tsl.smoothstep(s.recess.w.sub(soft), s.recess.w.add(soft), reach.y).oneMinus());
        return inside.mul(step(0, world.dot(normal)));
      },
    };
  }
}

export interface ReliefMaterials {
  volume: THREE.Material;
  near: THREE.Material;
}

export function createReliefMaterials(
  cfg: GameConfig['buildings'],
  roof: PhotoImage,
  rect: ChunkRect,
  sky: THREE.Texture,
  shops: THREE.Texture,
  table: THREE.Texture,
  rise: THREE.Vector3,
): ReliefMaterials {
  const data = () => ({
    roofMap: roof.texture,
    roofMatrix: roof.matrix,
    roofRect: new THREE.Vector4(rect.x0, rect.z0, rect.size, cfg.roofImageryMix),
    shopTable: shops,
    reliefTable: table,
    rise,
    skyMap: sky,
    skyRect: skyRect(rect),
  });
  return { volume: new ReliefMaterial(cfg, false, data()), near: new ReliefMaterial(cfg, true, data()) };
}

/** Cambia la oclusión ambiental de un chunk de terreno o de edificios (ver world/skyOcclusion.ts). */
export function setSkyMap(material: THREE.Material, texture: THREE.Texture): void {
  if (material instanceof SurfaceMaterial) material.setData('skyMap', texture);
}

/**
 * Un material que se suelta deja de nombrar sus texturas, que se sueltan con él: lo que todavía se compila con él
 * (toma varios cuadros) las volvería a subir, ya sin sus datos.
 */
export function forgetReliefMaps(material: THREE.Material, roof: PhotoImage, sky: THREE.Texture, shops: THREE.Texture, table: THREE.Texture): void {
  setRoofImage(material, roof);
  setSkyMap(material, sky);
  if (!(material instanceof ReliefMaterial)) return;
  material.setData('shopTable', shops);
  material.setData('reliefTable', table);
}

/** Cambia la foto de un chunk de terreno. */
export function setPhoto(material: THREE.Material, image: PhotoImage): void {
  if (!(material instanceof TerrainMaterial)) return;
  material.setData('photo', image.texture);
  material.setData('photoMatrix', image.matrix);
}

/** Cambia la vista general del suelo lejano. */
export function setFarPhoto(material: THREE.Material, overview: THREE.Texture): void {
  if (material instanceof FarTerrainMaterial) material.setData('photo', overview);
}

/** Cambia la foto de los techos de un chunk de edificios. */
export function setRoofImage(material: THREE.Material, roof: PhotoImage): void {
  if (!(material instanceof BuildingMaterial || material instanceof ReliefMaterial)) return;
  material.setData('roofMap', roof.texture);
  material.setData('roofMatrix', roof.matrix);
}
