import * as THREE from 'three/webgpu';
import { arc, archPath, combine, faceted, pointedHole, roundHole } from './classical';

/**
 * Piezas góticas del kit clásico (world/classical.ts): rosetón, agujas caladas, pináculos, gabletes,
 * portadas de arquivoltas, tracerías y festones. Como allá: en metros, sin colores y, lo que va pegado
 * a un muro, en el plano x-y con la cara de afuera hacia +z.
 */

const TAU = Math.PI * 2;

/** Alto de un arco apuntado de luz `width` sobre su arranque (ver `pointedHole`). */
export function pointedRise(width: number, sharp: number): number {
  const h = width / 2;
  const r = Math.max(width * sharp, h);
  return Math.sqrt(r * r - (r - h) * (r - h));
}

const extrude = (shape: THREE.Shape, depth: number, curve: number): THREE.BufferGeometry => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: curve });

/**
 * Lo mismo para una silueta sin dibujo (sin uv), con índice y sin vértices de más: en las que llevan muchos
 * huecos `ExtrudeGeometry` gasta casi todo en biseles que aquí no hay. Para entre triangular y levantar los cantos.
 */
function* plate(shape: THREE.Shape, depth: number, curve: number): Generator<void, THREE.BufferGeometry> {
  const { shape: outline, holes } = shape.extractPoints(curve);
  const rings = [outline, ...holes].map((ring, k) => {
    // three.js cierra repitiendo el primer punto; el contorno va en sentido horario y los huecos al revés.
    const points = ring.filter((p, i) => p.distanceToSquared(ring[(i + ring.length - 1) % ring.length]) > 1e-12);
    return THREE.ShapeUtils.isClockWise(points) === (k === 0) ? points : points.reverse();
  });
  const faces = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
  yield;
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  const points = rings.flat();
  for (const [z, n] of [[0, -1], [depth, 1]]) for (const p of points) {
    position.push(p.x, p.y, z);
    normal.push(0, 0, n);
  }
  for (const [a, b, c] of faces) index.push(c, b, a, a + points.length, b + points.length, c + points.length);
  for (const ring of rings) for (const [j, p] of ring.entries()) {
    const q = ring[(j + ring.length - 1) % ring.length];
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const first = position.length / 3;
    position.push(p.x, p.y, 0, q.x, q.y, 0, q.x, q.y, depth, p.x, p.y, depth);
    for (let k = 0; k < 4; k++) normal.push((q.y - p.y) / length, (p.x - q.x) / length, 0);
    index.push(first, first + 1, first + 3, first + 1, first + 2, first + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  return g;
}

/** Silueta llena de un arco apuntado (el vidrio o el tímpano detrás del vano). */
export function pointedPanel(width: number, y0: number, impost: number, sharp: number, curve: number): THREE.BufferGeometry {
  return new THREE.ShapeGeometry(new THREE.Shape(archPath(0, y0, width, impost, sharp, curve).map((p) => new THREE.Vector2(p.x, p.y))), curve);
}

/** Anillo de un arco apuntado entre dos luces, desde su arranque, con `depth` de fondo hacia −z: una arquivolta. */
export function archivolt(outer: number, inner: number, impost: number, sharp: number, depth: number, curve: number): THREE.BufferGeometry {
  const rim = (w: number): THREE.Vector2[] => archPath(0, impost, w, impost, sharp, curve).map((p) => new THREE.Vector2(p.x, p.y));
  return extrude(new THREE.Shape([...rim(outer), ...rim(inner).reverse()]), depth, curve).translate(0, 0, -depth);
}

/** Hoja de rosetón: un gajo de punta fina adentro y cabeza redonda afuera, en el ángulo `a`. */
function petal(a: number, from: number, to: number, width: number, neck: number, curve: number): THREE.Path {
  const head = width / 2;
  const c = to - head;
  const points = [new THREE.Vector2(from, -neck / 2)];
  for (let k = 0; k <= curve; k++) {
    const t = -Math.PI / 2 + (Math.PI * k) / curve;
    points.push(new THREE.Vector2(c + Math.cos(t) * head, Math.sin(t) * head));
  }
  points.push(new THREE.Vector2(from, neck / 2));
  return new THREE.Path(points.map((p) => p.rotateAround(new THREE.Vector2(), a)));
}

/**
 * Por pasos: tracería de rosetón de radio `r` centrada en el origen: el ojo, `inner` gotas alrededor y dos rondas del
 * doble de gotas, trabadas como escamas, con un ojal entre cada dos cabezas de la última.
 */
export function* roseTracery(r: number, inner: number, depth: number, curve: number): Generator<void, THREE.BufferGeometry> {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, r, 0, TAU, false);
  shape.holes.push(roundHole(0, 0, r * 0.075));
  const step = TAU / inner;
  for (let k = 0; k < inner; k++) shape.holes.push(petal((k + 0.5) * step, r * 0.12, r * 0.39, r * 0.18, r * 0.03, curve));
  for (let k = 0; k < inner * 2; k++) {
    const between = (k * step) / 2;
    shape.holes.push(petal(between, r * 0.42, r * 0.685, r * 0.17, r * 0.03, curve));
    shape.holes.push(petal(between + step / 4, r * 0.62, r * 0.925, r * 0.25, r * 0.04, curve));
    shape.holes.push(roundHole(Math.cos(between) * r * 0.92, Math.sin(between) * r * 0.92, r * 0.035));
  }
  yield;
  return yield* plate(shape, depth, curve * 4);
}

/** Tracería de una ventana apuntada (llena su vano): dos lancetas y un ojo encima. */
export function lancetTracery(width: number, y0: number, impost: number, sharp: number, bar: number, depth: number, curve: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(archPath(0, y0, width, impost, sharp, curve).map((p) => new THREE.Vector2(p.x, p.y)));
  const w = (width - bar * 3) / 2;
  const low = impost - w * 0.5;
  for (const side of [-1, 1]) shape.holes.push(pointedHole((side * (w + bar)) / 2, y0 + bar, w, low, 0.8));
  const eye = width * 0.21;
  shape.holes.push(roundHole(0, low + pointedRise(w, 0.8) + eye * 0.78, eye));
  return extrude(shape, depth, curve);
}

/** Festón de arquillos apuntados que cuelgan de una faja: de x = 0 a `length`, con el tope en y = `height`. */
export function lace(length: number, height: number, pitch: number, depth: number, curve: number): THREE.BufferGeometry {
  const n = Math.max(1, Math.round(length / pitch));
  const w = length / n;
  const leg = w * 0.16;
  const span = w - leg;
  const impost = height * 0.42;
  const sharp = 0.75;
  const points = [new THREE.Vector2(length, height), new THREE.Vector2(0, height), new THREE.Vector2(0, 0)];
  for (let k = 0; k < n; k++) {
    points.push(new THREE.Vector2(k * w + leg / 2, 0));
    for (const p of archPath(k * w + w / 2, 0, span, impost, sharp, curve)) points.push(new THREE.Vector2(p.x, p.y));
  }
  points.push(new THREE.Vector2(length, 0));
  return extrude(new THREE.Shape(points), depth, curve);
}

/** Arcada de arquillos apuntados sobre columnas: `bays` vanos de x = 0 a `length`, la pared de arriba llega a `top`. */
export function arcadeHead(length: number, bays: number, impost: number, top: number, pier: number, sharp: number, depth: number, curve: number): THREE.BufferGeometry {
  const w = length / bays;
  const points = [new THREE.Vector2(length, top), new THREE.Vector2(0, top), new THREE.Vector2(0, impost)];
  for (let k = 0; k < bays; k++) for (const p of archPath((k + 0.5) * w, impost, w - pier, impost, sharp, curve)) points.push(new THREE.Vector2(p.x, p.y));
  points.push(new THREE.Vector2(length, impost));
  return extrude(new THREE.Shape(points), depth, curve).translate(0, 0, -depth);
}

/** Gablete: triángulo de `width` × `height` con el pie en y = 0 y un óculo ciego marcado por su borde. */
export function gablet(width: number, height: number, depth: number, rim: number): THREE.BufferGeometry {
  const h = width / 2;
  const outer = new THREE.Shape([new THREE.Vector2(-h, 0), new THREE.Vector2(h, 0), new THREE.Vector2(0, height)]);
  const inner = 1 - (rim * 2.6) / Math.min(width, height);
  const y = height * 0.33;
  outer.holes.push(new THREE.Path([new THREE.Vector2(-h, 0), new THREE.Vector2(0, height), new THREE.Vector2(h, 0)].map((p) => new THREE.Vector2(p.x * inner, y + (p.y - y) * inner))));
  const back = new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(-h, 0), new THREE.Vector2(h, 0), new THREE.Vector2(0, height)])).translate(0, 0, depth * 0.45);
  return combine([extrude(outer, depth, 1), back]);
}

const ring = (sides: number, r: number, y: number, turn: number): THREE.Vector3[] =>
  Array.from({ length: sides }, (_, k) => new THREE.Vector3(Math.cos((k / sides) * TAU + turn) * r, y, Math.sin((k / sides) * TAU + turn) * r));

/** Bolitas de hojarasca (crochets) a lo largo de un filo, de `a` a `b`. */
function crockets(a: THREE.Vector3, b: THREE.Vector3, count: number, size: number, out: THREE.Vector3): THREE.BufferGeometry[] {
  return Array.from({ length: count }, (_, k) => {
    const p = a.clone().lerp(b, (k + 0.6) / count).addScaledVector(out, size * 0.45);
    const s = size * (1 - (0.45 * k) / count);
    return new THREE.TetrahedronGeometry(s * 0.75).translate(p.x, p.y, p.z);
  });
}

/**
 * Pináculo: un fuste cuadrado con gabletes en sus cuatro caras y una aguja con hojarasca y bola. El pie en
 * y = 0. `leaves` = crochets por filo (0 = la aguja lisa, para los chicos).
 */
export function pinnacle(width: number, shaft: number, spire: number, leaves: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(width, shaft, width).translate(0, shaft / 2, 0)];
  const g = width * 0.95;
  for (let k = 0; k < 4; k++) {
    const face = new THREE.ExtrudeGeometry(new THREE.Shape([new THREE.Vector2(-width * 0.62, 0), new THREE.Vector2(width * 0.62, 0), new THREE.Vector2(0, g * 1.25)]), { depth: width * 0.12, bevelEnabled: false });
    parts.push(face.translate(0, shaft - g * 0.1, width * 0.5).rotateY((k * Math.PI) / 2));
  }
  const r = width * 0.56;
  const y0 = shaft;
  parts.push(faceted(new THREE.CylinderGeometry(width * 0.06, r, spire, 4, 1, true).rotateY(Math.PI / 4)).translate(0, y0 + spire / 2, 0));
  if (leaves > 0) {
    ring(4, r, y0, Math.PI / 4).forEach((foot) => {
      const out = new THREE.Vector3(foot.x, 0, foot.z).normalize();
      parts.push(...crockets(foot, new THREE.Vector3(0, y0 + spire, 0), leaves, width * 0.3, out));
    });
  }
  const ball = faceted(new THREE.OctahedronGeometry(width * 0.2)).translate(0, y0 + spire, 0);
  parts.push(ball);
  return combine(parts);
}

/**
 * Por pasos: aguja calada de `sides` caras, de radio `r0` abajo a `r1` arriba: cada cara es una celosía de huecos
 * apuntados en `rows` hileras, con un nervio de hojarasca en cada filo.
 */
export function* openSpire(sides: number, r0: number, r1: number, height: number, rows: number, thickness: number, rib: number, leaves: number, curve: number): Generator<void, THREE.BufferGeometry> {
  const half = Math.PI / sides;
  const inner = (r: number): number => r * Math.cos(half);
  const run = inner(r0) - inner(r1);
  const slant = Math.hypot(height, run);
  const w0 = r0 * Math.sin(half);
  const w1 = r1 * Math.sin(half);
  const shape = new THREE.Shape([new THREE.Vector2(-w0, 0), new THREE.Vector2(w0, 0), new THREE.Vector2(w1, slant), new THREE.Vector2(-w1, slant)]);
  // Las hileras se achican con la cara.
  const ratio = (w1 / w0) ** (1 / rows);
  const sum = Array.from({ length: rows }, (_, k) => ratio ** k).reduce((a, b) => a + b, 0);
  let y = 0;
  for (let k = 0; k < rows; k++) {
    const h = (slant * ratio ** k) / sum;
    const w = (w0 + ((w1 - w0) * (y + h)) / slant) * 2;
    const bar = w * 0.13;
    const two = k < rows / 2;
    const span = two ? (w - bar * 3.4) / 2 : w - bar * 3;
    if (span > 0.06) for (const side of two ? [-1, 1] : [0]) shape.holes.push(pointedHole((side * (span + bar)) / 2, y + h * 0.08, span, y + h * 0.88 - pointedRise(span, 0.9), 0.9));
    y += h;
  }
  const parts: THREE.BufferGeometry[] = [];
  const panel = extrude(shape, thickness, curve);
  for (let k = 0; k < sides; k++) {
    const face = panel.clone();
    // La cara se acuesta hacia el eje y gira a su lugar.
    face.translate(0, 0, -thickness).rotateX(-Math.atan2(run, height)).translate(0, 0, inner(r0)).rotateY(Math.PI / 2 - ((k + 0.5) / sides) * TAU);
    parts.push(face);
  }
  panel.dispose();
  yield;
  const up = new THREE.Vector3(0, 1, 0);
  const tops = ring(sides, r1, height, 0);
  ring(sides, r0, 0, 0).forEach((foot, k) => {
    const dir = tops[k].clone().sub(foot);
    const bar = new THREE.CylinderGeometry(rib * 0.6, rib, dir.length(), 4, 1, true);
    bar.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize()));
    const mid = foot.clone().lerp(tops[k], 0.5);
    parts.push(bar.translate(mid.x, mid.y, mid.z));
    if (leaves > 0) parts.push(...crockets(foot, tops[k], leaves, rib * 2.6, new THREE.Vector3(foot.x, 0, foot.z).normalize()));
  });
  yield;
  return combine(parts);
}

/** Cruz de hierro calada: dos brazos con remates en trébol, el pie en y = 0, los brazos a lo largo de x. */
export function finialCross(height: number, arm: number, thick: number, at: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(thick, height, thick).translate(0, height / 2, 0), new THREE.BoxGeometry(arm, thick, thick).translate(0, height * at, 0)];
  for (const [x, y] of [
    [0, height],
    [-arm / 2, height * at],
    [arm / 2, height * at],
  ])
    for (const [dx, dy] of [
      [0, 1],
      [1, 0],
      [-1, 0],
      [0, -1],
    ])
      parts.push(new THREE.OctahedronGeometry(thick * 0.9).translate(x + dx * thick, y + dy * thick, 0));
  parts.push(new THREE.TorusGeometry(arm * 0.2, thick * 0.35, 4, 12).translate(0, height * at, 0));
  return combine(parts);
}

/** Vértices de un polígono regular en planta (x, z). */
export const polygon = (cx: number, cz: number, r: number, sides: number, turn = 0): number[][] => arc(cx, cz, r, turn, turn + TAU, sides).slice(0, -1).map((p) => [p.x, p.z]);

/** Cuántos vértices hacia atrás busca `share` uno igual: los de una moldura o un muro repetido van seguidos. */
const LOOK_BACK = 40;

/**
 * La pieza con índice, sin los vértices que repite (misma posición y normal): las extrusiones y molduras de
 * three.js traen tres por triángulo. `keepUv`: también tienen que coincidir sus uv (piezas con dibujo).
 */
export function share(g: THREE.BufferGeometry, keepUv: boolean): THREE.BufferGeometry {
  if (g.index) return g;
  const names = keepUv && g.getAttribute('uv') ? ['position', 'normal', 'uv'] : ['position', 'normal'];
  const from = names.map((name) => g.getAttribute(name) as THREE.BufferAttribute);
  const total = from[0].count;
  // Todo seguido por vértice y sin funciones adentro: es lo que más se repite al armar una iglesia.
  const stride = from.reduce((n, attr) => n + attr.itemSize, 0);
  const into = new Float32Array(total * stride);
  const index: number[] = new Array(total);
  let count = 0;
  for (let k = 0; k < total; k++) {
    const at = count * stride;
    let c = at;
    for (const { array, itemSize } of from) for (let i = 0; i < itemSize; i++) into[c++] = array[k * itemSize + i];
    let v = count;
    const last = Math.max(0, count - LOOK_BACK) * stride;
    for (let j = at - stride; j >= last; j -= stride) {
      let i = 0;
      while (i < stride && Math.abs(into[j + i] - into[at + i]) <= 1e-4) i++;
      if (i < stride) continue;
      v = j / stride;
      break;
    }
    if (v === count) count++;
    index[k] = v;
  }
  const out = new THREE.BufferGeometry();
  let offset = 0;
  for (const [a, { itemSize }] of from.entries()) {
    const array = new Float32Array(count * itemSize);
    for (let v = 0; v < count; v++) for (let i = 0; i < itemSize; i++) array[v * itemSize + i] = into[v * stride + offset + i];
    out.setAttribute(names[a], new THREE.BufferAttribute(array, itemSize));
    offset += itemSize;
  }
  out.setIndex(index);
  g.dispose();
  return out;
}
