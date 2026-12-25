import * as THREE from 'three/webgpu';
import config from '../../../config/tunnels.json';
import type { WorldManifest } from '../../core/types';
import { markStill } from '../../render/three/observer';
import type { SignAtlasConfig } from '../../render/signAtlas';
import { sendOnce } from '../../render/three/sendOnce';
import { tunnelMaterial } from '../../render/tunnelMaterial';
import type { DeckLamps } from '../bridges';
import { GroundZone } from '../grounds/grounds';
import type { Heightmap } from '../heightmap';
import { Bore, type TunnelInfo } from './bore';
import { buildTunnel } from './build';
import { addRoads } from './roads';
import { buildBoards } from './signs';

type TrafficInfo = NonNullable<WorldManifest['traffic']>;

/** Los que están abiertos. En la dirección, `?tuneles=0`, `?tuneles=1` (todos) o sus nombres con comas prueban otros. */
const wanted = (): TunnelInfo[] => {
  const list: TunnelInfo[] = config.list;
  const asked = new URLSearchParams(globalThis.location?.search ?? '').get('tuneles');
  if (asked === null) return list.filter((it) => it.open);
  return asked === '1' ? list : list.filter((it) => asked.split(',').includes(it.id));
};

/**
 * Los túneles para carros (config/tunnels.json): lo que se ve, el piso y el techo de quien va adentro, la losa
 * del falso túnel y sus calles. Un solo constructor para todos.
 */
export class Tunnels {
  readonly group = new THREE.Group();
  readonly bores: readonly Bore[];

  constructor(heightmap: Heightmap) {
    this.group.name = 'tunnels';
    this.bores = wanted().map((info) => new Bore(info, config, heightmap));
  }

  /** Las zonas donde quitan el relieve (se ponen antes de armar nada). */
  zones(): GroundZone[] {
    return this.bores.map((bore) => new GroundZone(`tunel-${bore.info.id}`, bore.zone(), true));
  }

  /** Los postes de las rampas, donde los de los datos se van con el relieve, junto a los de los puentes. */
  lamps(deck: DeckLamps | null): DeckLamps | null {
    const { height, inset, led } = config.lamps;
    const posts = this.bores.flatMap((bore) =>
      (bore.info.lamps ?? []).map(([end, out, side]) => {
        const s = end ? bore.length + out : -out;
        const off = side * (config.section.half - inset);
        const at = bore.line.point(s, off);
        const road = bore.line.point(s, 0);
        return { x: at.x, z: at.z, y: bore.floor(s, off), arm: Math.atan2(road.z - at.z, road.x - at.x) };
      }),
    );
    if (!posts.length) return deck;
    const joined = <T extends Float32Array | Uint8Array>(own: T | undefined, more: ArrayLike<number>): T => {
      const all = new (more instanceof Uint8Array ? Uint8Array : Float32Array)((own?.length ?? 0) + more.length);
      if (own) all.set(own);
      all.set(more, own?.length ?? 0);
      return all as T;
    };
    return {
      count: (deck?.count ?? 0) + posts.length,
      x: joined(deck?.x, Float32Array.from(posts, (p) => p.x)),
      z: joined(deck?.z, Float32Array.from(posts, (p) => p.z)),
      y: joined(deck?.y, Float32Array.from(posts, (p) => p.y)),
      h: joined(deck?.h, new Float32Array(posts.length).fill(height)),
      arm: joined(deck?.arm, Float32Array.from(posts, (p) => p.arm)),
      flags: joined(deck?.flags, new Uint8Array(posts.length).fill(led)),
      ground: joined(deck?.ground, new Uint8Array(posts.length).fill(1)),
      pole: joined(deck?.pole, new Uint8Array(posts.length).fill(1)),
    };
  }

  build(atlas: SignAtlasConfig): void {
    for (const bore of this.bores) {
      const geometry = buildTunnel(bore);
      sendOnce(geometry);
      const mesh = new THREE.Mesh(geometry, tunnelMaterial(config));
      mesh.name = `tunnel-${bore.info.id}`;
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      markStill(mesh);
      this.group.add(mesh);
    }
    const list = config.boards.list.filter((board) => this.bores.some((bore) => bore.info.id === board.tunnel));
    const boards = list.length ? buildBoards(list, config.boards.style, atlas, this.bores[0].heightmap) : null;
    if (!boards) return;
    sendOnce(boards.geometry);
    markStill(boards);
    this.group.add(boards);
  }

  /** Piso del túnel para quien está ahí a esa altura, o NaN si no va por dentro de ninguno. */
  floorAt(x: number, z: number, y: number): number {
    for (const bore of this.bores) {
      const floor = bore.floorAt(x, z, y);
      if (!Number.isNaN(floor)) return floor;
    }
    return NaN;
  }

  /** Lo que se pisa ahí a esa altura, adentro o sobre la losa, o NaN si no es de ningún túnel. */
  standAt(x: number, z: number, y: number): number {
    for (const bore of this.bores) {
      const floor = bore.standAt(x, z, y);
      if (!Number.isNaN(floor)) return floor;
    }
    return NaN;
  }

  /** Piso del túnel que pasa por debajo de (x, z), a cualquier altura (0 si no hay). */
  under(x: number, z: number): number {
    for (const bore of this.bores) {
      const floor = bore.under(x, z);
      if (!Number.isNaN(floor)) return floor;
    }
    return 0;
  }

  inside(x: number, z: number, y: number): boolean {
    return this.bores.length > 0 && !Number.isNaN(this.floorAt(x, z, y));
  }

  /** Cuánto de ese piso es la vereda, o null si no es de un túnel ni de sus rampas. */
  curbAt(x: number, z: number, y: number): number | null {
    for (const bore of this.bores) {
      const curb = bore.curbAt(x, z, y);
      if (curb !== null) return curb;
    }
    return null;
  }

  ceilingAt(x: number, z: number, y: number): number {
    let top = Infinity;
    for (const bore of this.bores) top = Math.min(top, bore.ceilingAt(x, z, y));
    return top;
  }

  deckAt(x: number, z: number, maxY: number): number {
    let top = -Infinity;
    for (const bore of this.bores) top = Math.max(top, bore.deckAt(x, z, maxY));
    return top;
  }

  wallTop(x: number, z: number, y: number): number {
    let top = -Infinity;
    for (const bore of this.bores) top = Math.max(top, bore.wallTop(x, z, y));
    return top;
  }

  /** Aparta de las paredes a la cámara de quien va adentro, que mira a `target`. */
  keepClear(at: THREE.Vector3, target: THREE.Vector3): void {
    for (const bore of this.bores) bore.keepClear(at, target);
  }

  /** Metros hasta la boca más cercana para quien va adentro (0 afuera). */
  depth(x: number, z: number, y: number): number {
    for (const bore of this.bores) if (!Number.isNaN(bore.floorAt(x, z, y))) return Math.min(bore.line.at.s, bore.length - bore.line.at.s);
    return 0;
  }

  /** Cuánto le quita el túnel a la luz del cielo a una cámara que va adentro: 0 afuera, 1 bien adentro. */
  shade(x: number, z: number, y: number): number {
    return this.bores.length ? Math.min(1, this.depth(x, z, y) / config.light.ambient.metres) : 0;
  }

  /** La red del tráfico con sus calles, en pasos cortos. */
  *roads(buffer: ArrayBuffer, info: TrafficInfo): ReturnType<typeof addRoads> {
    return this.bores.length ? yield* addRoads(buffer, info, this.bores) : { buffer, info };
  }
}
