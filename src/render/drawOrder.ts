import type * as THREE from 'three/webgpu';

interface Item {
  id: number | null;
  material: THREE.Material | null;
  groupOrder: number | null;
  renderOrder: number | null;
  z: number | null;
}

/** ¿Su shader deja huecos? (Lo que descarta por su cuenta lo dice en `userData.cuts`.) */
const cuts = (m: THREE.Material): number => (m.alphaToCoverage || m.alphaTest > 0 || m.userData.cuts ? 1 : 0);

/** El turno de un material (`userData.turn`): antes lo que tapa a los demás, al final lo que casi todo tapa. */
export const TURN = { pieces: -2, walls: -1, other: 0, sky: 1 } as const;
const turn = (m: THREE.Material): number => (m.userData.turn as number | undefined) ?? TURN.other;

/**
 * En qué orden se dibuja lo que no es transparente. La gráfica no pinta un punto si ya sabe que algo más cercano lo
 * tapa, así que primero van las fachadas (sus piezas de cerca y después sus muros lisos, que quedan detrás) y al
 * último el cielo (learnopengl.com, «Cubemaps»). En cada turno, de cerca a lejos, como three.js. Cambia solo el
 * orden: quién se ve lo decide la profundidad. El agua y el suelo no tienen turno: frente al río, dejarlos para el
 * final cuesta más de lo que ahorra en una calle.
 *
 * `solidFirst`: lo macizo primero y después lo que tiene huecos (hojas, rejas, gente). La gráfica de un teléfono solo
 * pinta lo que queda a la vista mientras sabe de antemano qué tapa cada cosa, y de lo que tiene huecos lo sabe recién
 * al pintarlo: mezclados, pinta también lo que después se tapa (Apple, WWDC20 10632: «first opaque, then feedback,
 * and finally translucent»).
 *
 * Donde dos cosas están justo a la misma distancia gana la última: con ese orden cambia algún punto suelto. Por eso
 * `render.solidFirst.enabled` está apagado hasta ver en un teléfono cuánto gana; se puede prender jugando.
 */
export function orderDraws(renderer: THREE.WebGPURenderer, cfg: { enabled: boolean }): void {
  const first = (a: Item, b: Item): number => (cfg.enabled ? cuts(a.material!) - cuts(b.material!) : 0) || turn(a.material!) - turn(b.material!);
  renderer.setOpaqueSort((a: Item, b: Item) => a.groupOrder! - b.groupOrder! || a.renderOrder! - b.renderOrder! || first(a, b) || a.z! - b.z! || a.id! - b.id!);
}
