/** Lo que recibe el golpe de algo que se puede empujar (un carro del tráfico). */
export interface Pushable {
  /** Impulso (kg·m/s) en el punto (x, z) y cuánto se le pide correrse para dejar de tocarse (m); falso si no puede. */
  push(ix: number, iz: number, x: number, z: number, moveX: number, moveZ: number): boolean;
}

/** De qué es: los ajustes apagan los choques con `cars` (carros) y `props` (postes, troncos y lo demás de la vereda); `fixed` choca siempre. */
export type SolidKind = 'cars' | 'props' | 'fixed';

/** Un obstáculo de forma exacta: algo redondo (`radius`) o una caja girada. Medidas en metros. */
export interface Solid {
  kind: SolidKind;
  x: number;
  z: number;
  radius: number;
  halfLength: number;
  halfWidth: number;
  /** Hacia dónde mira la caja: dirección de su largo en x y en z. */
  dirX: number;
  dirZ: number;
  low: number;
  high: number;
  vx: number;
  vz: number;
  /** kg; 0 = clavado al suelo. */
  mass: number;
  owner: Pushable | null;
}

export const newSolid = (): Solid => ({ kind: 'fixed', x: 0, z: 0, radius: 0, halfLength: 0, halfWidth: 0, dirX: 1, dirZ: 0, low: 0, high: 0, vx: 0, vz: 0, mass: 0, owner: null });

/** Los obstáculos de alrededor. Se llena de nuevo cada vez: guarda sus objetos para no crear otros. */
export class Solids {
  readonly list: Solid[] = [];
  count = 0;

  clear(): void {
    this.count = 0;
  }

  private next(kind: SolidKind, x: number, z: number, low: number, high: number): Solid {
    const s = (this.list[this.count++] ??= newSolid());
    s.kind = kind;
    s.x = x;
    s.z = z;
    s.low = low;
    s.high = high;
    s.radius = s.halfLength = s.halfWidth = s.vx = s.vz = s.mass = 0;
    s.owner = null;
    return s;
  }

  /** Un poste, un tronco o algo redondo de la vereda. */
  round(x: number, z: number, radius: number, low: number, high: number): void {
    this.next('props', x, z, low, high).radius = radius;
  }

  box(kind: SolidKind, x: number, z: number, dirX: number, dirZ: number, halfLength: number, halfWidth: number, low: number, high: number): Solid {
    const s = this.next(kind, x, z, low, high);
    s.dirX = dirX;
    s.dirZ = dirZ;
    s.halfLength = halfLength;
    s.halfWidth = halfWidth;
    return s;
  }

  copy(from: Solid): void {
    Object.assign(this.next(from.kind, from.x, from.z, from.low, from.high), from);
  }
}

/** Quien tiene obstáculos los agrega a `out`: los que están a menos de `reach` m de (x, z), más o menos. */
export interface SolidSource {
  solidsNear(x: number, z: number, reach: number, out: Solids): void;
}

/** Dónde se tocan dos cosas: el punto, hacia dónde sale la primera (nx, nz) y cuánto se metió (m). */
export interface Touch {
  x: number;
  z: number;
  nx: number;
  nz: number;
  depth: number;
}

/** Medio ancho de una caja (dirección d, medios l y w) visto a lo largo del eje (ax, az). */
const spread = (s: Solid, ax: number, az: number): number => Math.abs(s.dirX * ax + s.dirZ * az) * s.halfLength + Math.abs(s.dirX * az - s.dirZ * ax) * s.halfWidth;

/** ¿Está (x, z) dentro de la caja? */
const holds = (s: Solid, x: number, z: number): boolean => {
  const dx = x - s.x;
  const dz = z - s.z;
  return Math.abs(dx * s.dirX + dz * s.dirZ) <= s.halfLength && Math.abs(dz * s.dirX - dx * s.dirZ) <= s.halfWidth;
};

/**
 * ¿Toca la caja `a` a `b`? Deja en `out` el contacto. Lo que apenas asoma por un costado de `a` (menos de
 * `slip` m) la saca de lado y no de frente: con la esquina se resbala, no se frena en seco.
 */
export function touch(a: Solid, b: Solid, slip: number, out: Touch): boolean {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const reach = a.halfLength + a.halfWidth + b.halfLength + b.halfWidth + b.radius;
  if (Math.abs(dx) > reach || Math.abs(dz) > reach) return false;
  return b.radius > 0 ? touchRound(a, b, dx, dz, slip, out) : touchBox(a, b, dx, dz, slip, out);
}

function touchRound(a: Solid, b: Solid, dx: number, dz: number, slip: number, out: Touch): boolean {
  // b en el marco de a: u adelante, w al costado.
  const u = -(dx * a.dirX + dz * a.dirZ);
  const w = -(dz * a.dirX - dx * a.dirZ);
  const cu = Math.max(-a.halfLength, Math.min(a.halfLength, u));
  const cw = Math.max(-a.halfWidth, Math.min(a.halfWidth, w));
  const far = Math.hypot(u - cu, w - cw);
  if (far >= b.radius) return false;
  const along = a.halfLength + b.radius - Math.abs(u);
  const across = a.halfWidth + b.radius - Math.abs(w);
  let nu = 0;
  let nw = 0;
  if (across < slip || across < along) {
    nw = w > 0 ? -1 : 1;
    out.depth = across;
  } else {
    nu = u > 0 ? -1 : 1;
    out.depth = along;
  }
  out.nx = a.dirX * nu - a.dirZ * nw;
  out.nz = a.dirZ * nu + a.dirX * nw;
  out.x = a.x + a.dirX * cu - a.dirZ * cw;
  out.z = a.z + a.dirZ * cu + a.dirX * cw;
  return true;
}

function touchBox(a: Solid, b: Solid, dx: number, dz: number, slip: number, out: Touch): boolean {
  // Ejes separadores: el largo y el ancho de cada una.
  let least = Infinity;
  for (let k = 0; k < 4; k++) {
    const s = k < 2 ? a : b;
    const ax = k & 1 ? -s.dirZ : s.dirX;
    const az = k & 1 ? s.dirX : s.dirZ;
    const d = dx * ax + dz * az;
    const over = spread(a, ax, az) + spread(b, ax, az) - Math.abs(d);
    if (over <= 0) return false;
    const weight = k === 1 && over < slip ? 0 : over;
    if (weight >= least) continue;
    least = weight;
    out.depth = over;
    out.nx = d < 0 ? -ax : ax;
    out.nz = d < 0 ? -az : az;
  }
  // El punto: el medio de las esquinas de cada una que quedan dentro de la otra.
  let n = 0;
  let sx = 0;
  let sz = 0;
  for (let k = 0; k < 8; k++) {
    const [s, other] = k < 4 ? [a, b] : [b, a];
    const l = k & 1 ? s.halfLength : -s.halfLength;
    const w = k & 2 ? s.halfWidth : -s.halfWidth;
    const x = s.x + s.dirX * l - s.dirZ * w;
    const z = s.z + s.dirZ * l + s.dirX * w;
    if (!holds(other, x, z)) continue;
    sx += x;
    sz += z;
    n++;
  }
  if (n) {
    out.x = sx / n;
    out.z = sz / n;
  } else {
    // Cruzadas como una T: frente al centro de b, en el borde de a.
    const u = Math.max(-a.halfLength, Math.min(a.halfLength, -(dx * a.dirX + dz * a.dirZ)));
    const w = Math.max(-a.halfWidth, Math.min(a.halfWidth, -(dz * a.dirX - dx * a.dirZ)));
    out.x = a.x + a.dirX * u - a.dirZ * w;
    out.z = a.z + a.dirZ * u + a.dirX * w;
  }
  return true;
}

/**
 * Lo sólido alrededor del carro. Lo que no se mueve (troncos, postes, estacionados) se busca cada
 * `refreshSeconds` o al avanzar `refreshMeters`; lo que se mueve, en cada cuadro.
 */
export class Surroundings {
  private readonly still = new Solids();
  private x = Infinity;
  private z = Infinity;
  private age = 0;

  constructor(
    private readonly cfg: { reach: number; refreshSeconds: number; refreshMeters: number },
    /** Se preguntan cada vez: varios llegan ya jugando. */
    private readonly fixed: () => readonly (SolidSource | null)[],
    private readonly moving: () => readonly (SolidSource | null)[],
  ) {}

  /** Todo lo que hay ahora alrededor de (x, z), se mueva o no, y lo que traiga `more` (ver Passage.close). */
  all(x: number, z: number, more: readonly SolidSource[], out: Solids): void {
    out.clear();
    for (const list of [this.fixed(), this.moving(), more]) for (const source of list) source?.solidsNear(x, z, this.cfg.reach, out);
  }

  /** Deja en `out` lo que se puede tocar a menos de `reach` m de (x, z). */
  near(x: number, z: number, reach: number, dt: number, out: Solids): void {
    const { cfg, still } = this;
    this.age += dt;
    if (this.age > cfg.refreshSeconds || Math.hypot(x - this.x, z - this.z) > cfg.refreshMeters) {
      still.clear();
      for (const source of this.fixed()) source?.solidsNear(x, z, cfg.reach, still);
      this.x = x;
      this.z = z;
      this.age = 0;
    }
    out.clear();
    for (let k = 0; k < still.count; k++) {
      const s = still.list[k];
      const r = reach + s.radius + s.halfLength;
      if (Math.abs(s.x - x) < r && Math.abs(s.z - z) < r) out.copy(s);
    }
    for (const source of this.moving()) source?.solidsNear(x, z, reach, out);
  }
}
