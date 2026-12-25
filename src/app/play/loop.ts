import * as THREE from 'three/webgpu';
import renderConfig from '../../../config/render.json';
import type { FrameBudget } from '../../core/frameBudget';
import type { Input } from '../../core/input';
import { FrameLimiter } from '../../render/frameLimiter';
import type { Quality } from '../../render/quality';
import type { ScreenKeys } from '../screenKeys';
import type { Screens } from '../screens';
import type { Turns } from './turns';
import type { View } from './view';

/** La pantalla de carga, mientras tapa el juego. */
interface Cover {
  /** ¿Este cuadro no se dibuja? */
  working(): boolean;
  /** Dibuja una vez, detrás, lo que se preparó sin verse. */
  debut(): void;
  /** Al terminar cada cuadro, dibujado o no: se quita apenas se puede. */
  update(drawn: boolean): void;
}

interface Parts {
  ui: { screens: Screens; screenKeys: ScreenKeys };
  input: Input;
  turns: Turns;
  view: View;
  entry: Cover;
  quality: Quality;
  budget: FrameBudget;
  /** Lo que sigue andando con la pantalla de carga puesta, que no se dibuja. */
  covered(): void;
}

/** El ritmo del juego: un cuadro detrás de otro, y lo que cada uno deja para lo que se arma mientras tanto. */
export class Loop {
  readonly limiter = new FrameLimiter(renderConfig.frameCap);
  /** Avisos por cada frame dibujado (solo los usa el banco de pruebas en desarrollo). */
  readonly hooks = new Set<(frameMs: number) => void>();
  /** Quien cuenta los cuadros, si se abrió para medir. */
  meter: { frame(ms: number, worked: number): void } | null = null;
  private readonly timer = new THREE.Timer();

  constructor(private readonly parts: Parts) {
    this.timer.connect(document);
  }

  readonly frame = (timestamp: number): void => {
    if (!this.limiter.accept(timestamp)) return;
    const { ui, input, budget } = this.parts;
    const began = performance.now();
    this.timer.update(timestamp);
    const ms = this.timer.getDelta() * 1000;
    ui.screenKeys.update();
    if (ui.screens.now === 'play') this.play(ms, began);
    else {
      this.parts.turns.paused(ms / 1000);
      budget.pump(ms, performance.now() - began);
    }
    input.endFrame();
  };

  private play(ms: number, began: number): void {
    const { turns, view, entry, quality, budget, covered } = this.parts;
    quality.update(performance.now(), ms);
    turns.played(ms / 1000);
    const hidden = entry.working();
    if (hidden) {
      covered();
      entry.debut();
    } else view.draw();
    const worked = performance.now() - began;
    quality.worked(worked);
    entry.update(!hidden);
    budget.pump(ms, worked);
    this.meter?.frame(ms, worked);
    for (const hook of this.hooks) hook(ms);
  }
}
