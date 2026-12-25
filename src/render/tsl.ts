import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { SharedObserver } from './three/observer';

/**
 * TSL (los shaders de three.js escritos en JavaScript, que salen como WGSL o GLSL según el
 * navegador) con tipos sueltos. Los tipos publicados no siguen lo que devuelve cada operación
 * encadenada ni los parámetros de salida, y obligarían a repetir una conversión en cada línea de
 * los dibujos: aquí un nodo es solo un nodo, y lo que está mal escrito lo dice el compilador de
 * shaders al abrir el juego.
 *
 * `Fn` con tipos declarados (`{ p: 'vec2', return: 'float' }`) sale como una función del shader, y
 * three.js reusa su código en todos los demás: solo sirve para funciones puras. Las que leen
 * uniformes, texturas o atributos van sin tipos (se escriben en el lugar de cada llamada).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any;

export const tsl = TSL as unknown as Record<keyof typeof TSL, Node>;

/** Uniforme común a todo lo que se dibuja: se sube una vez por pasada, no una vez por objeto. */
export function shared<T>(value: T, type?: string): { value: T } & Node {
  return tsl.uniform(value, type).setGroup(tsl.renderGroup);
}

/** Valor propio del material (`material.userData[name]`): el dibujo es uno solo para todos los tramos. */
export function own(name: string, type: string): Node {
  return tsl.materialReference(`userData.${name}`, type);
}

/** Como `own`, pero también en el mapa de sombras, que dibuja todo con un material suyo: el valor sale del que lleva el objeto. */
class ObjectMaterialNode extends THREE.MaterialReferenceNode {
  updateReference(state: Node): object {
    return ((this as Node).reference = state.object.material);
  }
}

/** Valor propio del material para mover vértices: el objeto y su sombra se mueven juntos. */
export function ownShape(name: string, type: string): Node {
  return tsl.nodeObject(new ObjectMaterialNode(`userData.${name}`, type));
}

/** Textura que se lee tal cual con `.sample(uv)`: la matriz de la textura no cuenta. */
class PlainTextureNode extends THREE.TextureNode {
  constructor(value?: THREE.Texture, uvNode?: Node, levelNode?: Node, biasNode?: Node) {
    super(value, uvNode, levelNode, biasNode);
    this.updateMatrix = false;
  }

  setup(builder: Node): undefined {
    this.watch(builder);
    (super.setup as (builder: Node) => void).call(this, builder);
  }

  /** Son imágenes o datos: con WebGL2 no hay nada que voltear (ver render/three/textureFlip.ts). */
  setupUV(_builder: Node, uv: Node): Node {
    return uv;
  }

  protected watch(builder: Node): void {
    SharedObserver.watch(builder, (this as Node).getBase());
  }
}

const standIns = new Map<string, THREE.Texture>();

/**
 * Un texel del mismo tipo que `texture`, para compilar. three.js guarda la imagen con que compiló y
 * la vuelve a subir por cada objeto nuevo: si es la de un tramo que ya se fue, sube una imagen
 * liberada que nadie borra después.
 */
function standInFor(texture: THREE.Texture): THREE.Texture {
  const { type, minFilter, magFilter, wrapS, wrapT, anisotropy, colorSpace, internalFormat } = texture;
  // Un texel suelto no se puede comprimir, y al shader le da igual.
  const format = (texture as THREE.CompressedTexture).isCompressedTexture ? THREE.RGBAFormat : texture.format;
  const key = [format, type, minFilter, magFilter, wrapS, wrapT, anisotropy, colorSpace, internalFormat].join();
  let standIn = standIns.get(key);
  if (!standIn) {
    // Por su formato, no por sus datos: los de muchas texturas se sueltan al subirlas (sendOnce.ts).
    const Values = type === THREE.HalfFloatType ? Uint16Array : type === THREE.FloatType ? Float32Array : type === THREE.UnsignedIntType ? Uint32Array : Uint8Array;
    const bytes = THREE.TextureUtils.getByteLength(1, 1, format as THREE.PixelFormat, type);
    const data = new Values(bytes / Values.BYTES_PER_ELEMENT);
    standIn = new THREE.DataTexture(data, 1, 1);
    Object.assign(standIn, { format, type, minFilter, magFilter, wrapS, wrapT, anisotropy, colorSpace, internalFormat, needsUpdate: true });
    standIns.set(key, standIn);
  }
  return standIn;
}

/**
 * Textura propia de cada material. Se identifica por su nombre y no por la imagen que tenga puesta
 * al compilar: dos texturas del dibujo pueden compartir la misma imagen vacía sin confundirse.
 */
class OwnTextureNode extends PlainTextureNode {
  key = '';
  /** La del material que no trae ninguna. */
  private readonly empty: THREE.Texture;

  constructor(...args: ConstructorParameters<typeof PlainTextureNode>) {
    super(...args);
    this.empty = this.value;
    // La imagen cambia con cada objeto, pero three.js apaga la actualización de las texturas sin
    // matriz. La hace la textura misma; sus lecturas (cientos en una fachada) toman la que ella dejó.
    Object.defineProperty(this, 'updateType', {
      get: () => (this.source === this ? THREE.NodeUpdateType.OBJECT : THREE.NodeUpdateType.NONE),
      set: () => {},
    });
  }

  protected watch(builder: Node): void {
    SharedObserver.watch(builder, this.source.key);
  }

  private get source(): OwnTextureNode {
    return (this as Node).getBase();
  }

  getUniformHash(): string {
    return `own-texture-${this.source.key}`;
  }

  private textureOf(material: THREE.Material): THREE.Texture {
    return (material.userData[this.key] as THREE.Texture | null | undefined) ?? this.empty;
  }

  /** El shader depende del filtro de la imagen con que se compila (sin filtro se lee texel a texel). */
  setup(builder: Node): undefined {
    this.compileWith(builder);
    (super.setup as (builder: Node) => void).call(this, builder);
  }

  /** Otra vez: entre `setup` y esto se puede dibujar un cuadro, que deja puesta la imagen de otro. */
  generate(builder: Node, output: Node): Node {
    this.compileWith(builder);
    return (super.generate as (builder: Node, output: Node) => Node).call(this, builder, output);
  }

  private compileWith(builder: Node): void {
    const base = this.source;
    base.value = standInFor(base.textureOf(builder.material));
  }

  update(frame: Node): undefined {
    const base = this.source;
    base.value = base.textureOf(frame.material);
    (super.update as (frame: Node) => void).call(this, frame);
  }
}

/** Textura propia del material (`userData[name]`), vacía mientras no se sabe cuál es. */
export function ownTexture(name: string, empty = new THREE.Texture()): Node {
  const node = new OwnTextureNode(empty);
  node.key = name;
  return tsl.nodeObject(node);
}

/** Textura común a todos los materiales, que se lee con `.sample(uv)` (`.value` la cambia). */
export function sharedTexture(value: THREE.Texture): { value: THREE.Texture } & Node {
  return tsl.nodeObject(new PlainTextureNode(value));
}

type Constant = number | THREE.Color | THREE.Vector2 | THREE.Vector3 | THREE.Vector4 | THREE.Texture;

function constant(value: unknown): Node {
  if (typeof value === 'number') return tsl.float(value);
  if (value instanceof THREE.Color) return tsl.vec3(value.r, value.g, value.b);
  if (value instanceof THREE.Vector2) return tsl.vec2(value.x, value.y);
  if (value instanceof THREE.Vector3) return tsl.vec3(value.x, value.y, value.z);
  if (value instanceof THREE.Vector4) return tsl.vec4(value.x, value.y, value.z, value.w);
  if (value instanceof THREE.Texture) return sharedTexture(value);
  throw new Error('Constante de shader de un tipo que no se conoce');
}

/**
 * Valores de la config escritos dentro del shader: no cambian al jugar, así que no gastan
 * uniformes y el compilador simplifica con ellos. Las listas quedan en un arreglo (se leen por índice).
 */
export function bake<T extends Record<string, { value: Constant | Constant[] }>>(values: T): Record<keyof T, Node> {
  const out: Record<string, Node> = {};
  for (const [name, { value }] of Object.entries(values)) {
    if (Array.isArray(value)) {
      const type = typeof value[0] === 'number' ? 'float' : value[0] instanceof THREE.Color ? 'color' : undefined;
      out[name] = tsl.uniformArray(value, type).setGroup(tsl.renderGroup);
    } else out[name] = constant(value);
  }
  return out as Record<keyof T, Node>;
}

/** Arma una sola vez los dibujos de una config: todos los materiales comparten el mismo shader. */
export function once<C extends object, R>(build: (cfg: C) => R): (cfg: C) => R {
  const built = new WeakMap<C, R>();
  return (cfg) => {
    let result = built.get(cfg);
    if (result === undefined) {
      result = build(cfg);
      built.set(cfg, result);
    }
    return result;
  };
}
