/**
 * El índice de los lugares: corre cada uno sin dibujarlo y apunta lo que la ciudad necesita saber antes de que llegue su
 * archivo (`PlaceSummary`). Trae los archivos de todos, así que no va en lo que se baja: solo corre al armar el juego
 * (server/placesIndex.ts) y en las pruebas.
 */
import renderConfig from '../../../config/render.json';
import { GeoFrame } from '../../core/geo';
import type { GameConfig } from '../../core/types';
import type { Heightmap } from '../heightmap';
import type { Place, PlaceKit } from '../placeKit';
import { middle } from './footing';
import { fileOf, placeFrame, typeOf, whereOf } from './list';
import type { Live } from './live';
import { type Frame, toWorld } from './physics';
import { fromRepo, placesOf } from './repo';
import { BLANK, solidPass } from './solidPass';
import type { PlaceGifts, PlaceSummary } from './summary';

type Terrain = Pick<Heightmap, 'sample'>;

/** Dos suelos cualquiera: donde las alturas de un lugar salen de su suelo, sobre cualquiera quedan a lo mismo. */
const LEVEL: Terrain = { sample: () => 0 };
const SLOPE: Terrain = { sample: (x, z) => x * 0.013 + z * 0.021 };
/** Hasta aquí dos alturas son la misma (m). */
const SAME = 1e-6;

const nothing = (): void => {};
/** Lo que se mueve y se prende no hace falta aquí. */
const STILL: Live = { fog: renderConfig.fog as GameConfig['render']['fog'], waterLevel: 0, ledMaterial: () => BLANK, each: nothing, reflect: nothing };

/** Sin los decimales que deja una cuenta. */
const clean = (value: number): number => Math.round(value * 1e9) / 1e9;

/** Apunta lo que un lugar le da a la ciudad mientras se arma, con las alturas sobre su suelo. */
function collect(frame: Frame, terrain: Terrain): { gifts: PlaceGifts; kit: Pick<PlaceKit, 'tree' | 'palm' | 'car' | 'seat'> } {
  const gifts: PlaceGifts = { trees: [], palms: [], cars: [], seats: [] };
  const ground = (lx: number, lz: number): number => {
    const { x, z } = toWorld(frame, lx, lz);
    return terrain.sample(x, z);
  };
  const kit = {
    tree: (x, z, y, height, radius, color) => {
      const { r, g, b } = color.clone().convertLinearToSRGB();
      gifts.trees.push([x, z, clean(y - ground(x, z)), height, radius, r, g, b]);
    },
    palm: (x, z, y, height, on) => {
      const lift = clean(y - (on ? middle(ground, on) : ground(x, z)));
      gifts.palms.push(on ? [x, z, lift, height, on] : [x, z, lift, height]);
    },
    car: (x, z, angle, lift) => void gifts.cars.push([x, z, angle, lift]),
    seat: (x, z, face, seat) => void gifts.seats.push([x, z, face, seat]),
  } satisfies Partial<PlaceKit>;
  return { gifts, kit };
}

/** Un lugar, armado sin dibujarlo sobre ese suelo. */
export async function summarize(place: Place, geo: GeoFrame, terrain: Terrain): Promise<PlaceSummary> {
  const type = typeOf(place);
  const file = await fileOf(place, fromRepo);
  // Aquí y no al jugar: lo que se baja es esto mismo.
  type.check(file, whereOf(place, type));
  const frame = placeFrame(place, geo);
  const { gifts, kit } = collect(frame, terrain);
  const pass = solidPass({ place, type, file, frame }, terrain, { ...kit, live: STILL });
  let step = pass.next();
  while (!step.done) step = pass.next();
  const { sites, records } = step.value;
  const reach = (some: typeof sites): number => Math.max(0, ...some.map((s) => Math.hypot(s.x - frame.x, s.z - frame.z) + s.r));
  return {
    place,
    ...(type.landmark && { file }),
    // El lugar entero no cuenta: si se partió, su círculo solo tiene lo que quedó afuera de los pedazos.
    radius: reach(sites.slice(0, -1)),
    height: Math.max(0, ...records.map((r) => r.y1 - r.y0)),
    extent: reach(sites),
    signs: type.signs(file),
    lights: type.lights(file),
    clear: type.clear(file),
    ...(type.bridges && { bridges: type.bridges(file) }),
    ...gifts,
  };
}

/** Falla si algo que da el lugar está a una altura que no sale de su suelo: el índice no sabría ponerlo sobre el de verdad. */
export function onItsGround(place: Place, { trees, palms }: PlaceGifts, sloped: PlaceGifts): void {
  for (const [what, here, there] of [['árbol', trees, sloped.trees], ['palmera', palms, sloped.palms]] as const) {
    here.forEach(([x, z, lift], k) => {
      if (Math.abs(lift - there[k][2]) > SAME) throw new Error(`${whereOf(place, typeOf(place))}: la altura de su ${what} en (${x}, ${z}) no sale del suelo que tiene debajo (kit.palm → on)`);
    });
  }
}

/** El índice de todos los lugares de la lista. */
export async function summarizeAll(cfg: GameConfig['monuments'], geo: GeoFrame): Promise<PlaceSummary[]> {
  const each = (await placesOf(cfg)).map(async (place) => {
    const summary = await summarize(place, geo, LEVEL);
    onItsGround(place, summary, await summarize(place, geo, SLOPE));
    return summary;
  });
  return Promise.all(each);
}

/** Lo calculado, sin los decimales que sobran: un milímetro son tres y aquí quedan nueve. */
const rounded = (summary: PlaceSummary): PlaceSummary => JSON.parse(JSON.stringify(summary, (_, value: unknown) => (typeof value === 'number' ? clean(value) : value)));

/**
 * El índice como viaja. Los letreros van tal como están en el archivo de su lugar: cuando llega, los busca en el atlas por
 * su medida exacta.
 */
export const indexOf = async (cfg: GameConfig['monuments'], city: ConstructorParameters<typeof GeoFrame>[0]): Promise<string> =>
  JSON.stringify((await summarizeAll(cfg, new GeoFrame(city))).map((summary) => ({ ...rounded(summary), signs: summary.signs })));
