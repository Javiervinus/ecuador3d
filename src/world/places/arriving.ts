import { reportMissing } from '../../core/failures';
import type { Line } from '../../core/frameBudget';
import type { Heightmap } from '../heightmap';
import type { Place } from '../placeKit';
import { typeOf } from './list';
import type { Frame } from './physics';
import { solidPass } from './solidPass';
import type { PlaceSolids } from './solids';
import type { PlaceSummary } from './summary';

/** Quién trae el archivo de un lugar. */
export type FileOf = (place: Place) => Promise<unknown>;

/** Lo que cada lugar usa para llegar. */
export interface ArrivalNeeds {
  fileOf: FileOf;
  terrain: Pick<Heightmap, 'sample'>;
  /** Por dónde pasa lo que toma tiempo del cuadro. */
  work(): Pick<Line, 'steps'>;
  /** Ya está de pie. */
  stood(solids: PlaceSolids): void;
}

/** Cuánto sigue armando antes de dejar pasar a los demás (ms): sus pasos pueden ser de microsegundos, y cada turno cuesta. */
const SPELL = 2;

/** Lo que se reparte en un sitio mira un poco más allá: una copa sale de su tramo (m). */
const AROUND = 10;

function* bySpells<T>(steps: Generator<void, T>): Generator<void, T> {
  let until = performance.now() + SPELL;
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    yield;
    until = performance.now() + SPELL;
  }
}

/**
 * Un lugar que no está desde el inicio. Su archivo se pide cuando hace falta y se suelta al terminar de armar; su física se
 * arma una sola vez, entera, y se queda; lo que se ve, cada vez que uno se acerca (`Monuments`).
 */
export class ArrivingPlace {
  /** Ya se puede pisar y chocar con él. */
  standing = false;
  private asked: Promise<unknown> | null = null;
  private pass: Promise<void> | null = null;
  /** Va a dibujarse: su archivo se queda hasta entonces. */
  private kept = false;

  constructor(
    readonly summary: PlaceSummary,
    readonly frame: Frame,
    private readonly needs: ArrivalNeeds,
  ) {}

  /** ¿Llega a un cuadrado de medio lado `half` con centro (x, z), o casi? */
  touches(x: number, z: number, half: number): boolean {
    const { frame, summary } = this;
    return Math.hypot(Math.max(0, Math.abs(frame.x - x) - half), Math.max(0, Math.abs(frame.z - z) - half)) <= summary.extent + AROUND;
  }

  /** Su archivo, para dibujarlo. Se queda hasta `release`. */
  keep(): Promise<unknown> {
    this.kept = true;
    return this.file();
  }

  /** Ya se dibujó. */
  release(): void {
    this.kept = false;
    this.asked = null;
  }

  /** Lo pone de pie, si todavía no está. Si su archivo no llega, falla y se puede volver a pedir. */
  stand(): Promise<void> {
    return (this.pass ??= this.raise().catch((reason: unknown) => {
      this.pass = null;
      throw reason;
    }));
  }

  private file(): Promise<unknown> {
    return (this.asked ??= this.bring());
  }

  private async bring(): Promise<unknown> {
    const { place } = this.summary;
    try {
      return await this.needs.fileOf(place);
    } catch (reason) {
      this.asked = null;
      reportMissing(new Error(`Lugar ${place.id}: ${reason}`));
      throw reason;
    }
  }

  private async raise(): Promise<void> {
    const { needs, frame } = this;
    const { place } = this.summary;
    const file = await this.file();
    const solids = await needs.work().steps(bySpells(solidPass({ place, type: typeOf(place), file, frame }, needs.terrain)));
    if (!this.kept) this.asked = null;
    this.standing = true;
    needs.stood(solids);
  }
}
