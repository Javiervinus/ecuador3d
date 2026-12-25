type Json = Record<string, unknown>;

/** Un valor de la config que cede: dónde está, cuánto vale completo y qué parte se usa ahora. */
interface Knob {
  owner: Json;
  key: string;
  full: number;
  /** Parte de su valor en cada paso (el 0, completo). */
  shares: number[];
  now: number;
}

/**
 * Lo que cede cuando falta rendimiento y el tamaño del lienzo ya no se toca: hasta dónde llegan las sombras,
 * cuántos carros y cuánta gente, el radio del detalle. Cada paso dice qué parte de su valor queda, por su ruta en la
 * config entera (core/config.ts), y se llega de a poco. Quien usa esos valores los lee en cada cuadro o al cargar.
 */
export class Concession {
  readonly steps: number;
  step = 0;
  private readonly knobs: Knob[] = [];

  constructor(
    config: object,
    steps: readonly object[],
    /** Lo que tarda en pasar de un paso a otro. */
    private readonly seconds: number,
  ) {
    this.steps = steps.length;
    const shares = steps as readonly Record<string, number>[];
    for (const path of new Set(shares.flatMap((s) => Object.keys(s)))) {
      const names = path.split('.');
      const key = names.pop()!;
      const owner = names.reduce<unknown>((o, name) => (o as Json | undefined)?.[name], config) as Json | undefined;
      const full = owner?.[key];
      if (!owner || typeof full !== 'number') throw new Error(`config/game.json → quality.steady.yield.steps: "${path}" no es un número de la config`);
      this.knobs.push({ owner, key, full, shares: [1, ...shares.map((s) => s[path] ?? 1)], now: 1 });
    }
  }

  /** Ya se llegó al paso pedido. */
  get reached(): boolean {
    return this.knobs.every((k) => k.now === k.shares[this.step]);
  }

  update(dt: number): void {
    for (const knob of this.knobs) {
      const goal = knob.shares[this.step];
      if (knob.now === goal) continue;
      const most = dt / this.seconds;
      knob.now += Math.max(-most, Math.min(most, goal - knob.now));
      knob.owner[knob.key] = knob.full * knob.now;
    }
  }
}
