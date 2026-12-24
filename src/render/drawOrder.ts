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

/**
 * Lo macizo primero y después lo que tiene huecos (hojas, rejas, gente); en cada grupo, de cerca a lejos, como
 * three.js. La gráfica de un teléfono solo pinta lo que queda a la vista mientras sabe de antemano qué tapa cada
 * cosa, y de lo que tiene huecos lo sabe recién al pintarlo: mezclados, pinta también lo que después se tapa (Apple,
 * WWDC20 10632: «first opaque, then feedback, and finally translucent»).
 *
 * Donde dos cosas están justo a la misma distancia gana la última: con este orden cambia algún punto suelto. Por eso
 * `render.solidFirst.enabled` está apagado hasta ver en un teléfono cuánto gana; se puede prender jugando.
 */
export function drawSolidFirst(renderer: THREE.WebGPURenderer, cfg: { enabled: boolean }): void {
  const first = (a: Item, b: Item): number => (cfg.enabled ? cuts(a.material!) - cuts(b.material!) : 0);
  renderer.setOpaqueSort((a: Item, b: Item) => a.groupOrder! - b.groupOrder! || a.renderOrder! - b.renderOrder! || first(a, b) || a.z! - b.z! || a.id! - b.id!);
}
