/** Los lugares modelados, armados sin pantalla ni mapa, y lo que cada uno deja además de lo que se dibuja. */
import renderConfig from '../config/render.json';
import monumentsConfig from '../config/monuments.json';
import { GeoFrame } from '../src/core/geo';
import type { Heightmap } from '../src/world/heightmap';
import { Monuments } from '../src/world/monuments';
import * as asks from '../src/world/places/city';
import * as gifts from '../src/world/places/gifts';
import { fileOf } from '../src/world/places/list';
import type { Site } from '../src/world/places/physics';
import { fromRepo, placesOf } from '../src/world/places/repo';
import { summarize } from '../src/world/places/summarize';
import type { PlaceSummary } from '../src/world/places/summary';
import city from './city.json';
import { exact } from './fingerprint';

type Config = typeof monumentsConfig;
type Fog = ConstructorParameters<typeof Monuments>[0]['fog'];
type Outline = Monuments['records'][number];

/** Un suelo ondulado cualquiera: así lo que sale no depende del mapa, que no está en git. */
export const ground = {
  sample: (x: number, z: number) => 3 + Math.sin(x * 0.01) + Math.cos(z * 0.01),
  raw: () => 3,
  grounds: undefined,
} as unknown as Heightmap;

export const geo = new GeoFrame(city as ConstructorParameters<typeof GeoFrame>[0]);

export interface Built {
  id: string;
  /** Lo que el índice sabe de él, sobre este suelo. */
  places: readonly PlaceSummary[];
  monuments: Monuments;
}

const summaries = async (list: Config['list']): Promise<PlaceSummary[]> => Promise.all((await placesOf({ ...monumentsConfig, list })).map((place) => summarize(place, geo, ground)));

/** Los lugares de `list` tal como se abre el juego: de pie solo los que se ven desde toda la ciudad. `known`: lo que se sabe de ellos, si no se calcula aquí. */
export async function open(id: string, list: Config['list'], known?: readonly PlaceSummary[]): Promise<Built> {
  const places = known ?? (await summaries(list));
  const fog = renderConfig.fog as Fog;
  const monuments = new Monuments({ cfg: monumentsConfig, places, fileOf: (place) => fileOf(place, fromRepo), geo, heightmap: ground, waterLevel: city.waterLevel, fog });
  return { id, places, monuments };
}

/** Los mismos, ya todos de pie: uno detrás de otro, en el orden de la lista. */
async function build(id: string, list: Config['list']): Promise<Built> {
  const built = await open(id, list);
  for (const arriving of built.monuments['arriving']) await arriving.stand();
  return built;
}

/**
 * Cada lugar armado solo, sin los demás: así su huella es suya, y sumar, quitar o cambiar de orden otro no la mueve.
 * Juntos comparten la hoja donde van pintados los letreros, y el sitio de cada uno depende de cuántos haya.
 */
export const eachPlace = (): Promise<Built[]> => Promise.all(monumentsConfig.list.map((place) => build(place.id, [place])));

/** Todos en la misma ciudad, como los arma el juego. */
export const wholeCity = (): Promise<Built> => build('ciudad', monumentsConfig.list);

/** A qué pedazo del lugar le toca un contorno: al del centro más cercano. */
function nearest(sites: readonly { x: number; z: number }[], { minX, maxX, minZ, maxZ }: Outline): number {
  const away = sites.map((s) => Math.hypot(s.x - (minX + maxX) / 2, s.z - (minZ + maxZ) / 2));
  return away.indexOf(Math.min(...away));
}

/** Los pedazos de la física. Son privados a propósito: nadie más los necesita, y todas las pruebas los piden aquí. */
export const sitesOf = (monuments: Monuments): readonly Site[] => monuments['physics'].sites;

/** Una línea por pedazo de la física: dónde está, con qué se choca o se pisa y los contornos que le tocan. */
export function physicsOf({ id, monuments }: Built): string[] {
  const sites = sitesOf(monuments);
  const outlines = sites.map((): Outline[] => []);
  for (const outline of monuments.records) outlines[nearest(sites, outline)].push(outline);
  return sites.map((s, i) => {
    const at = `${s.x.toFixed(1)}, ${s.z.toFixed(1)}`;
    const mine = outlines[i];
    return `${id} (${at}): ${s.shapes.length} piezas ${exact([s.x, s.z, s.r, s.shapes])}, ${mine.length} contornos ${exact(mine)}`;
  });
}

/** Todas las piezas y todos los contornos, uno por uno y en su orden. */
export const solidsOf = ({ monuments }: Built): { pieces: string[]; outlines: string[] } => ({
  pieces: sitesOf(monuments).flatMap((s) => s.shapes.map((shape) => exact([s.x, s.z, s.r, shape]))),
  outlines: monuments.records.map(exact),
});

/** Los LED de las ruedas que se reflejan en el agua, con el giro de ahora. */
export function reflections(monuments: Monuments): number[][] {
  const count = monuments.reflectedCount;
  const [positions, colors, powers] = [new Float32Array(count * 3), new Float32Array(count * 3), new Float32Array(count)];
  monuments.reflectedLights(positions, colors, powers);
  return [...powers].map((power, k) => [...positions.subarray(k * 3, k * 3 + 3), ...colors.subarray(k * 3, k * 3 + 3), power]);
}

/** Una línea con lo que un lugar le da a la ciudad y otros arman: cuántos hay de cada cosa y su resumen. */
export function givesOf({ id, places, monuments }: Built): string {
  const trees = gifts.treesOf(places, geo, ground);
  const palms = gifts.palmsOf(places, geo, ground);
  const cars = gifts.carsOf(places, geo);
  const seats = gifts.seatsOf(places, geo);
  const lanterns = asks.lanterns(places, geo, ground);
  const bridges = asks.fromBridges(places);
  const crossings = asks.footbridges(places, geo);
  const clearings = asks.clearings(places, geo);
  const exclusions = asks.exclusions(places, geo);
  const reflected = reflections(monuments);
  const lists: [number, string, unknown][] = [
    // Ocho números por árbol (ver `treesOf`).
    [trees.length / 8, 'árboles', [...trees]],
    [palms.length, 'palmeras', palms],
    [seats.length, 'asientos', seats],
    [cars.x.length, 'autos', Object.values(cars).map((list) => [...list])],
    [lanterns.count, 'luces de la calle', lanterns],
    [reflected.length, 'reflejos', reflected],
    [clearings.length, 'despejes', clearings],
    [exclusions.length, 'edificios de los datos que reemplaza', exclusions],
    [crossings.length, 'pasarelas de los datos que reemplaza', crossings],
    [bridges.decks.length + bridges.posts.length + bridges.opens.length, 'cambios en puentes', bridges],
  ];
  const given = lists.filter(([count]) => count > 0).map(([count, what, list]) => `${count} ${what} ${exact(list)}`);
  return `${id}: ${given.join(', ') || 'nada'}`;
}

type Root = Monuments['group']['children'][number];

/** Desde dónde se arma un lugar, la esfera que lo envuelve (fuera de la vista no se dibuja: `Monuments.cull`) y desde dónde se ve cada pieza suya que solo se ve de cerca o solo de lejos. */
export function distancesOf({ monuments }: Built, root: Root): string {
  const task = monuments.unseen.find((t) => t.x === root.position.x && t.z === root.position.z);
  const arrival = task ? `a ${task.reach.toFixed(2)} m de su borde, con ${task.radius.toFixed(2)} m de radio` : 'desde el inicio';
  const { center, radius } = monuments['extents'].find((e) => e.root === root)!.sphere;
  const sphere = `a ${radius.toFixed(3)} m de (${center.toArray().map((v) => v.toFixed(3)).join(', ')})`;
  const lines = monuments['lod']
    // Los que se arman desde el inicio no dicen de quién son: aquí hay un solo lugar.
    .filter((group) => (group.root ?? root) === root)
    .flatMap(({ x, z, items }) =>
      items.map(({ object, distance, near, perched }) => {
        const at = `${x.toFixed(1)}, ${z.toFixed(1)}`;
        return `${object.name || object.type}: a ${near ? 'menos' : 'más'} de ${distance} m de (${at})${perched ? ', cuando ya se ven las plantas' : ''}\n`;
      }),
    );
  return `se arma: ${arrival}\nocupa: ${sphere}\n${lines.join('')}`;
}
