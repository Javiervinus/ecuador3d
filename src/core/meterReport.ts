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
