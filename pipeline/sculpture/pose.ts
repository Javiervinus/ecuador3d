/**
 * Un cuerpo de Microsoft Rocketbox (MIT, los mismos de build_people.ts) puesto en una pose: se le dice dónde van
 * manos, pies y cabeza, y los huesos se acomodan solos (lo usa build_statues.ts). Marco: x al frente, y arriba, z a su derecha.
 */
import type { Document, Node } from '@gltf-transform/core';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { type Mesh, type Vec, add, cross, dot, unit } from './sculpt.ts';

export interface Limb {
  /** Dónde queda la muñeca o el tobillo, y hacia dónde apunta el codo o la rodilla. */
  to: Vec;
  bend: Vec;
  /** Hacia dónde van los dedos (o la punta del pie) y la palma (o la planta). */
  point: Vec;
  palm?: Vec;
  /** Cuánto se cierra cada dedo (grados): pulgar, índice, medio, anular, meñique. */
  curl?: number[];
}
export interface Pose {
  /** Corrimiento de la cadera (m) y giro (grados) de cadera, pecho y cabeza: sobre el eje vertical, hacia adelante y de costado. */
  hip: Vec;
  turn: { hips: Vec; chest: Vec; head: Vec };
  arms: { R: Limb; L: Limb };
  legs: { R: Limb; L: Limb };
}
export interface Body { skin: Mesh; head: Mesh; at(bone: string): Vec; frame(bone: string): Matrix4 }

const RAD = Math.PI / 180;
/** Del modelo (z al frente, x a su izquierda) al marco de la estatua. */
const TURN = new Matrix4().makeBasis(new Vector3(0, 0, -1), new Vector3(0, 1, 0), new Vector3(1, 0, 0));
const v3 = (v: Vec): Vector3 => new Vector3(...v);
const turned = ([yaw, pitch, roll]: Vec): Quaternion =>
  new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -yaw * RAD)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -pitch * RAD))
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), roll * RAD));
/** Giro que lleva la dirección a y su costado s a la dirección b y el costado t. */
const aim = (a: Vec, s: Vec, b: Vec, t: Vec): Quaternion => {
  const basis = (d: Vec, e: Vec): Matrix4 => {
    const x = unit(d);
    const y = unit(add(e, x, -dot(e, x)));
    return new Matrix4().makeBasis(v3(x), v3(y), v3(cross(x, y)));
  };
  return new Quaternion().setFromRotationMatrix(basis(b, t).multiply(basis(a, s).transpose()));
};

export function posed(doc: Document, pose: Pose): Body {
  const scene = doc.getRoot().getDefaultScene()!;
  const rest = new Map<string, Matrix4>();
  const parent = new Map<string, string>();
  const order: string[] = [];
  const walk = (node: Node, up: Matrix4, from: string): void => {
    const m = up.clone().multiply(new Matrix4().compose(new Vector3(...node.getTranslation()), new Quaternion(...node.getRotation()), new Vector3(...node.getScale())));
    rest.set(node.getName(), m);
    parent.set(node.getName(), from);
    order.push(node.getName());
    for (const child of node.listChildren()) walk(child, m, node.getName());
  };
  for (const root of scene.listChildren()) walk(root, TURN.clone(), '');

  const now = new Map<string, Matrix4>();
  const pos = (map: Map<string, Matrix4>, bone: string): Vec => new Vector3().setFromMatrixPosition(map.get(bone)!).toArray();
  /** Ubica un hueso: sigue a su padre, y su orientación se cambia por la del reposo girada `q` (en el espacio del modelo). */
  const set = (bone: string, q?: Quaternion): void => {
    const up = parent.get(bone)!;
    const local = rest.get(up) ? rest.get(up)!.clone().invert().multiply(rest.get(bone)!) : rest.get(bone)!.clone();
    const m = now.get(up) ? now.get(up)!.clone().multiply(local) : local;
    if (q) {
      const at = new Vector3().setFromMatrixPosition(m);
      const turnedRest = new Matrix4().makeRotationFromQuaternion(q).multiply(new Matrix4().extractRotation(rest.get(bone)!));
      m.copy(turnedRest).setPosition(at);
    }
    now.set(bone, m);
  };
  const B = (name: string): string => `Bip01 ${name}`;
  const { hips, chest, head } = pose.turn;
  const half = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const turns = new Map([[B('Pelvis'), hips], [B('Spine'), half(hips, chest, 0.35)], [B('Spine1'), half(hips, chest, 0.7)], [B('Spine2'), chest], [B('Neck'), half(chest, head, 0.45)], [B('Head'), head]]);
  const limbs = new Set<string>();
  for (const side of ['L', 'R'] as const) {
    for (const name of ['Thigh', 'Calf', 'Foot', 'Toe0', 'UpperArm', 'Forearm', 'Hand']) limbs.add(B(`${side} ${name}`));
    for (let f = 0; f < 5; f++) for (const k of ['', '1', '2']) limbs.add(B(`${side} Finger${f}${k}`));
  }
  for (const bone of order) {
    if (limbs.has(bone)) continue;
    set(bone, turns.has(bone) ? turned(turns.get(bone)!) : undefined);
    if (bone === B('Pelvis')) now.get(bone)!.premultiply(new Matrix4().makeTranslation(...pose.hip));
  }

  /** Dos huesos que llegan a `to`: dónde queda la articulación del medio. */
  const middle = (from: Vec, to: Vec, bend: Vec, a: number, b: number): Vec => {
    const d = add(to, from, -1);
    const l = Math.min(Math.hypot(...d), (a + b) * 0.999);
    const u = unit(d);
    const along = (a * a - b * b + l * l) / (2 * l);
    const off = unit(add(bend, u, -dot(bend, u)));
    return add(add(from, u, along), off, Math.sqrt(Math.max(a * a - along * along, 0)));
  };
  for (const side of ['L', 'R'] as const) {
    for (const [names, limb, leg] of [[['UpperArm', 'Forearm', 'Hand'], pose.arms[side], false], [['Thigh', 'Calf', 'Foot'], pose.legs[side], true]] as const) {
      const [a, b, c] = names.map((n) => B(`${side} ${n}`));
      set(a);
      const [ra, rb, rc] = [a, b, c].map((n) => pos(rest, n));
      const from = pos(now, a);
      const mid = middle(from, limb.to, limb.bend, Math.hypot(...add(rb, ra, -1)), Math.hypot(...add(rc, rb, -1)));
      // El costado de la rodilla (o el codo): el reposo casi no dobla, así que se toma el frente del cuerpo (o la espalda).
      const side0: Vec = leg ? [1, 0, 0] : [-1, 0, 0];
      set(a, aim(add(rb, ra, -1), side0, add(mid, from, -1), limb.bend));
      set(b, aim(add(rc, rb, -1), side0, add(limb.to, mid, -1), limb.bend));
      if (leg) {
        const toe = B(`${side} Toe0`);
        const flat = (v: Vec): Vec => [v[0], 0, v[2]];
        set(c, aim(flat(add(pos(rest, toe), rc, -1)), [0, 1, 0], flat(limb.point), [0, 1, 0]));
        set(toe);
        continue;
      }
      // La mano en reposo: hacia dónde van los dedos y la palma (del meñique al índice, por la dirección de los dedos).
      const knuckle = (f: number): Vec => pos(rest, B(`${side} Finger${f}`));
      const fingers = unit(add(knuckle(2), rc, -1));
      const across = unit(add(knuckle(1), knuckle(4), -1));
      const palm = side === 'R' ? cross(across, fingers) : cross(fingers, across);
      set(c, aim(fingers, palm, limb.point, limb.palm!));
      const q = aim(fingers, palm, limb.point, limb.palm!);
      const axis = v3(unit(cross(unit(limb.point), unit(limb.palm!))));
      const thumb = v3(unit(limb.point));
      for (let f = 0; f < 5; f++) {
        let total = 0;
        ['', '1', '2'].forEach((k) => {
          total += (limb.curl?.[f] ?? 20) * RAD;
          const bone = B(`${side} Finger${f}${k}`);
          const about = f ? axis : thumb.clone().multiplyScalar(side === 'R' ? 1 : -1);
          set(bone, new Quaternion().setFromAxisAngle(about, total).multiply(q));
        });
      }
    }
  }

  const skins = (match: RegExp): Mesh => {
    const position: number[] = [];
    const normal: number[] = [];
    const index: number[] = [];
    for (const node of doc.getRoot().listNodes()) {
      const mesh = node.getMesh();
      const skin = node.getSkin();
      if (!mesh || !skin) continue;
      const inverse = skin.getInverseBindMatrices()!;
      const move = skin.listJoints().map((j, k) => now.get(j.getName())!.clone().multiply(new Matrix4().fromArray(inverse.getElement(k, []))));
      for (const primitive of mesh.listPrimitives()) {
        if (!match.test(primitive.getMaterial()!.getName())) continue;
        const [P, N, J, W] = ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0'].map((s) => primitive.getAttribute(s)!);
        const first = position.length / 3;
        for (let i = 0; i < P.getCount(); i++) {
          const [j, w] = [J.getElement(i, []), W.getElement(i, [])];
          const total = w.reduce((a, b) => a + b, 0);
          const e = new Array<number>(16).fill(0);
          for (let k = 0; k < 4; k++) if (w[k]) move[j[k]].elements.forEach((v, c) => (e[c] += (v * w[k]) / total));
          const m = new Matrix4().fromArray(e);
          position.push(...new Vector3(...P.getElement(i, [])).applyMatrix4(m).toArray());
          normal.push(...new Vector3(...N.getElement(i, [])).transformDirection(m).toArray());
        }
        for (const v of primitive.getIndices()!.getArray()!) index.push(first + v);
      }
    }
    return { position: Float32Array.from(position), normal: Float32Array.from(normal), index: Uint32Array.from(index) };
  };
  return { skin: smooth(skins(/body/)), head: smooth(skins(/head/)), at: (bone) => pos(now, B(bone)), frame: (bone) => now.get(B(bone))!.clone().multiply(new Matrix4().extractRotation(rest.get(B(bone))!).invert()) };
}

/** Une los vértices que comparten lugar (cortes del dibujo) y promedia su normal: la superficie queda sin costuras. */
function smooth({ position, normal, index }: Mesh): Mesh {
  const slot = new Map<string, number>();
  const P: number[] = [];
  const N: number[] = [];
  const to = Uint32Array.from({ length: position.length / 3 }, (_, v) => {
    const key = [0, 1, 2].map((c) => Math.round(position[v * 3 + c] * 1e4)).join();
    let at = slot.get(key);
    if (at === undefined) {
      slot.set(key, (at = P.length / 3));
      P.push(...position.subarray(v * 3, v * 3 + 3));
      N.push(0, 0, 0);
    }
    for (let c = 0; c < 3; c++) N[at * 3 + c] += normal[v * 3 + c];
    return at;
  });
  return { position: Float32Array.from(P), normal: Float32Array.from(N), index: index.map((v) => to[v]) };
}
