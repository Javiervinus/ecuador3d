/**
 * Convierte a una de las personas de build_people.ts en personaje jugable: el mismo modelo con su piel y su
 * ropa, y un esqueleto que se mueve con el AnimationMixer de three.js.
 *
 * Quieto y caminando usa los clips propios (Rocketbox). Correr, saltar, nadar, planear y manejar no vienen
 * en ese paquete: se pasan desde los del otro personaje (Universal Animation Library, CC0), hueso por hueso.
 */
import type { Animation, Document, Node } from '@gltf-transform/core';
import { prune, resample } from '@gltf-transform/functions';
import * as THREE from 'three';

type Pose = Map<string, { q?: THREE.Quaternion; p?: THREE.Vector3 }>;
export interface OwnClip { name: string; duration: number; pose: (t: number) => Pose }

/** Hueso del otro esqueleto → el de aquí, con el siguiente de cada uno (hacia dónde apunta). */
const SIDES = [['l', 'L'], ['r', 'R']] as const;
const BONES: { from: string; to: string; aim?: [string, string] }[] = [
  { from: 'pelvis', to: 'Pelvis' },
  { from: 'spine_01', to: 'Spine' },
  { from: 'spine_02', to: 'Spine1' },
  { from: 'spine_03', to: 'Spine2' },
  { from: 'neck_01', to: 'Neck' },
  { from: 'Head', to: 'Head' },
  ...SIDES.flatMap(([a, b]) => [
    { from: `clavicle_${a}`, to: `${b} Clavicle` },
    { from: `upperarm_${a}`, to: `${b} UpperArm`, aim: [`lowerarm_${a}`, `${b} Forearm`] as [string, string] },
    { from: `lowerarm_${a}`, to: `${b} Forearm`, aim: [`hand_${a}`, `${b} Hand`] as [string, string] },
    { from: `hand_${a}`, to: `${b} Hand`, aim: [`middle_01_${a}`, `${b} Finger2`] as [string, string] },
    ...['thumb', 'index', 'middle', 'ring', 'pinky'].flatMap((finger, f) => [1, 2, 3].map((k) => ({
      from: `${finger}_0${k}_${a}`,
      to: `${b} Finger${f}${k > 1 ? k - 1 : ''}`,
      aim: k < 3 ? [`${finger}_0${k + 1}_${a}`, `${b} Finger${f}${k}`] as [string, string] : undefined,
    }))),
    { from: `thigh_${a}`, to: `${b} Thigh`, aim: [`calf_${a}`, `${b} Calf`] as [string, string] },
    { from: `calf_${a}`, to: `${b} Calf`, aim: [`foot_${a}`, `${b} Foot`] as [string, string] },
    { from: `foot_${a}`, to: `${b} Foot` },
    { from: `ball_${a}`, to: `${b} Toe0` },
  ]),
];

const local = (node: Node): THREE.Matrix4 => new THREE.Matrix4().compose(
  new THREE.Vector3(...node.getTranslation()), new THREE.Quaternion(...node.getRotation()), new THREE.Vector3(...node.getScale()),
);

/** Matriz de cada nodo en el espacio del modelo; con `pose`, moviendo esos huesos. */
function place(doc: Document, pose?: Pose): Map<string, THREE.Matrix4> {
  const out = new Map<string, THREE.Matrix4>();
  const walk = (node: Node, parent: THREE.Matrix4): void => {
    const at = pose?.get(node.getName());
    const m = local(node);
    if (at) m.compose(at.p ?? new THREE.Vector3(...node.getTranslation()), at.q ?? new THREE.Quaternion(...node.getRotation()), new THREE.Vector3(...node.getScale()));
    m.premultiply(parent);
    out.set(node.getName(), m);
    for (const child of node.listChildren()) walk(child, m);
  };
  for (const root of doc.getRoot().getDefaultScene()!.listChildren()) walk(root, new THREE.Matrix4());
  return out;
}

const turnOf = (m: THREE.Matrix4): THREE.Quaternion => {
  const q = new THREE.Quaternion();
  m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return q;
};
const at = (m: THREE.Matrix4): THREE.Vector3 => new THREE.Vector3().setFromMatrixPosition(m);

/** Los clips de `other` sobre el esqueleto de `doc`: cada hueso gira en el mundo lo mismo que el suyo, desde la misma postura. */
export function borrow(doc: Document, other: Document, names: string[]): OwnClip[] {
  const [restA, restB] = [place(other), place(doc)];
  const bone = (name: string): string => `Bip01 ${name}`;
  const links = BONES.filter((b) => restA.has(b.from) && restB.has(bone(b.to))).map(({ from, to, aim }) => {
    const fix = new THREE.Quaternion();
    if (aim && restA.has(aim[0]) && restB.has(bone(aim[1]))) {
      const a = at(restA.get(aim[0])!).sub(at(restA.get(from)!)).normalize();
      const b = at(restB.get(bone(aim[1]))!).sub(at(restB.get(bone(to))!)).normalize();
      fix.setFromUnitVectors(b, a);
    }
    // Giro que lleva del hueso de allá (en el mundo) al de aquí.
    return { from, to: bone(to), turn: turnOf(restA.get(from)!).invert().multiply(fix).multiply(turnOf(restB.get(bone(to))!)) };
  });
  const parents = new Map<string, Node>();
  for (const node of doc.getRoot().listNodes()) for (const child of node.listChildren()) parents.set(child.getName(), node);
  const order: Node[] = [];
  const walk = (node: Node): void => {
    order.push(node);
    node.listChildren().forEach(walk);
  };
  doc.getRoot().getDefaultScene()!.listChildren().forEach(walk);
  const byName = new Map(links.map((l) => [l.to, l]));
  // Las caderas suben y bajan en proporción al largo de las piernas.
  const legs = (rest: Map<string, THREE.Matrix4>, hip: string, foot: string): number => at(rest.get(hip)!).y - at(rest.get(foot)!).y;
  const ratio = legs(restB, 'Bip01 L Thigh', 'Bip01 L Foot') / legs(restA, 'thigh_l', 'foot_l');

  return names.map((name) => {
    const animation = other.getRoot().listAnimations().find((a) => a.getName() === name);
    if (!animation) throw new Error(`El otro personaje no tiene el clip ${name}`);
    const read = reader(animation);
    return {
      name,
      duration: read.duration,
      pose: (t) => {
        const world = place(other, read.pose(t));
        const pose: Pose = new Map();
        const turns = new Map<string, THREE.Quaternion>();
        for (const node of order) {
          const id = node.getName();
          const parent = parents.get(id);
          const above = parent ? turns.get(parent.getName())! : new THREE.Quaternion();
          const link = byName.get(id);
          if (!link) {
            turns.set(id, above.clone().multiply(new THREE.Quaternion(...node.getRotation())));
            continue;
          }
          const turn = turnOf(world.get(link.from)!).multiply(link.turn);
          turns.set(id, turn);
          const own: { q: THREE.Quaternion; p?: THREE.Vector3 } = { q: above.clone().invert().multiply(turn) };
          if (id === 'Bip01 Pelvis') {
            const moved = at(world.get('pelvis')!).sub(at(restA.get('pelvis')!)).multiplyScalar(ratio).add(at(restB.get(id)!));
            own.p = moved.applyMatrix4((parent ? restB.get(parent.getName())! : new THREE.Matrix4()).clone().invert());
          }
          pose.set(id, own);
        }
        return pose;
      },
    };
  });
}

/** Lee un clip de glTF en cualquier instante. */
function reader(animation: Animation): { duration: number; pose: (t: number) => Pose } {
  const tracks: { name: string; path: 'q' | 'p'; track: THREE.Interpolant }[] = [];
  let duration = 0;
  for (const channel of animation.listChannels()) {
    const path = channel.getTargetPath();
    if (path !== 'rotation' && path !== 'translation') continue;
    const sampler = channel.getSampler()!;
    const [input, output] = [sampler.getInput()!, sampler.getOutput()!];
    const size = output.getElementSize();
    const times = Float32Array.from({ length: input.getCount() }, (_, k) => input.getScalar(k));
    const values = new Float32Array(output.getCount() * size);
    for (let k = 0; k < output.getCount(); k++) values.set(output.getElement(k, []), k * size);
    duration = Math.max(duration, times[times.length - 1]);
    const Kind = path === 'rotation' ? THREE.QuaternionLinearInterpolant : THREE.LinearInterpolant;
    tracks.push({ name: channel.getTargetNode()!.getName(), path: path === 'rotation' ? 'q' : 'p', track: new Kind(times, values, size) });
  }
  return {
    duration,
    pose: (t) => {
      const pose: Pose = new Map();
      for (const { name, path, track } of tracks) {
        const v = track.evaluate(t) as ArrayLike<number>;
        const to = pose.get(name) ?? {};
        if (path === 'q') to.q = new THREE.Quaternion(v[0], v[1], v[2], v[3]);
        else to.p = new THREE.Vector3(v[0], v[1], v[2]);
        pose.set(name, to);
      }
      return pose;
    },
  };
}

/** Escribe los clips en el documento (a `fps` cuadros por segundo) y quita lo que sobra. */
export async function animate(doc: Document, clips: OwnClip[], fps: number): Promise<void> {
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0];
  const nodes = new Map(root.listNodes().map((n) => [n.getName(), n]));
  for (const { name, duration, pose } of clips) {
    const frames = Math.max(2, Math.round(duration * fps) + 1);
    const times = Float32Array.from({ length: frames }, (_, k) => (k / (frames - 1)) * duration);
    const poses = Array.from(times, (t) => pose(t));
    const input = doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
    const animation = doc.createAnimation(name);
    const add = (bone: string, path: 'rotation' | 'translation', values: Float32Array<ArrayBuffer>): void => {
      const output = doc.createAccessor().setType(path === 'rotation' ? 'VEC4' : 'VEC3').setArray(values).setBuffer(buffer);
      const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
      animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(nodes.get(bone)!).setTargetPath(path).setSampler(sampler));
    };
    for (const [bone, first] of poses[0]) {
      if (!nodes.has(bone)) continue;
      if (first.q) {
        const values = new Float32Array(frames * 4);
        let last: THREE.Quaternion | null = null;
        poses.forEach((p, k) => {
          const q = p.get(bone)!.q!;
          if (last && last.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
          q.normalize().toArray(values, k * 4);
          last = q;
        });
        add(bone, 'rotation', values);
      }
      if (first.p) {
        const values = new Float32Array(frames * 3);
        poses.forEach((p, k) => p.get(bone)!.p!.toArray(values, k * 3));
        add(bone, 'translation', values);
      }
    }
  }
  await doc.transform(resample(), prune());
}
