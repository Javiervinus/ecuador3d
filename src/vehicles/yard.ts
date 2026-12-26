import config from '../../config/vehicles.json';
import { FINISH, PLACE, type VehicleMesh } from './meshBuilder';
import { LEVELS, vehicleMesh } from './models';

/** Un tramo del índice. */
export interface Span {
  start: number;
  count: number;
}

/** Todos los tipos y niveles en una sola malla, sin three.js: se puede armar en un worker. */
export interface Yard {
  mesh: VehicleMesh;
  /** De cada tipo, por nivel, su tramo. */
  spans: Map<string, Span[]>;
  /** La caja que los envuelve a todos (m). */
  min: [x: number, y: number, z: number];
  max: [x: number, y: number, z: number];
}

/** Las listas una tras otra. */
function joined<T extends Float32Array | Int8Array | Uint8Array>(lists: readonly T[]): T {
  const out = new (lists[0].constructor as new (length: number) => T)(lists.reduce((n, list) => n + list.length, 0));
  let at = 0;
  for (const list of lists) {
    out.set(list, at);
    at += list.length;
  }
  return out;
}

function boxOf(place: Float32Array): Pick<Yard, 'min' | 'max'> {
  const min: Yard['min'] = [Infinity, Infinity, Infinity];
  const max: Yard['max'] = [-Infinity, -Infinity, -Infinity];
  for (let o = 0; o < place.length; o += PLACE) {
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c], place[o + c]);
      max[c] = Math.max(max[c], place[o + c]);
    }
  }
  return { min, max };
}

/** Arma los de config/vehicles.json y los junta. Entre un `yield` y el siguiente hay uno solo, en un nivel. */
export function* yardSteps(): Generator<void, Yard> {
  const all: VehicleMesh[] = [];
  const spans: Yard['spans'] = new Map();
  let start = 0;
  for (const name of Object.keys(config.types)) {
    const own: Span[] = [];
    for (let level = 0; level < LEVELS; level++) {
      const mesh = vehicleMesh(name, level);
      const { length: count } = mesh.index;
      all.push(mesh);
      own.push({ start, count });
      start += count;
      yield;
    }
    spans.set(name, own);
  }
  const place = joined(all.map((mesh) => mesh.place));
  const index = place.length / PLACE > 65535 ? new Uint32Array(start) : new Uint16Array(start);
  let at = 0;
  let base = 0;
  for (const mesh of all) {
    for (const k of mesh.index) index[at++] = k + base;
    base += mesh.finish.length / FINISH;
  }
  yield;
  const mesh = { place, normals: joined(all.map((it) => it.normals)), finish: joined(all.map((it) => it.finish)), look: joined(all.map((it) => it.look)), index };
  return { mesh, spans, ...boxOf(place) };
}
