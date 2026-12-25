import { stage } from '../../core/bootGuard';
import type { FrameBudget } from '../../core/frameBudget';
import { workHidden } from '../../core/pace';
import { forgetReloads, wait } from '../../core/retry';
import { writeByTurns } from '../../core/schedulerYield';
import { Signal } from '../../core/signal';
import type { GameConfig } from '../../core/types';
import type { CityShadow } from '../../render/cityShadow';
import { heldDraws } from '../../render/three/firstDraws';
import { allCompiled, entered as doneEntering, stillCompiling, stillToCompile } from '../../render/three/shortcuts';
import { forgetUnseen, stillUnseen } from '../../render/warmup';
import type { Hud } from '../../ui/hud';

interface Parts {
  hud: Hud;
  budget: FrameBudget;
  shadow: CityShadow;
  /** Lo que se ve desde aquí ya está completo: el relieve de las casas, las fachadas y las fotos. */
  settled(): boolean;
  /** Dibuja una vez, sin mostrarlo, lo que se preparó sin verse. */
  debut(): void;
  /** Ya se juega. */
  entered(): void;
  /** Hasta cuánto trabaja un cuadro con la pantalla puesta (ms). */
  hiddenMs: number;
  cfg: GameConfig['prewarm'];
}

/**
 * La pantalla de carga se va cuando lo cercano está completo. Primero se dibuja, para pedir los programas de lo que se
 * ve; desde ahí se hace lo demás sin dibujar: los programas de lo que aparece al girar, el tráfico, la gente, los
 * materiales a su tamaño. Si la red no da, se entra a los `gate.maxMs` de la primera imagen y el resto llega ya jugando.
 */
export class EntryGate {
  /** Ya se pidieron los programas de la primera imagen: se puede hacer lo cercano. */
  readonly first = new Signal();
  readonly entered = new Signal();
  /** Cuadros seguidos con todos los programas de lo que se ve; -1 cuando ya se entró. */
  private covered = 0;
  /** Los primeros dibujos piden los programas de lo que se ve; mientras la tarjeta los compila ya se hace lo cercano. */
  private toDraw = 2;
  private started = false;
  /** Cuándo estuvo lista la primera imagen (ms). */
  private firstAt = 0;
  /** Pasos de lo cercano: los que hay y los que ya terminaron. */
  private steps = 0;
  private done = 0;
  private nearReady = false;
  /** Los estrenos en turno al terminar el último dibujo, y si ese dejó alguno (solo en Safari). */
  private queued = 0;
  private owes = false;
  private debutAt = 0;
  private idle = 0;

  constructor(private readonly parts: Parts) {}

  get playing(): boolean {
    return this.covered < 0;
  }

  /** Hay `steps` pasos más de lo cercano por hacer. */
  expect(steps: number): void {
    this.steps += steps;
  }

  /** Terminó uno. */
  finish(): void {
    this.done++;
  }

  /** Por dónde va, para el aviso si se cae ahí (`bootGuard.describe`). */
  describe(): string {
    if (!this.started) return 'primer dibujo';
    if (!this.firstAt) return `compilando, faltan ${stillToCompile()} programas`;
    return `lo cercano, ${this.done} de ${this.steps}, faltan ${stillToCompile()} programas`;
  }

  /** ¿Este cuadro no se dibuja? Con la primera imagen lista y la pantalla puesta, el tiempo es para lo cercano. */
  working(): boolean {
    const { settled, shadow, cfg } = this.parts;
    if (this.playing || this.nearReady || (this.firstAt && performance.now() - this.firstAt > cfg.gate.maxMs)) return false;
    if (this.toDraw) {
      this.toDraw--;
      return false;
    }
    this.nearReady = this.firstAt > 0 && this.done === this.steps && !stillUnseen() && !this.owes && settled();
    // Sin lo que se dibujó solo para estrenarlo.
    if (this.nearReady) shadow.redrawFar();
    return !this.nearReady;
  }

  /**
   * Lo que se preparó sin verse se dibuja una vez aquí detrás: cada `gate.drawEveryMs` mientras la tarjeta compila, y al
   * terminar ella, seguido. Si algo no sale nunca (un programa con error), no se espera más.
   */
  debut(): void {
    const { debut, cfg } = this.parts;
    const now = performance.now();
    const ready = !stillCompiling();
    if (!this.started || (!stillUnseen() && !this.owes) || (!ready && !this.owes && now < this.debutAt)) return;
    debut();
    this.debutAt = performance.now() + cfg.gate.drawEveryMs;
    this.idle = ready && !stillCompiling() && heldDraws() === this.queued ? this.idle + 1 : 0;
    if (this.idle > cfg.quietFrames) forgetUnseen();
  }

  /** Al terminar cada cuadro, dibujado o no: quita la pantalla apenas se puede. */
  update(drawn: boolean): void {
    if (this.playing) return;
    const { hud, cfg } = this.parts;
    const { gate, quietFrames } = cfg;
    this.owes = heldDraws() !== this.queued;
    this.queued = heldDraws();
    this.covered = !drawn || stillCompiling() || this.owes ? 0 : this.covered + 1;
    const now = performance.now();
    if (!this.started && !this.toDraw) this.start();
    if (!this.firstAt) return;
    const share = Math.min(1, (now - this.firstAt) / gate.maxMs);
    hud.setLoading(gate.barBefore + (1 - gate.barBefore) * Math.max(share, this.done / this.steps), gate.label);
    if (share < 1 && this.covered < quietFrames) return;
    this.open();
  }

  /** Lo que se ve ya está pedido: desde aquí se hace lo cercano, mientras la tarjeta compila. */
  private start(): void {
    const { hiddenMs, cfg } = this.parts;
    this.started = true;
    workHidden(hiddenMs);
    this.first.give();
    const written = allCompiled().catch((err: unknown) => console.error('[programas]', err));
    void Promise.race([written, wait(cfg.maxWaitMs / 1000)]).then(() => {
      this.firstAt = performance.now();
      // Lo que apareció mientras tanto pide lo suyo ahora, y no al entrar.
      this.toDraw = 1;
    });
  }

  private open(): void {
    const { hud, budget, shadow, entered } = this.parts;
    this.covered = -1;
    workHidden(null);
    hud.setLoading(1, 'Listo');
    hud.hideLoading();
    forgetReloads();
    stage('play');
    doneEntering();
    forgetUnseen();
    if (!this.nearReady) shadow.gatherFar();
    budget.covered = false;
    // Lo que ya entró en la vista sin su shader falta en la imagen: casi lo primero.
    const shaders = budget.line('shaders', 0.2, 3);
    writeByTurns(() => shaders.next());
    entered();
    this.entered.give();
  }
}
