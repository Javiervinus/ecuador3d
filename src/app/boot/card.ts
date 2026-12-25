import type * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import { bootGuard } from '../../core/bootGuard';
import type { Turn } from '../../core/oneCity';
import { CardLog } from '../../render/cardLog';
import { letGo } from '../../render/three/deviceLost';
import { timesTheCard } from '../../render/gpuTimer';
import { createRenderer } from '../../render/renderer';
import { showElsewhere, showGraphicsLost } from '../../ui/bootNotice';

/** La tarjeta gráfica, abierta para esta página: hasta que se pierde, o hasta que otra pestaña abre la ciudad. */
export class Card {
  lost = false;
  /** Con el respaldo (WebGL2) los programas se compilan de a uno. */
  readonly oneByOne: boolean;
  readonly log: CardLog;

  private constructor(
    readonly renderer: THREE.WebGPURenderer,
    turn: Turn,
  ) {
    this.oneByOne = !(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    bootGuard.renderer = this.oneByOne ? 'WebGL2' : 'WebGPU';
    this.log = new CardLog(renderer, game.bootGuard.errorLength);
    // three.js solo avisa de una pérdida que nadie pidió (no al soltar el renderer).
    const markLost = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => {
      markLost.call(renderer, info);
      if (this.lost) return;
      this.stop();
      showGraphicsLost([info.reason, info.message].filter(Boolean).join(': '));
    };
    turn.onGone(() => {
      this.stop();
      letGo(renderer);
      showElsewhere();
    });
  }

  /** Cuando le toca a esta pestaña. */
  static async open(container: HTMLElement, turn: Turn): Promise<Card> {
    await turn.ready;
    return new Card(await createRenderer(container, renderConfig, timesTheCard(game.quality.gpuTimer)), turn);
  }

  private stop(): void {
    this.lost = true;
    void this.renderer.setAnimationLoop(null);
  }
}
