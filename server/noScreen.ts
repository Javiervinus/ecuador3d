/**
 * Lo mínimo del navegador que el código del mundo toca al armarse sin pantalla. Nada de aquí dibuja: un lienzo
 * acepta todo lo que se le pide y no guarda nada, porque las huellas miran la forma de las cosas y no sus texturas.
 */

/** Acepta cualquier llamada y cualquier propiedad, y siempre devuelve otro igual. */
function anything(): unknown {
  return new Proxy(function () {}, {
    get: (_, key) => {
      // Sin esto, un `await` lo tomaría por una promesa que nunca llega.
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => 0;
      return anything();
    },
    apply: anything,
    construct: () => anything() as object,
  });
}

class Canvas {
  readonly style = {};
  readonly getContext = anything;
  width: number;
  height: number;
  constructor(width = 1, height = 1) {
    this.width = width;
    this.height = height;
  }
  addEventListener(): void {}
}

const root = { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } };

const page = {
  visibilityState: 'visible',
  baseURI: 'http://localhost/',
  body: null,
  documentElement: root,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  createElement: () => new Canvas(),
  createElementNS: anything,
};

Object.assign(globalThis, {
  self: globalThis,
  window: globalThis,
  document: page,
  location: new URL(page.baseURI),
  OffscreenCanvas: Canvas,
  addEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  // Lo que se baja aparte nunca llega: el resultado no puede depender de si hay red o un servidor prendido.
  fetch: () => new Promise(() => {}),
});
// Node trae el suyo, y avisa en cada prueba que no tiene dónde guardar.
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem() {}, removeItem() {} } });
