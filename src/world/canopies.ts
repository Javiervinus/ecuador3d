import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type RailPoint, type Sink, thin } from './bridgeRails';

/** Lo que lleva encima un paso peatonal (config/game.json → bridges.canopies.models): arcos o marcos cada tanto, diagonales, techo y el panel del costado. */
export type CanopyModel = GameConfig['bridges']['canopies']['models'][keyof GameConfig['bridges']['canopies']['models']];

/** Un marco del modelo a la medida de un tablero: la misma pieza se repite por todo el puente. */
export interface Rib {
  model: CanopyModel;
  half: number;
}

/** Canal del tablero (render/shading/deck.ts) para lo liso. */
const PLAIN = [0, 0, -1, 0] as const;
/** Lados del arco. */
const ARC = 8;
const UP = new THREE.Vector3(0, 1, 0);

/** El contorno de un marco, de un borde al otro (a lo ancho, alto): recto hasta `straight` y de ahí un medio óvalo de alto `rise` (0 = a escuadra). */
function outline({ rib: { straight, rise } }: CanopyModel, half: number, foot = 0): [number, number][] {
  const arc = Array.from({ length: rise ? ARC + 1 : 2 }, (_, i, all = rise ? ARC : 1): [number, number] => {
    const a = Math.PI * (1 - i / all);
    return [Math.cos(a) * half, straight + Math.sin(a) * rise];
  });
  return [[-half, foot], ...arc, [half, foot]];
}

/** La pieza de un marco, de pie en el eje del tablero: `x` a lo ancho, `z` a lo largo. */
export function ribGeometry({ model, half }: Rib): THREE.BufferGeometry {
  const { radius, sink, color } = model.rib;
  const [pos, nor, idx] = [[], [], []] as number[][];
  const line = outline(model, half, -sink);
  for (let k = 0; k + 1 < line.length; k++) {
    const [[x0, y0], [x1, y1]] = [line[k], line[k + 1]];
    const length = Math.hypot(x1 - x0, y1 - y0);
    const [dx, dy] = [(x1 - x0) / length, (y1 - y0) / length];
    // Cada tramo se mete un poco en el que sigue: en la esquina no queda hueco.
    const ends = [[x0 - dx * radius * 0.5, y0 - dy * radius * 0.5], [x1 + dx * radius * 0.5, y1 + dy * radius * 0.5]];
    const sides = [[-dy, dx, 0], [0, 0, 1], [dy, -dx, 0], [0, 0, -1]];
    for (let i = 0; i < 4; i++) {
      const n = sides[i];
      const t = sides[(i + 1) % 4];
      const at = pos.length / 3;
      // Mirando la cara de frente, `t` queda a un lado y el tramo al otro: el orden sale del producto de los dos.
      for (const [x, y] of ends) {
        for (const w of [-1, 1]) {
          pos.push(x + (n[0] + t[0] * w) * radius, y + (n[1] + t[1] * w) * radius, (n[2] + t[2] * w) * radius);
          nor.push(...n);
        }
      }
      idx.push(at, at + 1, at + 3, at, at + 3, at + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  const count = pos.length / 3;
  const c = new THREE.Color(color);
  const fill = (values: readonly number[]): number[] => Array.from({ length: count }, () => values).flat();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(fill([c.r, c.g, c.b]), 3));
  g.setAttribute('aSurfaceUv', new THREE.Float32BufferAttribute(fill([0, 0]), 2));
  g.setAttribute('aDeck', new THREE.Float32BufferAttribute(fill(PLAIN), 4));
  g.setIndex(idx);
  return g;
}

/** Una barra cuadrada entre dos puntos; `out` es hacia afuera del puente. */
function bar(mesh: Sink, p: THREE.Vector3, q: THREE.Vector3, out: THREE.Vector3, r: number, color: THREE.Color): void {
  const along = q.clone().sub(p).normalize();
  const up = along.clone().cross(out).normalize();
  const sides = [out, up, out.clone().negate(), up.clone().negate()];
  sides.forEach((n, i) => {
    const t = sides[(i + 1) % 4];
    const at = [p, q].flatMap((e) => [-1, 1].map((w) => e.clone().addScaledVector(n, r).addScaledVector(t, w * r)));
    const [a, b, c, d] = at.map((v) => mesh.vertex(v.x, v.y, v.z, n.x, n.y, n.z, color, 0, 0, PLAIN));
    mesh.quad(a, c, d, b);
  });
}

/** Una lámina a lo largo de la línea, con el contorno `shape` (a lo ancho, alto) y sus normales; se ve por los dos lados. */
function sheet(mesh: Sink, line: readonly RailPoint[], shape: readonly { at: readonly [number, number]; n: readonly [number, number] }[], color: THREE.Color, inside: THREE.Color, through: boolean): void {
  for (const [paint, turn] of [[color, 1], [inside, -1]] as const) {
    // Por el lado de adentro de un techo de policarbonato se ve la luz que lo atraviesa: la normal sigue mirando al cielo.
    const face = turn < 0 && !through ? -1 : 1;
    let last: number[] | null = null;
    for (const p of line) {
      // `nx`, `nz` se alargan en las esquinas; la normal, no.
      const unit = face / (Math.hypot(p.nx, p.nz) || 1);
      const row = shape.map(({ at: [o, v], n: [nx, ny] }) => mesh.vertex(p.x + p.nx * o, p.y + v, p.z + p.nz * o, p.nx * nx * unit, ny * face, p.nz * nx * unit, paint, p.s, v, PLAIN));
      if (last) for (let i = 0; i + 1 < row.length; i++) mesh.quad(last[i], last[i + 1], row[i + 1], row[i], face !== turn);
      last = row;
    }
  }
}

/**
 * El techo de un tramo a nivel de un paso peatonal, por la línea de su eje (`nx`, `nz`: hacia la derecha): la
 * lámina, las diagonales y los largueros a la malla; dónde va cada marco, a `ribs` (x, y, z y hacia la derecha).
 */
export function buildCanopy(mesh: Sink, ribs: number[], line: readonly RailPoint[], { model, half }: Rib): void {
  const { rib, brace, eaves, roof, panel } = model;
  const metal = new THREE.Color(rib.color);
  const thinned = thin(line, 4);
  const [s0, s1] = [line[0].s, line[line.length - 1].s];
  // Sin marcos (`every` 0) quedan el panel y los postes de luz.
  const bays = rib.every ? Math.max(1, Math.round((s1 - s0) / rib.every)) : 1;
  const spots = Array.from({ length: bays + 1 }, (_, k) => {
    const s = s0 + ((s1 - s0) * k) / bays;
    let i = 0;
    while (i < line.length - 2 && line[i + 1].s < s) i++;
    const [a, b] = [line[i], line[i + 1]];
    const t = THREE.MathUtils.clamp((s - a.s) / (b.s - a.s || 1), 0, 1);
    const n = Math.hypot(a.nx, a.nz) || 1;
    return { at: new THREE.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t), out: new THREE.Vector3(a.nx / n, 0, a.nz / n) };
  });
  if (rib.every) for (const { at, out } of spots) ribs.push(at.x, at.y, at.z, out.x, out.z);

  for (const side of [-1, 1]) {
    const edge = (k: number, y: number): THREE.Vector3 => spots[k].at.clone().addScaledVector(spots[k].out, half * side).addScaledVector(UP, y);
    for (let k = 0; k < bays; k++) {
      const out = spots[k].out.clone().multiplyScalar(side);
      // Las diagonales van y vienen, como en la viga de celosía de la foto.
      if (brace) {
        const [from, to] = k % 2 ? [rib.straight, brace.from] : [brace.from, rib.straight];
        bar(mesh, edge(k, from), edge(k + 1, to), out, brace.radius, metal);
      }
      for (const y of eaves) bar(mesh, edge(k, y), edge(k + 1, y), out, rib.radius * 0.8, metal);
    }
    if (panel) {
      const o = (half + rib.radius + 0.03) * side;
      const shape = [panel.top, panel.bottom].map((v) => ({ at: [o, v] as const, n: [side, 0] as const }));
      sheet(mesh, thinned, side > 0 ? shape : [...shape].reverse(), new THREE.Color(panel.color), new THREE.Color(panel.back), false);
    }
  }

  if (roof) {
    const lift = rib.radius + 0.02;
    const top = outline(model, half + roof.overhang).slice(1, -1);
    const shape = top.map(([o, v]) => {
      const n = rib.rise ? new THREE.Vector2((o / half) * rib.rise, ((v - rib.straight) / rib.rise) * half + 0.15).normalize() : new THREE.Vector2(0, 1);
      return { at: [o, v + lift] as const, n: [n.x, n.y] as const };
    });
    const paint = new THREE.Color(roof.color);
    sheet(mesh, thinned, shape, paint, paint.clone().multiplyScalar(roof.through), true);
  }
}
