/** Cómo se mueve el jugador. Es lo único que se anota de dónde o qué hace: ni lugar, ni barrio, ni coordenadas. */
export type Way = 'walk' | 'drive' | 'fly';

/** Un rato de juego en números. */
export interface Stretch {
  seconds: number;
  fps: number;
  /** A cuántos cuadros por segundo va, en promedio, el 5 % más lento (`slowShare`). */
  low: number;
  /** El cuadro más largo (ms). */
  longest: number;
}

/** Lo medido en un intento. Va con la señal de vida (core/bootGuard.ts): si la página muere, la que sigue lo lee. */
export interface Report {
  /** Veces que la página se cerró sola en esta prueba. */
  restarts: number;
  all: Stretch & { longestAt: number };
  ways: Partial<Record<Way, Stretch>>;
  now: Way;
  /** Cuadros por segundo de cada tramo de `trailSeconds`. */
  trail: number[];
  /** Con qué escalón se dibuja, de cuántos, y qué paso cedió de cuántos (render/steadyQuality.ts); `yielded`, el peor. */
  level: number;
  levels: number;
  yielded: number;
  steps: number;
  pixelRatio: number;
  size: [number, number];
  /** Por cuadro (ms); `null`: el navegador no lo dice. */
  gpu: number | null;
  cpu: number;
  /** Lo que el juego le pidió a la tarjeta gráfica. */
  megabytes: number;
  programs: number;
  /** Lo que tardó en entrar (s). */
  entered: number;
}

/** Cada casilla es un 1 % más larga que la anterior: desde 1 ms, 1000 casillas llegan a 21 segundos. */
const GROWTH = Math.log(1.01);
const BINS = 1000;

/** Cuadros contados por lo que duran: el promedio, los más lentos y el más largo, sin guardarlos uno por uno. */
export class Tally {
  frames = 0;
  ms = 0;
  longest = 0;
  /** Cuándo fue el más largo (s de juego). */
  longestAt = 0;
  private readonly bins = new Uint32Array(BINS);

  add(ms: number, at: number): void {
    this.frames++;
    this.ms += ms;
    if (ms > this.longest) {
      this.longest = ms;
      this.longestAt = at;
    }
    this.bins[Math.min(BINS - 1, Math.max(0, Math.floor(Math.log(ms) / GROWTH)))]++;
  }

  /** Los cuadros más lentos, esa parte del total: cuánto duran en promedio, y como poco (ms). */
  slowest(share: number): { mean: number; least: number } {
    const wanted = Math.max(1, this.frames * share);
    let left = wanted;
    let sum = 0;
    let least = 0;
    for (let i = BINS - 1; i >= 0 && left > 0; i--) {
      const taken = Math.min(left, this.bins[i]);
      if (!taken) continue;
      least = Math.min(this.longest, Math.exp((i + 0.5) * GROWTH));
      sum += taken * least;
      left -= taken;
    }
    return { mean: sum / wanted, least };
  }

  stretch(slowShare: number): Stretch {
    const { frames, ms, longest } = this;
    return { seconds: ms / 1000, fps: frames ? (frames * 1000) / ms : 0, low: frames ? 1000 / this.slowest(slowShare).mean : 0, longest };
  }
}

const middle = (values: readonly number[]): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

interface Side {
  gpu: number | null;
  cpu: number | null;
  fps: number;
}

export interface Compared {
  name: string;
  on: Side;
  off: Side;
  /** Lo que cambia la tarjeta gráfica con el cambio prendido (ms): el promedio de las parejas de tramos, la menor y la mayor. */
  gain: { mean: number; least: number; most: number } | null;
  /** La vista se movió: no se puede comparar. */
  moved: boolean;
}

interface CompareConfig {
  seconds: number;
  skipSeconds: number;
  rounds: number;
  still: { turn: number; metres: number };
}

/** En este orden el teléfono, que se va calentando, castiga igual a los dos lados. */
const ORDER = [true, false, false, true];

/**
 * Prende y apaga un cambio sin recargar, en la misma vista y en tramos cortos: sí, no, no, sí. El comienzo de cada
 * tramo no cuenta: todavía llegan tiempos del anterior.
 */
export class Comparison {
  private readonly parts: { on: boolean; frames: number; ms: number; gpu: number[]; cpu: number[] }[];
  private part = -1;
  private at = 0;
  private start: number[] | null = null;
  private moved = false;

  constructor(
    private readonly name: string,
    private readonly turn: (on: boolean) => void,
    private readonly cfg: CompareConfig,
  ) {
    this.parts = Array.from({ length: cfg.rounds }, () => ORDER).flat().map((on) => ({ on, frames: 0, ms: 0, gpu: [], cpu: [] }));
  }

  /** Segundos que faltan. */
  get left(): number {
    return this.parts.length * this.cfg.seconds - this.at;
  }

  get done(): boolean {
    return this.left <= 0;
  }

  /** `view`: la matriz de la cámara (16 números). Devuelve si ese cuadro terminó la prueba. */
  frame(ms: number, cpu: number, view: ArrayLike<number>): boolean {
    if (this.done) return false;
    const { seconds, skipSeconds, still } = this.cfg;
    this.start ??= Array.from(view);
    if (this.start.some((v, i) => Math.abs(v - view[i]) > (i < 12 ? still.turn : still.metres))) this.moved = true;
    this.at += ms / 1000;
    if (this.done) return true;
    const part = Math.floor(this.at / seconds);
    if (part !== this.part) {
      this.part = part;
      this.turn(this.parts[part].on);
    }
    if (this.at - part * seconds < skipSeconds) return false;
    const p = this.parts[part];
    p.frames++;
    p.ms += ms;
    p.cpu.push(cpu);
    return false;
  }

  gpu(ms: number): void {
    if (this.part < 0 || this.done || this.at - this.part * this.cfg.seconds < this.cfg.skipSeconds) return;
    this.parts[this.part].gpu.push(ms);
  }

  result(): Compared {
    const side = (on: boolean): Side => {
      const mine = this.parts.filter((p) => p.on === on);
      return {
        gpu: middle(mine.flatMap((p) => p.gpu)),
        cpu: middle(mine.flatMap((p) => p.cpu)),
        fps: (mine.reduce((n, p) => n + p.frames, 0) * 1000) / mine.reduce((n, p) => n + p.ms, 0),
      };
    };
    // Cada pareja son dos tramos seguidos, uno con el cambio y otro sin él.
    const gains: number[] = [];
    for (let i = 0; i < this.parts.length; i += 2) {
      const pair = [this.parts[i], this.parts[i + 1]];
      const [on, off] = [true, false].map((want) => middle(pair.find((p) => p.on === want)!.gpu));
      if (on !== null && off !== null) gains.push(on - off);
    }
    const gain = gains.length ? { mean: mean(gains), least: Math.min(...gains), most: Math.max(...gains) } : null;
    return { name: this.name, on: side(true), off: side(false), gain, moved: this.moved };
  }
}
