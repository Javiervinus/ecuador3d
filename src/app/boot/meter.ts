import game from '../../../config/game.json';
import type { Way } from '../../core/meterReport';
import type { Meter } from '../../meter/meter';
import type { Game } from './openGame';
import type { Playing } from './openPlayer';
import type { Drawing } from './openRenderer';

/** El código que mide, que solo se baja si se abrió para medir. */
export type MeterCode = typeof import('../../meter/meter');

interface Parts {
  /** Lo que dice el link: qué se mide. */
  what: string;
  drawing: Drawing;
  opened: Game;
  /** Se fue la pantalla de carga. */
  entered: Promise<unknown>;
}

/** Cómo va quien juega. */
export const way = ({ driving, player }: Pick<Playing, 'driving' | 'player'>): Way => (driving.active ? 'drive' : player.mode === 'glide' ? 'fly' : 'walk');

/** Cuenta los cuadros mientras se juega, y sabe caminar solo por una calle. */
export function openMeter({ startMeter }: MeterCode, { what, drawing, opened, entered }: Parts): Meter {
  const { quality, gpuTimer, camera, daytime, env } = drawing.stage;
  const { playing, travel, ui } = opened;
  const { player, controls, follow, boarding } = playing;
  return startMeter({
    what,
    config: game,
    renderer: drawing.card.renderer,
    quality,
    gpuTimer,
    camera,
    entered,
    way: () => way(playing),
    pause: (on) => ui.screens.set(on ? 'pause' : 'play'),
    hour: () => daytime.current.label,
    farDraws: () => env.cityShadow.farDraws,
    walker: {
      position: player.position,
      controls,
      look: (yaw) => (follow.yaw = yaw),
      speed: (pace) => player.character.movement[pace === 'run' ? 'runSpeed' : 'walkSpeed'],
      arrive: (x, z) => {
        boarding.leave();
        player.setCharacter(player.character);
        return travel.trips.teleport(x, z);
      },
    },
  });
}
