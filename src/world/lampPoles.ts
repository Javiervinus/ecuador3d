import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GameConfig } from '../core/types';

type LightsConfig = GameConfig['render']['lighting']['streetLights'];

/** Qué poste lleva una lámpara: ninguno, el de concreto de la calle, el tubo de acero de los pasos elevados, el cuadrado con el tubo quebrado de algunos puentes, el mástil delgado de los pasos peatonales, el reflector que cuelga bajo un paso a desnivel, o el de dos brazos de un parterre. */
export const POLE = { none: 0, concrete: 1, steel: 2, bent: 3, mast: 4, hung: 5, twin: 6 } as const;

/** Una pieza de un poste, con su color en los vértices. */
function colored(g: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const geometry = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex);
  const n = geometry.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) colors.set([c.r, c.g, c.b], k * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.deleteAttribute('uv');
  return geometry;
}

/** Un tubo recto entre dos puntos. */
function pipe(from: THREE.Vector3, to: THREE.Vector3, radius: number, segments: number): THREE.BufferGeometry {
  const long = from.distanceTo(to);
  const g = new THREE.CylinderGeometry(radius, radius, long, segments, 1, true).translate(0, long / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()));
  return g.translate(from.x, from.y, from.z);
}

export interface PoleShape {
  body: THREE.BufferGeometry;
  lens: THREE.BufferGeometry;
}

/** Las piezas de un poste en una sola, con una luminaria a cada uno de esos m del pie y su luz a la altura `H`. */
function withHead(parts: THREE.BufferGeometry[], p: LightsConfig['poles'], ...reach: number[]): PoleShape {
  const H = p.referenceHeight;
  const [hl, hh, hw] = p.head.size;
  const heads = reach.map((x) => colored(new THREE.BoxGeometry(hl, hh, hw).translate(x, H + hh / 2, 0), p.head.color));
  const [ll, lh, lw] = p.lens.size;
  const lens = mergeGeometries(reach.map((x) => new THREE.BoxGeometry(ll, lh, lw).translate(x, H - lh / 2, 0)));
  const body = mergeGeometries([...parts, ...heads]);
  if (!body || !lens) throw new Error('No se pudo armar el poste de alumbrado');
  lens.deleteAttribute('uv');
  body.computeBoundingSphere();
  return { body, lens };
}

/** Poste de acero de un paso elevado: un tubo que se afina y termina curvo sobre la calzada (brazo hacia +x). */
export function steelGeometry(cfg: LightsConfig): PoleShape {
  const p = cfg.poles;
  const { steel, referenceHeight: H } = p;
  const [reach, top] = [cfg.armShare * H, steel.top * H];
  const shaft = new THREE.CylinderGeometry(steel.radius[1], steel.radius[0], top, p.shaft.segments, 1, true).translate(0, top / 2, 0);
  // La curva: un cuarto de elipse, del tope del fuste a la luminaria.
  const line = Array.from({ length: steel.bends + 1 }, (_, k) => {
    const a = ((k / steel.bends) * Math.PI) / 2;
    return new THREE.Vector3((1 - Math.cos(a)) * reach, top + Math.sin(a) * (H + p.head.size[1] / 2 - top), 0);
  });
  const arm = line.slice(1).map((to, k) => colored(pipe(line[k], to, steel.radius[1], p.arm.segments), steel.color));
  return withHead([colored(shaft, steel.color), ...arm], p, reach);
}

/** Mástil delgado y recto, con su luminaria en la punta. */
export function mastGeometry(cfg: LightsConfig): PoleShape {
  const p = cfg.poles;
  const H = p.referenceHeight + p.head.size[1];
  const shaft = new THREE.CylinderGeometry(p.mast.radius, p.mast.radius, H, p.shaft.segments, 1, true).translate(0, H / 2, 0);
  return withHead([colored(shaft, p.mast.color)], p, p.mast.reach * p.referenceHeight);
}

/** Poste de acero cuadrado con un tubo quebrado: sale del fuste hacia atrás, dobla, pasa por su tope y sube hasta la luminaria. */
export function bentGeometry(cfg: LightsConfig): PoleShape {
  const p = cfg.poles;
  const { bent, referenceHeight: H } = p;
  const at = ([x, y]: readonly number[]): THREE.Vector3 => new THREE.Vector3(x * H, y * H, 0);
  const post = new THREE.BoxGeometry(bent.side, bent.top * H, bent.side).translate(0, (bent.top * H) / 2, 0);
  const line = [bent.foot, bent.back, bent.elbow, bent.tip].map(at);
  const pipes = line.slice(1).map((to, i) => colored(pipe(line[i], to, bent.pipe, p.arm.segments), bent.color));
  return withHead([colored(post, bent.color), ...pipes], p, bent.tip[0] * H);
}

/** Reflector colgado del tablero por un soporte, inclinado hacia el eje del puente. A su tamaño, con el tope en el cero. */
export function hungGeometry(cfg: LightsConfig): PoleShape {
  const { size, bracket, lens: share, tilt, color } = cfg.poles.hung;
  const [long, high, wide] = size;
  const place = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.rotateZ(THREE.MathUtils.degToRad(tilt)).translate(0, -bracket - high / 2, 0);
  const lens = place(new THREE.BoxGeometry(long * share, high * 0.15, wide * share).translate(0, -high / 2, 0));
  lens.deleteAttribute('uv');
  const body = mergeGeometries([
    colored(place(new THREE.BoxGeometry(long, high, wide)), color),
    colored(new THREE.BoxGeometry(0.05, bracket, wide * 0.5).translate(0, -bracket / 2, 0), color),
  ]);
  if (!body) throw new Error('No se pudo armar el reflector');
  body.computeBoundingSphere();
  return { body, lens };
}

/** Poste de alumbrado de concreto, a la altura de referencia, con un brazo y su luminaria hacia +x (`sides`: o uno hacia cada lado). */
function concreteGeometry(cfg: LightsConfig, ...sides: number[]): PoleShape {
  const p = cfg.poles;
  const H = p.referenceHeight;
  const reach = cfg.armShare * H;
  const shaftTop = H - p.arm.rise;
  const shaft = new THREE.CylinderGeometry(p.shaft.topRadius, p.shaft.baseRadius, shaftTop, p.shaft.segments, 1, false);
  shaft.translate(0, shaftTop / 2, 0);
  // Brazo: del tope del poste a la luminaria, subiendo un poco.
  const arms = sides.map((side) => colored(pipe(new THREE.Vector3(0, shaftTop, 0), new THREE.Vector3(side * reach, H + p.head.size[1] / 2, 0), p.arm.radius, p.arm.segments), p.arm.color));
  return withHead([colored(shaft, p.shaft.color), ...arms], p, ...sides.map((side) => side * reach));
}

export const poleGeometry = (cfg: LightsConfig): PoleShape => concreteGeometry(cfg, 1);
/** El del parterre de una avenida: un brazo para cada calzada. */
export const twinGeometry = (cfg: LightsConfig): PoleShape => concreteGeometry(cfg, 1, -1);
