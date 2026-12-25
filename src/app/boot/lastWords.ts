import { bootGuard } from '../../core/bootGuard';
import type { Meter } from '../../meter/meter';
import { cardMegabytes } from '../../render/three/cardMemory';
import type { Heightmap } from '../../world/heightmap';
import type { Card } from './card';
import type { EntryGate } from './entryGate';
import type { Playing } from './openPlayer';
import { way } from './meter';

interface Parts {
  card: Card;
  entry: EntryGate;
  heightmap: Heightmap;
  playing: Playing;
  meter: Meter | null;
}

/** Lo que se anota mientras se juega, por si el sistema cierra la página: qué hacía quien juega y cuánto se ocupaba. */
export function keepLastWords({ card, entry, heightmap, playing, meter }: Parts): void {
  const { player } = playing;
  const doing = { drive: () => 'manejando', fly: (altitude: number) => `volando a ${altitude} m`, walk: () => 'a pie' };
  bootGuard.describe = () => {
    const { x, y, z } = player.position;
    const altitude = Math.round(y - heightmap.sample(x, z));
    const { programs } = card.renderer.info.memory;
    return {
      doing: entry.playing ? doing[way(playing)](altitude) : entry.describe(),
      memory: `${cardMegabytes(card.renderer)} MB o más, ${programs} programas`,
      card: card.log.describe(),
      meter: meter?.report(),
    };
  };
}
