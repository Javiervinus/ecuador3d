import * as THREE from 'three/webgpu';
import avenue from '../../config/avenues/samborondon.json';
import poles from '../../config/avenues/samborondon-poles.json';
import type { Steps, Task } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import { InstancedMesh } from '../render/three/instancing';
import { markStill } from '../render/three/observer';
import type { Solids } from '../vehicles/solids';
import { Batch, type Surface, colorsOf, glowOf, patternOf } from './monumentParts';
import { CellBuilder, wireMaterial } from './overheadWires';
import { palette } from './rings';
import type { LanternLights } from './streetLamps';

type Look = GameConfig['avenuePoles'];
type Ground = (x: number, z: number) => number;

/** Un poste de luz del parterre: pie y hacia dónde salen sus brazos (atan2(z, x)). */
interface Lamp {
  x: number;
  z: number;
  across: number;
}

/** Un poste de la línea: pie, hacia dónde queda la avenida y si lleva una luminaria. */
interface Post {
  x: number;
  z: number;
  across: number;
  lit: boolean;
  /** El vano que sale de aquí hacia el siguiente pasa sobre una pasarela: sin los cables bajos, que la cruzarían. */
  over: boolean;
}

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const ONE = V(1, 1, 1);

/** El medio de la avenida (x, z), de sur a norte. */
const AXIS: readonly number[][] = avenue.axis;

/** Metros de (x, z) al medio de la avenida (+ al este); null más allá de sus puntas. */
function offset(x: number, z: number): number | null {
  if (z > AXIS[0][1] || z < AXIS[AXIS.length - 1][1]) return null;
  const k = Math.max(1, AXIS.findIndex((p) => p[1] <= z));
  const [[x0, z0], [x1, z1]] = [AXIS[k - 1], AXIS[k]];
  return x - x0 - ((x1 - x0) * (z - z0)) / (z1 - z0 || 1);
}

const LAMPS: readonly Lamp[] = (poles.lamps as number[][]).map(([x, z, across]) => ({ x, z, across }));

const POSTS: readonly Post[] = (poles.line as [number, number, string, number, number, number?][]).map(([x, z, , lit, , over], k, all) => {
  const [a, b] = [all[Math.max(0, k - 1)], all[Math.min(all.length - 1, k + 1)]];
  let across = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
  // Hacia la avenida: al oeste.
  if (Math.cos(across) > 0) across += Math.PI;
  return { x, z, across, lit: lit === 1, over: over === 1 };
});

/** Una barra de sección w × h entre dos puntos. */
function beam(b: Batch, p: THREE.Vector3, q: THREE.Vector3, w: number, h: number, color: THREE.Color, surface: Surface = {}): void {
  const along = q.clone().sub(p);
  const length = along.length();
  along.divideScalar(length);
  const side = along.clone().cross(UP);
  if (side.lengthSq() < 1e-6) side.set(0, 0, 1);
  side.normalize();
  b.box(new THREE.Matrix4().makeBasis(along, side.clone().cross(along), side).setPosition(p.clone().add(q).multiplyScalar(0.5)), length, h, w, color, surface);
}

function tube(b: Batch, p: THREE.Vector3, q: THREE.Vector3, r0: number, r1: number, sides: number, color: THREE.Color, surface: Surface = {}, open = true): void {
  const along = q.clone().sub(p);
  const length = along.length();
  const g = new THREE.CylinderGeometry(r1, r0, length, sides, 1, open);
  const m = new THREE.Matrix4().compose(p.clone().add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(UP, along.divideScalar(length)), ONE);
  b.geometry(g, m, color, surface);
  g.dispose();
}

/** Una luminaria LED: la caja que sale de `tip` hacia ±x, un poco levantada, y su lente abajo. */
function head(b: Batch, tip: THREE.Vector3, side: number, [long, thick, wide]: readonly number[], tilt: number, color: THREE.Color, lens: THREE.Color, lit: Surface): void {
  const out = V(side * Math.cos(tilt), Math.sin(tilt), 0);
  beam(b, tip, tip.clone().addScaledVector(out, long), wide, thick, color);
  const under = V(0, -thick * 0.6, 0);
  beam(b, tip.clone().addScaledVector(out, long * 0.25).add(under), tip.clone().addScaledVector(out, long * 0.95).add(under), wide * 0.8, thick * 0.3, lens, lit);
}

/** El poste del parterre (pie en el origen, brazos hacia ±x): dado pintado, mástil rojo, dos tubos gemelos y los brazos en V. */
function lampModel(L: Look['lamp'], bury: number): THREE.BufferGeometry {
  const c = colorsOf(L.colors);
  const b = new Batch();
  const [side, high] = L.base;
  b.box(new THREE.Matrix4().makeTranslation(0, (high - bury) / 2, 0), side, high + bury, side, c.base);
  const [mast, top] = L.mast;
  b.box(new THREE.Matrix4().makeTranslation(0, (high + top) / 2, 0), mast, top - high, mast, c.mast);
  const { gap, radius, tip, clamp } = L.tubes;
  for (const s of [-1, 1]) tube(b, V((s * gap) / 2, top - 0.2, 0), V((s * gap) / 2, tip, 0), radius, radius, L.sides, c.tube, {}, false);
  b.box(new THREE.Matrix4().makeTranslation(0, clamp[0] + clamp[1] / 2, 0), mast, clamp[1], mast * 0.6, c.mast);
  const { reach, height, rise, depth, width, parts, gusset } = L.arm;
  const curve = (s: number, t: number): THREE.Vector3 => V(s * reach * t, height + rise * t * t, 0);
  for (const s of [-1, 1]) {
    for (let k = 0; k < parts; k++) {
      const [t0, t1] = [k / parts, (k + 1) / parts];
      beam(b, curve(s, t0), curve(s, t1), width, depth * (1 - 0.5 * t0), c.arm);
    }
    // La cartela clara, de los tubos al brazo.
    const [a, d, e] = [V(0, height + gusset[1], 0), V(0, height, 0), curve(s, gusset[0])];
    for (const face of [1, -1]) {
      const at = [a, d, e].map((p) => p.clone().setZ((face * width) / 3));
      if (face * s > 0) b.tri(at[0], at[1], at[2], c.gusset);
      else b.tri(at[0], at[2], at[1], c.gusset);
    }
    head(b, curve(s, 1), s, L.head, THREE.MathUtils.degToRad(L.tilt), c.head, c.lens, { glow: glowOf(L.glow) });
  }
  return b.build();
}

/** El poste de la línea (pie en el origen, la avenida hacia +x): hormigón con el pie blanco, los aisladores, uno por fase, y la cruceta de abajo. */
function postModel(P: Look['line'], bury: number): THREE.BufferGeometry {
  const c = colorsOf(P.colors);
  const b = new Batch();
  const concrete: Surface = { pattern: patternOf(P.pattern) };
  const [r0, r1] = P.radius;
  const at = (y: number): number => r0 + ((r1 - r0) * y) / P.height;
  const [foot, high] = P.foot;
  b.box(new THREE.Matrix4().makeTranslation(0, (high - bury) / 2, 0), foot, high + bury, foot, c.foot, concrete);
  tube(b, V(0, high, 0), V(0, P.white, 0), at(high), at(P.white), P.sides, c.foot, concrete);
  tube(b, V(0, P.white, 0), V(0, P.height, 0), at(P.white), r1, P.sides, c.pole, concrete);
  b.geometry(new THREE.CircleGeometry(r1, P.sides).rotateX(-Math.PI / 2), new THREE.Matrix4().makeTranslation(0, P.height, 0), c.pole);
  const I = P.insulator;
  for (const [y, side] of P.phases) {
    const [p, q] = [V(side * at(y) * 0.8, y, 0), V(side * (at(y) + I.length), y + I.rise, 0)];
    tube(b, p, q, I.radius, I.radius, P.sides, c.insulator, {}, false);
    for (let k = 1; k <= I.sheds; k++) {
      const m = p.clone().lerp(q, 0.2 + (0.75 * k) / (I.sheds + 1));
      const n = q.clone().sub(p).normalize().multiplyScalar(I.thick / 2);
      tube(b, m.clone().sub(n), m.clone().add(n), I.shed, I.shed, P.sides, c.insulator, {}, false);
    }
  }
  const X = P.crossarm;
  beam(b, V(-X.back, X.height, 0), V(X.length, X.height, 0), X.size, X.size, c.arm);
  beam(b, V(at(X.height), X.height - X.brace, 0), V(X.length * 0.6, X.height, 0), X.size / 2, X.size / 2, c.arm);
  for (const x of X.pins) tube(b, V(x, X.height, 0), V(x, X.height + X.pin, 0), I.radius, I.radius / 2, P.sides, c.insulator, {}, false);
  return b.build();
}

/** El brazo con luminaria que llevan algunos postes de la línea. */
function luminaireModel(P: Look['line']): THREE.BufferGeometry {
  const c = colorsOf(P.colors);
  const U = P.luminaire;
  const b = new Batch();
  const tip = V(U.reach, U.height + U.rise, 0);
  beam(b, V(0, U.height, 0), tip, U.size, U.size, c.arm);
  head(b, tip, 1, U.head, 0, c.arm, c.lens, { glow: glowOf(U.glow) });
  return b.build();
}

/** Lo que los postes le dan al alumbrado de la ciudad, sin armarlos. */
export const avenueLights = {
  /** Sus luces, detrás de las de los demás. */
  lanterns(cfg: Look, ground: Ground, others: LanternLights): LanternLights {
    if (!cfg.enabled) return others;
    const { lamp: L, line: P, kerb } = cfg;
    const reach = L.arm.reach + L.head[0] / 2;
    const lights = LAMPS.flatMap(({ x, z, across }) =>
      [0, Math.PI].map((turn) => ({ x: x + Math.cos(across + turn) * reach, z: z + Math.sin(across + turn) * reach, y: ground(x, z) + kerb, h: L.arm.height + L.arm.rise, arm: across + turn, power: L.power })),
    );
    const out = P.luminaire.reach + P.luminaire.head[0] / 2;
    for (const { x, z, across, lit } of POSTS) {
      if (lit) lights.push({ x: x + Math.cos(across) * out, z: z + Math.sin(across) * out, y: ground(x, z), h: P.luminaire.height + P.luminaire.rise, arm: across, power: P.luminaire.power });
    }
    const join = <T extends Float32Array | Uint8Array>(list: T, value: (l: (typeof lights)[number]) => number): T => {
      const all = new (list.constructor as new (n: number) => T)(others.count + lights.length);
      all.set(list);
      lights.forEach((l, k) => (all[others.count + k] = value(l)));
      return all;
    };
    // Lo que los demás traigan y estos postes no usen va en 0.
    const rest = Object.fromEntries(Object.entries(others).flatMap(([name, list]) => (typeof list === 'number' ? [] : [[name, join(list, () => 0)]])));
    return {
      ...rest,
      count: others.count + lights.length,
      x: join(others.x, (l) => l.x),
      z: join(others.z, (l) => l.z),
      y: join(others.y, (l) => l.y),
      h: join(others.h, (l) => l.h),
      arm: join(others.arm, (l) => l.arm),
      power: join(others.power, (l) => l.power),
      led: join(others.led, () => 1),
    };
  },
  /** ¿Es de la avenida un poste de los datos en (x, z)? Los suyos van en el parterre. */
  cleared(cfg: Look, x: number, z: number): boolean {
    const away = cfg.enabled ? offset(x, z) : null;
    return away !== null && Math.abs(away) < cfg.clear;
  },
};

/**
 * Los postes de la avenida Samborondón (config/avenues/samborondon-poles.json, de
 * pipeline/plans/build_avenue_poles.py): los de luz de dos brazos, por el medio del parterre, y los de la línea de 69 kV,
 * al borde este, con sus cables. Se arman por tramos al acercarse.
 */
export class AvenuePoles {
  readonly group = new THREE.Group();
  readonly unseen: Task[];
  private models: { lamp: THREE.BufferGeometry; post: THREE.BufferGeometry; luminaire: THREE.BufferGeometry } | null = null;

  constructor(
    private readonly cfg: Look,
    private readonly wires: GameConfig['overheadWires'],
    private readonly material: THREE.Material,
    private readonly ground: Ground,
  ) {
    this.group.name = 'avenue-poles';
    const cells = new Map<number, { lamps: Lamp[]; posts: number[] }>();
    const cell = (z: number): { lamps: Lamp[]; posts: number[] } => {
      const key = Math.floor(z / cfg.cell);
      let list = cells.get(key);
      if (!list) cells.set(key, (list = { lamps: [], posts: [] }));
      return list;
    };
    if (cfg.enabled) {
      for (const l of LAMPS) cell(l.z).lamps.push(l);
      POSTS.forEach((p, k) => cell(p.z).posts.push(k));
    }
    this.unseen = [...cells.values()].map((c) => this.task(c));
  }

  /** Los postes cercanos, para chocar con ellos (ver vehicles/solids.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    if (!this.cfg.enabled) return;
    const near = (p: { x: number; z: number }): boolean => Math.abs(p.x - x) < reach && Math.abs(p.z - z) < reach;
    const { lamp, line, kerb } = this.cfg;
    for (const p of LAMPS) if (near(p)) out.round(p.x, p.z, lamp.base[0] / 2, this.ground(p.x, p.z), this.ground(p.x, p.z) + kerb + lamp.tubes.tip);
    for (const p of POSTS) if (near(p)) out.round(p.x, p.z, line.foot[0] / 2, this.ground(p.x, p.z), this.ground(p.x, p.z) + line.height);
  }

  private task({ lamps, posts }: { lamps: Lamp[]; posts: number[] }): Task {
    const box = new THREE.Box2();
    for (const { x, z } of [...lamps, ...posts.map((k) => POSTS[k])]) box.expandByPoint(new THREE.Vector2(x, z));
    const centre = box.getCenter(new THREE.Vector2());
    return { x: centre.x, z: centre.y, radius: box.getSize(new THREE.Vector2()).length() / 2, reach: this.cfg.reach, steps: () => this.build(lamps, posts, centre) };
  }

  private *build(lamps: readonly Lamp[], posts: readonly number[], centre: THREE.Vector2): Steps {
    const { cfg, ground } = this;
    this.models ??= { lamp: lampModel(cfg.lamp, cfg.bury), post: postModel(cfg.line, cfg.bury), luminaire: luminaireModel(cfg.line) };
    yield;
    const stand = (name: string, model: THREE.BufferGeometry, list: readonly (Lamp | Post)[], lift: number, shadow: boolean): void => {
      if (!list.length) return;
      const mesh = new InstancedMesh(model, this.material, list.length);
      const m = new THREE.Matrix4();
      const turn = new THREE.Quaternion();
      list.forEach((p, k) => mesh.setMatrixAt(k, m.compose(V(p.x - centre.x, ground(p.x, p.z) + lift, p.z - centre.y), turn.setFromAxisAngle(UP, -p.across), ONE)));
      mesh.computeBoundingSphere();
      mesh.name = `avenue-${name}`;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.position.set(centre.x, 0, centre.y);
      mesh.updateMatrixWorld(true);
      markStill(mesh);
      this.group.add(mesh);
    };
    const mine = posts.map((k) => POSTS[k]);
    stand('lamps', this.models.lamp, lamps, cfg.kerb, true);
    stand('posts', this.models.post, mine, 0, true);
    stand('luminaires', this.models.luminaire, mine.filter((p) => p.lit), 0, true);
    yield;
    if (!posts.length) return;
    const P = cfg.line;
    const cables = new CellBuilder([centre.x, ground(centre.x, centre.y), centre.y], this.wires);
    const [phase, cable] = [palette(P.cable.colors)[0], palette(P.cable.colors)[1]];
    /** El punto de un poste a `out` m hacia la avenida y a `y` m del suelo. */
    const at = (p: Post, out: number, y: number): [number, number, number] => [p.x + Math.cos(p.across) * out, ground(p.x, p.z) + y, p.z + Math.sin(p.across) * out];
    const hung: [out: number, y: number, thick: number, thin: boolean][] = [
      ...P.phases.map(([y, side]): [number, number, number, boolean] => [side * (P.radius[1] + P.insulator.length), y + P.insulator.rise, P.cable.width[0], true]),
      ...P.crossarm.pins.map((x): [number, number, number, boolean] => [x, P.crossarm.height + P.crossarm.pin, P.cable.width[0], true]),
      ...P.low.map((y): [number, number, number, boolean] => [P.radius[0], y, P.cable.width[1], false]),
    ];
    for (const k of posts) {
      const [a, b] = [POSTS[k], POSTS[k + 1]];
      if (!b) continue;
      const sag = Math.hypot(b.x - a.x, b.z - a.z) * P.cable.sag;
      for (const [out, y, thick, thin] of hung) if (thin || !a.over) cables.cable(at(a, out, y), at(b, out, y), sag, thick, thin ? phase : cable);
      yield;
    }
    const meshes = yield* cables.build(wireMaterial(), this.material);
    for (const mesh of meshes) {
      markStill(mesh);
      this.group.add(mesh);
    }
  }
}
