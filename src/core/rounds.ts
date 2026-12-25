/**
 * Lo que se revisa cada tanto (qué hace falta cargar de cada cosa), de a uno por cuadro: a la vez, juntaban en
 * un mismo cuadro lo que piden todos.
 */
export class Rounds {
  private next = 0;
  private due = 0;
  private started = false;

  constructor(
    private readonly jobs: readonly (() => void)[],
    /** Cada cuánto le toca a cada uno (s). */
    private readonly everySeconds: number,
  ) {}

  /** Todos a la vez: nadie mira la imagen. */
  all(): void {
    this.started = true;
    for (const job of this.jobs) job();
  }

  /** Una vez por cuadro. Si los cuadros son largos, la vuelta tarda más: nunca van dos juntos, menos la primera vez, detrás de la pantalla de carga. */
  tick(dt: number): void {
    if (!this.started) {
      this.all();
      return;
    }
    this.due = Math.min(1, this.due + (dt * this.jobs.length) / this.everySeconds);
    if (this.due < 1) return;
    this.due = 0;
    this.jobs[this.next]();
    this.next = (this.next + 1) % this.jobs.length;
  }
}
