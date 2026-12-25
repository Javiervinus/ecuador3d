import { stage } from '../../core/bootGuard';
import { type Calm, calm, nextFrame } from '../../core/pace';
import type { EntryGate } from './entryGate';

type Load<T> = () => Promise<T | null>;
type Show<T> = (loaded: T) => Promise<void> | void;

/**
 * Lo pesado que no hace falta para la primera imagen: lo cercano (`soon`) detrás de la pantalla de carga y lo demás
 * (`later`) ya jugando. Con `inLine` (celular) va de a uno: la memoria que cada paso ocupa de más mientras se arma no
 * se junta con la de los otros.
 */
export class Errands {
  private line: Promise<void>;

  constructor(
    private readonly gate: EntryGate,
    private readonly cfg: { readonly inLine: boolean; readonly calm: Calm },
  ) {
    this.line = gate.first.given;
  }

  /** Cuando termina el último de los que hay. */
  get last(): Promise<void> {
    return this.line;
  }

  later<T>(name: string, load: Load<T>, show: Show<T>): Promise<void> {
    return this.put(name, this.gate.entered.given, load, show);
  }

  soon<T>(name: string, load: Load<T>, show: Show<T>): Promise<void> {
    this.gate.expect(1);
    return this.put(name, this.gate.first.given, load, show).then(() => this.gate.finish());
  }

  /** Un paso de lo cercano sin nada que bajar. */
  prepare(name: string, work: () => Promise<void>): Promise<void> {
    return this.soon(name, () => this.gate.first.given.then(() => true), work);
  }

  private put<T>(name: string, start: Promise<void>, load: Load<T>, show: Show<T>): Promise<void> {
    const { inLine } = this.cfg;
    const early = inLine ? null : load();
    // Si falla, lo dice quien lo espera más abajo.
    early?.catch(() => {});
    const step = async (): Promise<void> => {
      if (inLine) await calm(this.cfg.calm);
      stage(name);
      const loaded = await (early ?? load());
      if (!loaded) return;
      await nextFrame();
      await show(loaded);
    };
    const before = inLine ? this.line.then(() => start) : start;
    return (this.line = before.then(step).catch((err: unknown) => console.error(`[${name}]`, err)));
  }
}
