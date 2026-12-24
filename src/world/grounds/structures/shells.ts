import type { Point } from '../format';
import type { DomeSite, FanSite, LookName, MatSite, RaftSite, SailSite, ShellSite, TrackSite, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

type Ground = (x: number, z: number) => number;

/** Cuánto va una pista pintada sobre el suelo, para que no se mezcle con él (m). */
const LIFT = 0.04;

const rad = (deg: number): number => (deg * Math.PI) / 180;
const steps = (n: number): number[] => Array.from({ length: n + 1 }, (_, k) => k / n);

/** Caras del arco de una concha, de pie a pie. */
const RIBS = 84;

/**
 * Una concha acústica: un cascarón que nace en la boca y se cierra atrás, sobre su tarima. En su marco, `s` va a lo
 * ancho (hacia la izquierda de quien mira la concha), `t` de la boca hacia atrás e `y` sobre la tarima.
 */
export function buildShell(shapes: Shapes, walk: Walkable, site: ShellSite, ground: Ground): void {
  const turn = rad(site.turn);
  const front: Point = [Math.cos(turn), Math.sin(turn)];
  const { width, length, height, deck, foot, looks } = site;
  const floor = (shapes.floor = ground(site.at[0], site.at[1]));
  const at = (s: number, t: number, y: number): Vec => [site.at[0] - front[1] * s - front[0] * t, floor + deck + y, site.at[1] + front[0] * s - front[1] * t];
  const dir = (s: number, t: number, y = 0): Vec => [-front[1] * s - front[0] * t, y, front[0] * s - front[1] * t];
  /** Medio ancho y alto a esa distancia de la boca. */
  const half = (t: number): number => (width / 2) * Math.sqrt(Math.max(0, 1 - Math.max(0, t / length) ** 2.4));
  const tall = (t: number): number => height * Math.sqrt(Math.max(0, 1 - Math.max(0, t / length) ** 2.2));
  const back = steps(24).map((k) => length * Math.sin(k * Math.PI * 0.5));
  const arch = steps(RIBS).map((k) => k * Math.PI);
  const rib = (t: number, inset: number, lean = 0): Vec[] =>
    arch.map((a) => at(Math.cos(a) * Math.max(0, half(t) - inset), t - lean * Math.sin(a), Math.sin(a) ** 0.92 * Math.max(0, tall(t) - inset)));
  // El verde trepa por los dos pies y se va deshaciendo hacia arriba.
  const leafy = (i: number, j: number): boolean => {
    const y = Math.sin(((j + 0.5) / RIBS) * Math.PI) * tall(back[i]);
    const dice = Math.abs(Math.sin(i * 12.99 + j * 78.23) * 437.58) % 1;
    return y < site.green * (0.45 + 0.55 * dice) || (y < site.green * 1.7 && dice > 0.86);
  };
  // La boca es un labio grueso y redondo, volado hacia adelante arriba.
  const lip = steps(6).map((k) => rib(-Math.sin(k * Math.PI) * 0.55, site.lip * k, 1.4));
  shapes.surface(back.map((t) => rib(t, 0, 1.4 * (1 - t / length))), -1, (i, j) => (leafy(i, j) ? looks.leaf : looks.outer));
  shapes.surface(lip, 1, () => looks.outer);
  shapes.surface(back.map((t) => rib(t, site.lip, 1.4 * (1 - t / length))), 1, () => looks.inner);
  // Pantallas de sonido, una detrás de otra y cada vez más bajas.
  for (let k = 0; k < 4; k++) {
    const t = 2.4 + k * 2.7;
    const w = half(t) * (0.5 + k * 0.045);
    const y = tall(t) * (0.66 - k * 0.115);
    const top = steps(10).map((e): Vec => at(w * (1 - 2 * e), t + 0.9, y + 1.7 * Math.sin(e * Math.PI) ** 0.6));
    const face = [at(w, t, y), ...top.slice(1, -1), at(-w, t, y)];
    shapes.face(face, dir(0, -1, -0.3), looks.outer);
    shapes.face(face, dir(0, 1, 0.3), looks.outer);
  }

  // La tarima, con el muro de adelante y sus puertas.
  const ring = [...back.map((t): Point => [half(t), t]), ...back.slice(0, -1).reverse().map((t): Point => [-half(t), t])];
  shapes.face(ring.map(([s, t]) => at(s, t, 0)), [0, 1, 0], looks.deck);
  const world = ring.map(([s, t]): Point => {
    const p = at(s, t, 0);
    return [p[0], p[2]];
  });
  walk.deck(world, world.map(() => floor + deck), true);
  ring.forEach((p, k) => {
    const q = ring[(k + 1) % ring.length];
    const low = -deck - (k === ring.length - 1 ? foot : 0.5);
    const n: Vec = k === ring.length - 1 ? dir(0, -1) : dir((p[0] + q[0]) / 2, (p[1] + q[1]) / 2 - length * 0.3);
    shapes.face([at(p[0], p[1], low), at(q[0], q[1], low), at(q[0], q[1], 0), at(p[0], p[1], 0)], n, looks.wall);
    if (k < ring.length - 1) walk.wall(world[k], world[(k + 1) % world.length], [floor + deck, floor + deck], 2.5);
  });
  for (const s of site.doors) shapes.box(at(s, -0.02, -deck - foot), [0.1, 2.5, 2.6], turn, looks.door, true);

  // Muros que abren hacia el público y bajan hasta el suelo.
  for (const [k, end] of site.wings.entries()) {
    const start = at(k ? -half(0) : half(0), 0, 0);
    const n = 8;
    const p = (e: number, y: number, o: number): Vec => {
      const [dx, dz] = [end[0] - start[0], end[1] - start[2]];
      const l = Math.hypot(dx, dz);
      return [start[0] + dx * e - (dz / l) * o, y, start[2] + dz * e + (dx / l) * o];
    };
    const top = (e: number): number => floor + deck * (1 - e) ** 1.5 + 0.25;
    for (let i = 0; i < n; i++) {
      const [a, b] = [i / n, (i + 1) / n];
      for (const o of [-0.2, 0.2]) {
        const out = [p(0, 0, o)[0] - start[0], 0, p(0, 0, o)[2] - start[2]] as const;
        shapes.face([p(a, floor - foot - 0.4, o), p(b, floor - foot - 0.4, o), p(b, top(b), o), p(a, top(a), o)], out, looks.wall);
      }
      shapes.face([p(a, top(a), -0.2), p(b, top(b), -0.2), p(b, top(b), 0.2), p(a, top(a), 0.2)], [0, 1, 0], looks.wall);
    }
    walk.wall([start[0], start[2]], end, [floor - foot, floor - foot], deck + foot);
  }
}

/** Un edificio de contorno convexo con techo abovedado: muro, franja del alero y cúpula baja. */
export function buildDome(shapes: Shapes, walk: Walkable, site: DomeSite, ground: Ground): void {
  const { ring, eave, rise, looks } = site;
  const [cx, cz] = [0, 1].map((k) => ring.reduce((sum, p) => sum + p[k] / ring.length, 0));
  const floor = (shapes.floor = ground(cx, cz));
  const closed = [...ring, ring[0]];
  const loop = (scale: number, y: number): Vec[] => closed.map(([x, z]) => [cx + (x - cx) * scale, floor + y, cz + (z - cz) * scale]);
  shapes.surface([loop(1, -0.6), loop(1, eave)], 1, (_, j) => (j % 3 ? looks.wall : looks.band));
  shapes.surface([loop(1.03, eave - 0.9), loop(1.03, eave)], 1, () => looks.roof);
  shapes.surface([loop(1, eave - 0.9), loop(1.03, eave - 0.9)], -1, () => looks.roof);
  shapes.surface(steps(8).map((k) => loop(1.03 * (1 - k * 0.98), eave + rise * (1 - (1 - k) ** 2.2))), 1, () => looks.roof);
  walk.deck(ring, ring.map(() => floor + eave), true);
}

/** Una pista angosta pintada sobre el suelo, que lo sigue. */
export function buildTrack(shapes: Shapes, site: TrackSite, ground: Ground): void {
  const { line, width, look } = site;
  const sides = line.map((p, k): [Vec, Vec] => {
    const [a, b] = [line[Math.max(0, k - 1)], line[Math.min(line.length - 1, k + 1)]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, nz] = [(-(b[1] - a[1]) / l) * (width / 2), ((b[0] - a[0]) / l) * (width / 2)];
    const at = (x: number, z: number): Vec => [x, ground(x, z) + LIFT, z];
    return [at(p[0] + nx, p[1] + nz), at(p[0] - nx, p[1] - nz)];
  });
  for (let k = 1; k < sides.length; k++) {
    shapes.floor = sides[k][0][1];
    shapes.face([sides[k - 1][0], sides[k][0], sides[k][1], sides[k - 1][1]], [0, 1, 0], look);
  }
}

/** Rayas de una fila de puestos de parqueo. */
export function buildBays(shapes: Shapes, row: { line: [Point, Point]; every: number; depth: number; side: 1 | -1 }, ground: (x: number, z: number) => number): void {
  const [a, b] = row.line;
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [ux, uz] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  const n = Math.floor(long / row.every);
  for (let k = 0; k <= n; k++) {
    const [x, z] = [a[0] + ux * k * row.every, a[1] + uz * k * row.every];
    const [ex, ez] = [x - uz * row.depth * row.side, z + ux * row.depth * row.side];
    shapes.bar([x, ground(x, z) + 0.015, z], [ex, ground(ex, ez) + 0.015, ez], 0.1, 0.02, 'bayWhite');
  }
}

/** Un anillo de color sobre el suelo, en gajos; `k` lo separa de los que tapa. */
export function buildMat(shapes: Shapes, site: MatSite, k: number, ground: Ground): void {
  const { at, r, parts, looks } = site;
  const n = Math.max(parts, Math.ceil((r[1] * Math.PI * 2) / 2.2 / parts) * parts);
  const p = (e: number, far: number): Vec => {
    const [x, z] = [at[0] + Math.cos(e) * far, at[1] + Math.sin(e) * far];
    return [x, ground(x, z) + LIFT + k * 0.008, z];
  };
  for (let i = 0; i < n; i++) {
    const [a, b] = [(i / n) * Math.PI * 2, ((i + 1) / n) * Math.PI * 2];
    shapes.floor = ground(at[0], at[1]);
    shapes.face(r[0] ? [p(a, r[0]), p(a, r[1]), p(b, r[1]), p(b, r[0])] : [p(0, 0), p(a, r[1]), p(b, r[1])], [0, 1, 0], looks[Math.floor((i / n) * parts) % looks.length]);
  }
}

/** Plantas flotantes: discos de hojas sobre el agua, cada uno a su alto para que no peleen entre sí. */
export function buildRaft(shapes: Shapes, site: RaftSite): void {
  shapes.floor = site.y;
  site.discs.forEach(([x, z, r], k) => {
    const y = site.y + 0.03 + (k % 9) * 0.006;
    const n = 11;
    shapes.face(steps(n).slice(0, n).map((e): Vec => {
      const a = e * Math.PI * 2 + k;
      const far = r * (0.86 + 0.14 * Math.sin(a * 3 + k * 1.7));
      return [x + Math.cos(a) * far, y, z + Math.sin(a) * far];
    }), [0, 1, 0], site.looks[k % site.looks.length]);
  });
}

/** Bancas largas en abanico, sobre un suelo que ya tiene su pendiente. */
export function buildFan(shapes: Shapes, walk: Walkable, site: FanSite, ground: Ground): void {
  for (const part of site.rows) {
    const cuts = [site.from, ...part.aisles, site.to];
    for (let r = part.from; r <= part.to; r += part.every) {
      for (let k = 1; k < cuts.length; k++) {
        const gap = (site.aisle / 2 / r) * (180 / Math.PI);
        const [a, b] = [cuts[k - 1] + gap, cuts[k] - gap];
        const n = Math.max(1, Math.round((rad(b - a) * r) / 4));
        for (let i = 0; i < n; i++) {
          const m = rad(a + ((b - a) * (i + 0.5)) / n);
          const [x, z] = [site.at[0] + Math.cos(m) * r, site.at[1] + Math.sin(m) * r];
          const y = (shapes.floor = ground(x, z));
          const long = rad((b - a) / n) * r + 0.02;
          shapes.box([x, y - 0.05, z], [0.4, 0.47, long], m, part.look as LookName);
          // Se pasa pisándolas; un poco más bajas que la tabla, para que cuesta arriba también se pueda.
          const [ux, uz, dx, dz] = [Math.cos(m) * 0.2, Math.sin(m) * 0.2, (-Math.sin(m) * long) / 2, (Math.cos(m) * long) / 2];
          walk.deck([[x - ux - dx, z - uz - dz], [x + ux - dx, z + uz - dz], [x + ux + dx, z + uz + dz], [x - ux + dx, z - uz + dz]], [y + 0.34, y + 0.34, y + 0.34], true);
        }
      }
    }
  }
}

/** Una vela tensada entre cuatro puntas a distinto alto: dos altas y dos bajas la dejan en silla de montar. */
export function buildSail(shapes: Shapes, walk: Walkable, site: SailSite, ground: Ground): void {
  const { corners, pull, looks, mast } = site;
  const [cx, cz] = [0, 1].map((k) => corners.reduce((sum, c) => sum + c.at[k] / 4, 0));
  const floor = (shapes.floor = site.floor ?? ground(cx, cz));
  const tips = corners.map(({ at, height }): Vec => [at[0], floor + height, at[1]]);
  // Los bordes se curvan hacia adentro, como toda tela tensada.
  const inner = (s: number, t: number): number => 0.5 + (s - 0.5) * (1 - pull * 4 * t * (1 - t));
  const N = 10;
  const rows = steps(N).map((s) =>
    steps(N).map((t): Vec => {
      const [u, v] = [inner(s, t), inner(t, s)];
      const at = (k: number): number => (tips[0][k] * (1 - u) + tips[1][k] * u) * (1 - v) + (tips[3][k] * (1 - u) + tips[2][k] * u) * v;
      return [at(0), at(1), at(2)];
    }),
  );
  const side = (tips[1][0] - tips[0][0]) * (tips[3][2] - tips[0][2]) - (tips[1][2] - tips[0][2]) * (tips[3][0] - tips[0][0]) > 0 ? -1 : 1;
  shapes.surface(rows, side, () => looks.top);
  shapes.surface(rows.map((row) => row.map(([x, y, z]): Vec => [x, y - 0.03, z])), -side as 1 | -1, () => looks.under);
  tips.forEach(([x, y, z], k) => {
    const l = Math.hypot(x - cx, z - cz);
    const [ux, uz] = [(x - cx) / l, (z - cz) / l];
    const lean = corners[k].lean ?? mast.lean;
    const high = corners[k].mast ?? 0.3;
    // El mástil nace adentro y se echa hacia afuera: pasa por la punta de la vela y sigue.
    const [fx, fz] = [x - ux * lean, z - uz * lean];
    const foot = site.floor ?? ground(fx, fz);
    const over = high / (y - foot);
    shapes.floor = foot;
    const top: Vec = [x + ux * lean * over, y + high, z + uz * lean * over];
    shapes.beam([fx, foot, fz], top, mast.size[0], mast.size[1], mast.look);
    if (mast.core) shapes.beam([fx, foot + 0.6, fz], [top[0], top[1] - 0.1, top[2]], mast.size[0] + 0.05, mast.size[1] * 0.72, mast.core);
    for (const c of site.cables ?? []) if (c.from === k) shapes.tube([top[0], top[1] - 0.25, top[2]], [c.to[0], foot + c.y, c.to[1]], 0.02, 'steel');
    walk.post([fx, fz], mast.size[0], foot, 2.5);
  });
}
