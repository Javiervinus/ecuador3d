import { Floor } from './floor';
import { type GroundZoneFile, inRing, type Point } from './format';

/** Lado de los cuadros en que se reparten los niveles (m). */
const CELL = 4;
/** Y los de todo el mundo, para no preguntarle a cada zona por un punto que está lejos de todas (m). */
const TILE = 128;
const NONE: readonly GroundZone[] = [];

/** ¿Toca el anillo el rectángulo? (algún lado lo cruza, o uno contiene al otro). */
function touches(ring: readonly Point[], x0: number, z0: number, x1: number, z1: number): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    if ((a[0] < x0 && b[0] < x0) || (a[0] > x1 && b[0] > x1) || (a[1] < z0 && b[1] < z0) || (a[1] > z1 && b[1] > z1)) continue;
    // Recorte del lado contra el rectángulo (Liang-Barsky); lo que es paralelo a un borde ya está del lado bueno.
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    let t0 = 0;
    let t1 = 1;
    if (dx !== 0) {
      const [p, q] = [(x0 - a[0]) / dx, (x1 - a[0]) / dx];
      t0 = Math.max(t0, Math.min(p, q));
      t1 = Math.min(t1, Math.max(p, q));
    }
    if (dz !== 0) {
      const [p, q] = [(z0 - a[1]) / dz, (z1 - a[1]) / dz];
      t0 = Math.max(t0, Math.min(p, q));
      t1 = Math.min(t1, Math.max(p, q));
    }
    if (t0 <= t1) return true;
  }
  return false;
}

/** El suelo propio de una zona: qué nivel hay en cada punto y a qué altura. */
export class GroundZone {
  readonly floors: readonly Floor[];
  readonly heading: number;
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  private readonly cols: number;
  /** Por cuadro: los niveles que lo tocan. Uno solo que lo llena va directo (−1 − índice). */
  private readonly cells: (readonly number[] | number | undefined)[];

  constructor(
    readonly name: string,
    readonly file: GroundZoneFile,
    /** La dibuja quien la puso, no `GroundScene` (un túnel). */
    readonly drawnApart = false,
  ) {
    this.floors = file.levels.map((level) => new Floor(level));
    this.heading = file.heading;
    if (!this.floors.length) {
      // Solo dice qué se quita o se empareja: no tiene suelo propio.
      [this.x0, this.x1, this.z0, this.z1, this.cols, this.cells] = [0, -1, 0, -1, 0, []];
      return;
    }
    const all = file.levels.flatMap((l) => l.polygon);
    [this.x0, this.x1] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
    [this.z0, this.z1] = [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];
    this.cols = Math.floor((this.x1 - this.x0) / CELL) + 1;
    const rows = Math.floor((this.z1 - this.z0) / CELL) + 1;
    const lists: number[][] = [];
    this.cells = new Array(this.cols * rows);
    this.floors.forEach((floor, k) => {
      const xs = floor.points.map((p) => p[0]);
      const zs = floor.points.map((p) => p[1]);
      const [c0, c1] = [this.col(Math.min(...xs)), this.col(Math.max(...xs))];
      const [r0, r1] = [this.row(Math.min(...zs)), this.row(Math.max(...zs))];
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const [x, z] = [this.x0 + c * CELL, this.z0 + r * CELL];
          const edge = floor.rings.some((ring) => touches(ring, x, z, x + CELL, z + CELL));
          const i = r * this.cols + c;
          if (edge) (lists[i] ??= []).push(k);
          else if (floor.contains(x + CELL / 2, z + CELL / 2)) this.cells[i] = -1 - k;
        }
      }
    });
    lists.forEach((list, i) => (this.cells[i] ??= list));
  }

  private col(x: number): number {
    return Math.floor((x - this.x0) / CELL);
  }

  private row(z: number): number {
    return Math.floor((z - this.z0) / CELL);
  }

  /** El piso de un punto, o nada fuera de la zona. */
  at(x: number, z: number): Floor | null {
    if (x < this.x0 || x > this.x1 || z < this.z0 || z > this.z1) return null;
    const cell = this.cells[this.row(z) * this.cols + this.col(x)];
    if (cell === undefined) return null;
    if (typeof cell === 'number') return this.floors[-1 - cell];
    for (const k of cell) if (this.floors[k].contains(x, z)) return this.floors[k];
    return null;
  }

  /** ¿Algún nivel toca el rectángulo? */
  touches(x0: number, z0: number, x1: number, z1: number): boolean {
    if (x1 < this.x0 || x0 > this.x1 || z1 < this.z0 || z0 > this.z1) return false;
    for (let r = Math.max(0, this.row(z0)); r <= this.row(Math.min(z1, this.z1)); r++) {
      for (let c = Math.max(0, this.col(x0)); c <= this.col(Math.min(x1, this.x1)); c++) if (this.cells[r * this.cols + c] !== undefined) return true;
    }
    return false;
  }
}

/** Todos los suelos propios del mundo. */
export class Grounds {
  private readonly wetAreas: { ring: Point[]; box: [number, number, number, number] }[];
  /** Las zonas que asoman a cada cuadro, en su orden. */
  private tiles: (GroundZone[] | undefined)[] = [];
  private col0 = 0;
  private row0 = 0;
  private cols = 0;
  private rows = 0;

  constructor(private readonly list: GroundZone[]) {
    this.share();
    this.wetAreas = this.river.map((ring) => {
      const [xs, zs] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
      return { ring, box: [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)] };
    });
  }

  get zones(): readonly GroundZone[] {
    return this.list;
  }

  /** Más zonas, antes de que nadie las use. */
  add(zones: readonly GroundZone[]): void {
    this.list.push(...zones);
    this.share();
  }

  private share(): void {
    const floored = this.list.filter((zone) => zone.floors.length);
    const span = (from: number[], to: number[]): [number, number] => {
      const first = Math.floor(Math.min(...from) / TILE);
      return floored.length ? [first, Math.floor(Math.max(...to) / TILE) - first + 1] : [0, 0];
    };
    [this.col0, this.cols] = span(floored.map((zone) => zone.x0), floored.map((zone) => zone.x1));
    [this.row0, this.rows] = span(floored.map((zone) => zone.z0), floored.map((zone) => zone.z1));
    this.tiles = new Array(this.cols * this.rows).fill(undefined);
    for (const zone of floored) {
      for (let r = Math.floor(zone.z0 / TILE); r <= Math.floor(zone.z1 / TILE); r++) {
        for (let c = Math.floor(zone.x0 / TILE); c <= Math.floor(zone.x1 / TILE); c++) (this.tiles[(r - this.row0) * this.cols + c - this.col0] ??= []).push(zone);
      }
    }
  }

  /** Las zonas que pueden tener suelo en un punto. */
  private around(x: number, z: number): readonly GroundZone[] {
    const c = Math.floor(x / TILE) - this.col0;
    const r = Math.floor(z / TILE) - this.row0;
    return (c >= 0 && c < this.cols && r >= 0 && r < this.rows && this.tiles[r * this.cols + c]) || NONE;
  }

  /** Altura del suelo propio en un punto, o NaN donde manda el relieve. */
  heightAt(x: number, z: number): number {
    for (const zone of this.around(x, z)) {
      const floor = zone.at(x, z);
      if (floor) return floor.y(x, z);
    }
    return NaN;
  }

  /** El río que falta en los datos delante de una zona (rellenos y muelles viejos). */
  get river(): Point[][] {
    return this.zones.flatMap((zone) => zone.file.river ?? []);
  }

  /** ¿Es río que falta en los datos? */
  wet(x: number, z: number): boolean {
    return this.wetAreas.some(({ box, ring }) => x > box[0] && x < box[1] && z > box[2] && z < box[3] && inRing(ring, x, z));
  }

  /** ¿Ahí no va nada de los datos? Es suelo propio o su río. */
  taken(x: number, z: number): boolean {
    return this.covers(x, z) || this.wet(x, z);
  }

  /** ¿Ahí no cruza ningún cable de la calle? */
  wireless(x: number, z: number): boolean {
    return this.taken(x, z) || this.zones.some((zone) => zone.file.wireless?.some((ring) => inRing(ring, x, z)));
  }

  /** ¿Ahí la calle no lleva postes con cables? */
  poleless(x: number, z: number): boolean {
    return this.zones.some((zone) => zone.file.poleless?.some((ring) => inRing(ring, x, z)));
  }

  /** ¿Ahí no va ningún poste de luz de los datos? */
  lampless(x: number, z: number): boolean {
    return this.taken(x, z) || this.zones.some((zone) => zone.file.lampless?.some((ring) => inRing(ring, x, z)));
  }

  /** Hasta dónde llega el agua de un estanque o del río de una zona en un punto, o −Infinity. */
  waterAt(x: number, z: number): number {
    for (const zone of this.around(x, z)) {
      const floor = zone.at(x, z);
      if (floor) return floor.level.water ?? -Infinity;
    }
    return this.wet(x, z) ? 0 : -Infinity;
  }

  /** Donde no queda ninguna casa de los datos (salvo las de `seats`). */
  get emptied(): { x: number; z: number }[][] {
    return [...this.areas, ...this.zones.flatMap((zone) => (zone.file.clear ?? []).map((ring) => ring.map(([x, z]) => ({ x, z }))))];
  }

  /** Las casas de los datos que se quedan en una zona, y dónde se apoyan. */
  get seats(): number[][] {
    return this.zones.flatMap((zone) => zone.file.seats ?? []);
  }

  /** Donde las casas de los datos van sin tiendas ni letreros. */
  get quiet(): { ring: Point[]; reach: number }[] {
    return this.zones.flatMap(({ file, floors }) => (file.quiet === undefined ? [] : floors.map((floor) => ({ ring: floor.rings[0], reach: file.quiet! }))));
  }

  /** Los contornos de todos los niveles, y el de su río. */
  get areas(): { x: number; z: number }[][] {
    return [...this.zones.flatMap((zone) => zone.floors.map((floor) => floor.rings[0])), ...this.river].map((ring) => ring.map(([x, z]) => ({ x, z })));
  }

  /** Los mismos contornos, solo los de las zonas a ras de la vereda, o solo los demás. */
  outlines(flush: boolean): { x: number; z: number }[][] {
    const own = this.zones.filter((zone) => !!zone.file.flush === flush).flatMap((zone) => zone.floors.map((floor) => floor.rings[0]));
    return [...own, ...(flush ? [] : this.river)].map((ring) => ring.map(([x, z]) => ({ x, z })));
  }

  /** ¿Hay suelo propio a menos de `margin` m (hacia los cuatro lados)? */
  near(x: number, z: number, margin: number): boolean {
    return this.covers(x, z) || this.covers(x + margin, z) || this.covers(x - margin, z) || this.covers(x, z + margin) || this.covers(x, z - margin);
  }

  /** ¿Hay suelo propio ahí? */
  covers(x: number, z: number): boolean {
    for (const zone of this.around(x, z)) if (zone.at(x, z)) return true;
    return false;
  }

  /** ¿Es suelo de un túnel? Está muy por debajo del terreno de al lado: lo que se apoya en el borde mide el relieve. */
  sunken(x: number, z: number): boolean {
    return this.around(x, z).some((zone) => zone.drawnApart && zone.at(x, z) !== null);
  }

  /** ¿Es suelo a ras de la vereda? Ella sigue por debajo de él un poco más allá del borde. */
  level(x: number, z: number): boolean {
    return this.around(x, z).some((zone) => zone.file.flush && zone.at(x, z) !== null);
  }

  /** ¿Es suelo propio que se lleva lo que los datos ponen alrededor (un paseo o un muelle)? Ni un túnel ni una plaza tierra adentro. */
  fronts(x: number, z: number): boolean {
    return !this.sunken(x, z) && this.around(x, z).some((zone) => !zone.file.inland && zone.at(x, z) !== null);
  }

  touches(x0: number, z0: number, x1: number, z1: number): boolean {
    const c0 = Math.max(0, Math.floor(x0 / TILE) - this.col0);
    const c1 = Math.min(this.cols - 1, Math.floor(x1 / TILE) - this.col0);
    const r1 = Math.min(this.rows - 1, Math.floor(z1 / TILE) - this.row0);
    for (let r = Math.max(0, Math.floor(z0 / TILE) - this.row0); r <= r1; r++) {
      for (let c = c0; c <= c1; c++) for (const zone of this.tiles[r * this.cols + c] ?? NONE) if (zone.touches(x0, z0, x1, z1)) return true;
    }
    return false;
  }
}
