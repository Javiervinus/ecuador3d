import { stage as reached } from '../../core/bootGuard';
import type { Turn } from '../../core/oneCity';
import { showPrevious } from '../../ui/bootNotice';
import { Card } from './card';
import type { FirstAsks } from './firstAsks';
import { openStage, type Stage } from './stage';
import { openTools, type Tools } from './tools';

/** Con qué se dibuja, y lo que usan todas las piezas de la ciudad para llegar y verse. */
export interface Drawing {
  card: Card;
  stage: Stage;
  tools: Tools;
}

/** Espera a que le toque a esta pestaña y a que el navegador entregue la tarjeta gráfica. */
export async function openRenderer(container: HTMLElement, turn: Turn, { manifest, manifestUrl }: FirstAsks): Promise<Drawing> {
  reached('renderer');
  const card = await Card.open(container, turn);
  showPrevious();
  reached('world');
  const { renderer } = card;
  const stage = openStage(renderer, manifest, container);
  return { card, stage, tools: openTools(renderer, manifest, manifestUrl) };
}
