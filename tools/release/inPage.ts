/**
 * Lo que corre dentro del juego durante las pruebas, antes que él: se escribe aquí sin imports y queda en `__test`.
 * (`browser.ts` lo envuelve en una función). Mira y mueve el juego por su consola de pruebas (`__gye`), que no existe en lo que se publica.
 */
type Triple = [number, number, number];
interface Point {
  x: number;
  y: number;
  z: number;
  toArray: () => Triple;
  set: (x: number, y: number, z: number) => void;
}
interface Paint {
  time?: Clock;
  userData: { revision?: number };
}
interface Thing {
  name: string;
  visible: boolean;
  isMesh?: boolean;
  count?: number;
  parent?: Thing | null;
  position: Point;
  geometry: { index: { count: number } | null };
  material?: Paint | Paint[];
  traverse: (see: (o: Thing) => void) => void;
  traverseVisible: (see: (o: Thing) => void) => void;
}
interface Clock {
  value: number;
}
interface Car {
  position: Point;
  heading: number;
  speed: number;
}
interface Target {
  dispose: () => void;
}
interface Renderer {
  domElement: HTMLCanvasElement;
  _nodes: { nodeFrame: object };
  backend: { device?: { queue: { onSubmittedWorkDone: () => Promise<void> } } };
  setRenderTarget: (target: Target | null) => void;
  setOutputRenderTarget: (target: Target | null) => void;
  readRenderTargetPixelsAsync: (target: Target, x: number, y: number, width: number, height: number) => Promise<Uint8Array>;
}
/** Hasta 97e4f2a cada rueda y cada haz llevaban su cuenta. Se quita cuando ya no se compare con una versión así. */
interface OldMonuments {
  live?: undefined;
  wheels: { angle: number; speed: number }[];
  beams: { mesh: { rotation: Point }; speed: number }[];
  time: Clock;
}
interface Game {
  scene: Thing;
  quality: { cfg: { adaptive: boolean; startLevel: number }; hold?: (level: number) => void };
  renderer: Renderer;
  player: { position: Point; velocity: Point; facing: number; mode: string; teleport: (x: number, z: number) => void; groundAt: (x: number, z: number, y: number) => number };
  follow: { yaw: number; camera: Thing; snap: () => void };
  driving: { active: boolean; car: Car | null };
  avatar: () => { root: Thing };
  monuments: { live: { seconds: number } } | OldMonuments;
  nearFirst: { most: number; current: object | null; waiting: Set<{ x: number; z: number; radius: number; reach: number }> };
  env: { sky: { uniforms: { time: Clock } }; cube: object; cityShadow: { steps: number[]; redrawFar: () => void } };
  sky: { loading: { size: number }; loaded: { size: number } };
  plants?: { view: { time: Clock } };
  palms?: { time: Clock };
  glints?: { time: Clock };
  traffic: () => { group: Thing } | undefined;
  pedestrians: () => { group: Thing } | undefined;
  parkedCars: () => { group: Thing } | undefined;
  aerialways: () => { clock: number } | undefined;
  settings: { set: (name: string, on: boolean) => void };
  shots: { at: (view: number[]) => void; free: () => void; preset: (id: string) => Promise<string> };
  search: { resolve: (text: string) => Promise<{ x: number; z: number; label: string }> };
  teleport: (x: number, z: number) => Promise<unknown>;
  screen: () => string;
  setScreen: (name: string) => void;
  bigMap: { isOpen: boolean };
}

const page = window as unknown as Window & { __gye: Game; __test: object };
const pause = (seconds: number): Promise<void> => new Promise((ok) => setTimeout(ok, seconds * 1000));

/** El reloj de los cuadros: el del navegador o, con `mine`, uno que solo avanza cuando se le dice. */
const frames = { mine: false, queue: [] as FrameRequestCallback[], now: 0, ahead: 0 };
const nextFrame = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (draw) => {
  if (frames.mine) return frames.queue.push(draw);
  return nextFrame((now) => {
    frames.now = now + frames.ahead;
    draw(frames.now);
  });
};
const FRAME_MS = 1000 / 60;
/** Deja pasar los mensajes que esperan. Un `setTimeout` seguido de otro tarda 4 ms cada uno. */
const breathe = (): Promise<void> =>
  new Promise((ok) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => ok();
    port2.postMessage(null);
  });

async function takeClock(): Promise<void> {
  frames.mine = true;
  await pause(0.1);
}

function giveClockBack(): void {
  frames.ahead = Math.max(0, frames.now + 1 - performance.now());
  frames.mine = false;
  for (const draw of frames.queue.splice(0)) nextFrame(() => draw(frames.now));
}

/** Avanza cuadros de 1/60 s, uno tras otro, sin importar cuánto tarde esta máquina. */
async function step(count: number, each: () => void = () => {}): Promise<void> {
  for (let k = 0; k < count; k++) {
    frames.now += FRAME_MS;
    for (const draw of frames.queue.splice(0)) draw(frames.now);
    each();
    // Que la tarjeta no se atrase y que lleguen los mensajes de los workers.
    if (k % 3 === 2) await page.__gye.renderer.backend.device?.queue.onSubmittedWorkDone();
    await breathe();
  }
}

/** Lo que cuesta cada cuadro (ms): el trabajo del procesador, y lo mismo esperando a que la tarjeta termine. */
async function costOf(count: number): Promise<{ work: number[]; whole: number[] }> {
  const [work, whole]: number[][] = [[], []];
  for (let k = 0; k < count; k++) {
    frames.now += FRAME_MS;
    const start = performance.now();
    for (const draw of frames.queue.splice(0)) draw(frames.now);
    work.push(performance.now() - start);
    await page.__gye.renderer.backend.device?.queue.onSubmittedWorkDone();
    whole.push(performance.now() - start);
  }
  return { work, whole };
}

const press = (code: string, type: 'keydown' | 'keyup'): boolean => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
async function tap(code: string): Promise<void> {
  press(code, 'keydown');
  await step(3);
  press(code, 'keyup');
  await step(3);
}

/** Deja un dato fijo aunque el juego lo siga escribiendo. */
function freeze(owner: object | undefined, key: string, value: unknown): void {
  if (owner) Object.defineProperty(owner, key, { get: () => value, set() {}, configurable: true });
}
function hide(thing: Thing | undefined): void {
  if (thing) freeze(thing, 'visible', false);
}

/** La hora en que quedan detenidos los relojes (s). */
const SECOND = 100;

function stopOld({ wheels, beams, time }: OldMonuments): void {
  freeze(time, 'value', SECOND);
  for (const wheel of wheels) Object.assign(wheel, { angle: (wheel.speed * SECOND) % (Math.PI * 2), speed: 0 });
  for (const beam of beams) {
    beam.mesh.rotation.y = beam.speed * SECOND;
    beam.speed = 0;
  }
}

/** Detiene todo lo que se mueve solo y la calidad que se ajusta sola: dos fotos del mismo lugar tienen que ser iguales. */
function holdStill(): void {
  const g = page.__gye;
  g.setScreen('play');
  g.quality.cfg.adaptive = false;
  g.quality.hold?.(g.quality.cfg.startLevel);
  for (const o of [g.pedestrians()?.group, g.traffic()?.group, g.avatar().root]) hide(o);
  freeze(g.renderer._nodes.nodeFrame, 'time', SECOND);
  for (const time of [g.plants?.view.time, g.palms?.time, g.glints?.time, g.env.sky.uniforms.time]) freeze(time, 'value', SECOND);
  freeze(g.aerialways(), 'clock', SECOND);
  if (g.monuments.live) freeze(g.monuments.live, 'seconds', SECOND);
  else stopOld(g.monuments);
  // Que de lejos no quede armado lo de antes: cuáles se quedan depende de en qué orden llegaron.
  g.nearFirst.most = 0;
  g.scene.traverse((o) => {
    if (o.name === 'hyacinths') hide(o);
  });
}

/** El agua y todo lo que un material mueve con su propio reloj. Se repite en cada foto: hay piezas que llegan después. */
function stopMaterials(): void {
  page.__gye.scene.traverse(({ material }) => {
    for (const { time } of [material ?? []].flat()) if (typeof time?.value === 'number') freeze(time, 'value', SECOND);
  });
}

/** Programas de la tarjeta que se están preparando: hasta que terminan, lo que los usa no se dibuja. */
let preparing = 0;
function countPrograms(): void {
  const device = GPUDevice.prototype;
  const create = device.createRenderPipelineAsync;
  device.createRenderPipelineAsync = async function (descriptor) {
    preparing++;
    try {
      return await create.call(this, descriptor);
    } finally {
      preparing--;
    }
  };
}

/** Cuánto hay en la escena: mientras cambie, algo sigue llegando. */
function tally(): string {
  const g = page.__gye;
  let [things, copies, points] = [0, 0, 0];
  g.scene.traverseVisible((o) => {
    things++;
    if (!o.isMesh) return;
    copies += o.count ?? 0;
    points += o.geometry.index?.count ?? 0;
  });
  return [preparing, g.sky.loading.size, g.sky.loaded.size, things, copies, points].join();
}

/** ¿Falta armar algo de lo que ya se ve desde aquí? */
function arriving(): boolean {
  const { nearFirst, follow } = page.__gye;
  const { x, z } = follow.camera.position;
  return !!nearFirst.current || [...nearFirst.waiting].some((part) => Math.hypot(part.x - x, part.z - z) - part.radius < part.reach);
}

/** Espera a que la escena lleve `calm` segundos sin cambiar y con todo lo de cerca ya armado. */
async function settled(calm: number, most: number): Promise<void> {
  const STEP = 0.25;
  let was = '';
  for (let left = calm, spent = 0; left > 0 && spent < most; spent += STEP) {
    const now = tally();
    left = now === was && !arriving() ? left - STEP : calm;
    was = now;
    await pause(STEP);
  }
}

interface View {
  /** Dónde se para el jugador (m del mundo). */
  at: [number, number];
  /** La cámara y a dónde mira, desde el jugador. */
  eye: Triple;
  look: Triple;
}

async function goTo({ at, eye, look }: View): Promise<void> {
  const g = page.__gye;
  g.shots.free();
  await g.teleport(...at);
  g.shots.at([...eye, ...look]);
  await pause(3);
  await settled(3, 40);
}

/**
 * Cambia la hora y la lluvia. Con `repaint`, todo vuelve a tomar la luz: así cada foto mide su lugar y no la hora de la
 * foto anterior. Que la hora cambie bien sola es otra prueba (`photos.ts`, «de noche a mediodía»).
 */
async function light(hour: string, rain: boolean, repaint: boolean): Promise<void> {
  const g = page.__gye;
  g.settings.set('rain', rain);
  await g.shots.preset(hour);
  if (repaint) {
    g.scene.traverse(({ material }) => {
      for (const { userData } of [material ?? []].flat()) userData.revision = (userData.revision ?? 0) + 1;
    });
  }
  await settled(1, 20);
}

const drawn = async (count: number): Promise<void> => {
  for (let k = 0; k < count; k++) await new Promise((ok) => requestAnimationFrame(ok));
};
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, k) => value === b[k]);

/** Los puntos como PNG en base 64. WebGPU entrega cada fila completada a 256 bytes; WebGL2, no. */
async function toPng(points: Uint8Array, width: number, height: number): Promise<string> {
  const row = points.length === width * 4 * height ? width * 4 : Math.ceil((width * 4) / 256) * 256;
  const image = new ImageData(width, height);
  for (let y = 0; y < height; y++) image.data.set(points.subarray(y * row, y * row + width * 4), y * width * 4);
  for (let k = 3; k < image.data.length; k += 4) image.data[k] = 255;
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  const file = await canvas.convertToBlob({ type: 'image/png' });
  return new Promise((ok) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

/**
 * Lo que dibuja el juego, punto por punto. Un Chrome sin ventana entrega negro el lienzo de WebGPU: el juego dibuja unos
 * cuadros en una imagen aparte y se lee esa. Repite hasta que dos seguidas salgan iguales y no falte ningún programa.
 */
async function photograph(): Promise<{ png: string; still: boolean }> {
  const { renderer, env } = page.__gye;
  const { width, height } = renderer.domElement;
  stopMaterials();
  // Las sombras se dibujan por escalones que dependen de por dónde se vino: se empieza de cero.
  env.cityShadow.steps.fill(0);
  env.cityShadow.redrawFar();
  // La clase de three.js, que en lo publicado no tiene nombre: la madre de la que usa el cielo.
  const RenderTarget = Object.getPrototypeOf(env.cube.constructor) as new (width: number, height: number, options: object) => Target;
  const target = new RenderTarget(width, height, { samples: 4, depthBuffer: true });
  const take = async (): Promise<Uint8Array> => {
    renderer.setOutputRenderTarget(target);
    renderer.setRenderTarget(target);
    do await drawn(12);
    while (preparing);
    renderer.setRenderTarget(null);
    renderer.setOutputRenderTarget(null);
    const { buffer, byteOffset, byteLength } = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
    return new Uint8Array(buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
  };
  const MOST = 14;
  let points = await take();
  let still = false;
  for (let k = 0; k < MOST && !still; k++) {
    const next = await take();
    still = same(points, next);
    points = next;
  }
  target.dispose();
  return { png: await toPng(points, width, height), still };
}

/** Lo que la página le tiene pedido a la tarjeta gráfica: cuántas cosas y cuántos megas. */
const card = { buffers: 0, textures: 0, bytes: 0 };
function countCard(): void {
  const kept = new WeakMap<object, number>();
  type Kind = 'buffers' | 'textures';
  const wrap = (kind: Kind, name: 'createBuffer' | 'createTexture', made: { prototype: { destroy: () => unknown } }, bytes: (d: never) => number): void => {
    const device = GPUDevice.prototype as unknown as Record<string, (this: object, d: never) => object>;
    const create = device[name];
    device[name] = function (descriptor) {
      const thing = create.call(this, descriptor);
      kept.set(thing, bytes(descriptor));
      card[kind]++;
      card.bytes += bytes(descriptor);
      return thing;
    };
    const { destroy } = made.prototype;
    made.prototype.destroy = function (this: object) {
      const size = kept.get(this);
      if (size !== undefined) {
        kept.delete(this);
        card[kind]--;
        card.bytes -= size;
      }
      return destroy.call(this);
    };
  };
  wrap('buffers', 'createBuffer', GPUBuffer, ({ size }: GPUBufferDescriptor) => size);
  // Basta con que crezca igual que lo pedido: no es el peso exacto de los formatos comprimidos.
  wrap('textures', 'createTexture', GPUTexture, ({ size, sampleCount = 1 }: GPUTextureDescriptor) => {
    const [width, height = 1, layers = 1] = Array.isArray(size) ? (size as number[]) : [(size as GPUExtent3DDict).width, (size as GPUExtent3DDict).height, (size as GPUExtent3DDict).depthOrArrayLayers];
    return width * height * layers * sampleCount * 4;
  });
}
if ('GPUDevice' in window) {
  countCard();
  countPrograms();
}

/** Segundos desde que se abrió la página hasta que se quitó la pantalla de carga. */
const entry = { seconds: 0 };
const watching = setInterval(() => {
  if (!document.querySelector('#loading.done')) return;
  entry.seconds = performance.now() / 1000;
  clearInterval(watching);
}, 20);

page.__test = { entry, pause, takeClock, giveClockBack, step, costOf, press, tap, holdStill, photograph, settled, goTo, light, card };

export {};
