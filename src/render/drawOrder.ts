import type * as THREE from 'three/webgpu';
import order from '../../config/draw-order.json';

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
export const TURN = { facades: -1, other: 0, sky: 1 } as const;
const turn = (m: THREE.Material): number => (m.userData.turn as number | undefined) ?? TURN.other;

/**
 * En qué orden se dibuja lo que no es transparente: de cerca a lejos, como three.js. Cambia solo el orden: quién se ve
 * lo decide la profundidad.
 *
 * `facadesFirst` (config/draw-order.json): tarjetas en las que primero van las fachadas, de cerca a lejos, y al último el
 * cielo (learnopengl.com, «Cubemaps»). Un muro liso cuenta como si estuviera `wallsBehind` metros más atrás: así va
 * después de sus piezas de cerca, que lo tapan, pero antes que las de la casa que él tapa. Una tarjeta de computadora no
 * pinta un punto si ya sabe que algo más cercano lo tapa: una NVIDIA RTX 4070 baja hasta 22 % en una calle de casas.
 * La de Apple ya lo resuelve por su cuenta y con ese orden **pierde** (en Safari de una Mac, 1,48 → 1,77 ms de píxeles),
 * así que una tarjeta entra en la lista solo después de medirla. El agua y el suelo no tienen turno: frente al río,
 * dejarlos para el final cuesta más de lo que ahorra en una calle.
 *
 * `solidFirst`: lo macizo primero y después lo que tiene huecos (hojas, rejas, gente). La gráfica de un teléfono solo
 * pinta lo que queda a la vista mientras sabe de antemano qué tapa cada cosa, y de lo que tiene huecos lo sabe recién
 * al pintarlo: mezclados, pinta también lo que después se tapa (Apple, WWDC20 10632: «first opaque, then feedback,
 * and finally translucent»).
 *
 * Donde dos cosas están justo a la misma distancia gana la última: con ese orden cambia algún punto suelto. Por eso
 * `render.solidFirst.enabled` está apagado hasta ver en un teléfono cuánto gana; se puede prender jugando.
 */
export function orderDraws(renderer: THREE.WebGPURenderer, solidFirst: { enabled: boolean }): void {
  // La marca de la tarjeta la dice WebGPU; con WebGL2 no se sabe y queda el orden de siempre.
  const { device } = renderer.backend as { device?: { adapterInfo?: { vendor: string } } | null };
  const facades = order.facadesFirst.includes(device?.adapterInfo?.vendor ?? '');
  const behind = facades ? order.wallsBehind : 0;
  const distance = ({ material, z }: Item): number => z! + (material!.userData.behind ? behind : 0);
  const first = (a: Item, b: Item): number =>
    (solidFirst.enabled ? cuts(a.material!) - cuts(b.material!) : 0) || (facades ? turn(a.material!) - turn(b.material!) : 0);
  renderer.setOpaqueSort((a: Item, b: Item) => a.groupOrder! - b.groupOrder! || a.renderOrder! - b.renderOrder! || first(a, b) || distance(a) - distance(b) || a.id! - b.id!);
}
