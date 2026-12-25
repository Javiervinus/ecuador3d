import * as THREE from 'three/webgpu';
import config from '../../config/materials.json';
import { isEntering } from './three/shortcuts';
import { loadTextures, sendLayers, splits } from './textureFiles';
import { type Node, shared, sharedTexture, tsl } from './tsl';
import type { Uploads } from './uploads';

/**
 * Materiales con relieve (asfalto, enlucido, bloque, teja…): dos arreglos de texturas comunes a todo lo
 * que se dibuja, una capa por material (config/materials.json, los arma pipeline/textures/build_materials.ts).
 * Mientras no bajan, cada capa es lisa y de su color medio: nada espera por ellas.
 */

const LAYERS = config.layers;
type MaterialName = (typeof LAYERS)[number]['name'];

/** Capa de un material por su nombre en la config. */
export function materialLayer(name: MaterialName): number {
  const index = LAYERS.findIndex((layer) => layer.name === name);
  if (index < 0) throw new Error(`config/materials.json no tiene el material "${name}"`);
  return index;
}

/** Metros que cubre una repetición de la textura. */
export const materialMetres = (name: MaterialName): number => LAYERS[materialLayer(name)].metres;

function placeholder(texel: (layer: (typeof LAYERS)[number]) => number[], colorSpace: THREE.ColorSpace): THREE.Texture {
  const texture = new THREE.DataArrayTexture(new Uint8Array(LAYERS.flatMap(texel)), 1, 1, LAYERS.length);
  texture.colorSpace = colorSpace;
  return prepare(texture);
}

function prepare(texture: THREE.Texture): THREE.Texture {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = config.anisotropy;
  texture.needsUpdate = true;
  return texture;
}

/** El relieve mientras no baja: plano, de aspereza media y sin huecos oscuros. */
const FLAT = [128, 128, 200, 255];

const uColor = sharedTexture(placeholder(({ mean }) => {
  const [r, g, b] = new THREE.Color(mean[0], mean[1], mean[2]).convertLinearToSRGB().toArray();
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), 128];
}, THREE.SRGBColorSpace));
const uSurface = sharedTexture(placeholder(() => FLAT, THREE.NoColorSpace));

/** Cuántas veces más grueso se lee el color: al llegar uno del doble de ancho, en 2 se ve igual que el de antes. */
const uCoarse = shared(1);
/** Lo mismo con el relieve. */
const uCoarseSurface = shared(1);
/** Cuánto se nota el relieve: 0 mientras no baja. */
const uRelief = shared(0);

/** Lo que llega con el juego andando entra de a poco; detrás de la pantalla de carga, de una vez. `step` recibe cuánto va, de 0 a 1. */
function fadeIn(step: (share: number) => void): void {
  if (isEntering()) return step(1);
  const start = performance.now();
  const advance = (): void => {
    const share = Math.min(1, (performance.now() - start) / 1000 / config.fadeSeconds);
    step(share);
    if (share < 1) requestAnimationFrame(advance);
  };
  advance();
}

/** El color ya está a su tamaño: si hay que volver a pedir algo, el de media resolución no lo reemplaza. */
let sharp = false;

/** Lo que falta traer después de la primera imagen, en orden: el color entero, el relieve (a la mitad, si se publicó partido) y el relieve entero. */
export type MaterialStep = 'color' | 'surface' | 'fine';

/**
 * Baja los arreglos y los pone en todos los materiales. Primero el color a media resolución, que pesa la octava
 * parte que los dos grandes: al entrar, el suelo ya tiene dibujo. No se destruye al llegar el grande: lo que está
 * fuera de vista todavía lo tiene en la mano. Cada paso espera su turno (`turns`) y avisa al terminar (`done`).
 * Cada arreglo sube por partes, se pone recién cuando está entero en la tarjeta y se afina de a poco.
 */
export async function loadMaterials(renderer: THREE.WebGPURenderer, uploads: Uploads, turns: Record<MaterialStep, Promise<void>>, done: (step: MaterialStep) => void): Promise<void> {
  const put = (target: { value: THREE.Texture }, file: string, arrive: (wider: number) => void, half = false): Promise<void> =>
    loadTextures(
      file,
      async (texture) => {
        prepare(texture);
        await sendLayers(renderer, uploads, texture, config.layersPerUpload);
        const wider = texture.image.width / (target.value.image as { width: number }).width;
        target.value = texture;
        arrive(wider);
      },
      { half },
    );
  const putColor = (file: string, half = false): Promise<void> => put(uColor, file, (wider) => fadeIn((share) => (uCoarse.value = wider ** (1 - share))), half);
  // El primero sale de un relieve plano; el entero, de su mitad.
  const putSurface = (file: string, half = false): Promise<void> =>
    put(uSurface, file, (wider) => fadeIn(uRelief.value < 1 ? (share) => (uRelief.value = share) : (share) => (uCoarseSurface.value = wider ** (1 - share))), half);
  const { first, color, surface } = config.files;
  // Publicado, el grande viaja en dos partes y la primera es él mismo a la mitad: así nada se baja dos veces.
  const small = (): Promise<void> => (splits(color) ? putColor(color, true) : putColor(first));
  if (!sharp) await small().catch((err: unknown) => console.warn('Materiales a media resolución:', err));
  const colors = async (): Promise<void> => {
    await turns.color;
    if (!sharp) await putColor(color);
    sharp = true;
    done('color');
  };
  const reliefs = async (): Promise<void> => {
    await turns.surface;
    if (uRelief.value < 1) await putSurface(surface, splits(surface));
    done('surface');
    if (!splits(surface)) return;
    await turns.fine;
    await putSurface(surface);
    done('fine');
  };
  await Promise.all([colors(), reliefs()]);
}

export interface MaterialSample {
  /** Albedo dividido por el color medio de la capa: multiplica al color pedido sin cambiarlo. */
  tint: Node;
  /** Solo su claro y oscuro (1 = el medio). Donde el color medio casi no tiene azul, como en la chapa oxidada, `tint` pinta de celeste. */
  shade: Node;
  albedo: Node;
  height: Node;
  /** Inclinación de la superficie a lo largo de u y de v. */
  slope: Node;
  roughness: Node;
  occlusion: Node;
}

const { Fn, If, abs, dFdx, dFdy, dot, floor, fract, int, min, mix, select, sin, smoothstep, vec2, vec3, vec4 } = tsl;
const luma = vec3(0.2126, 0.7152, 0.0722);

/**
 * Por capa: color medio y repeticiones por metro (negativas en lo que no tiene dibujo: se le puede romper la
 * repetición). En una sola lista: cada una ocupa un búfer, y WebGPU no asegura más de doce por material.
 */
const info = tsl.uniformArray(
  LAYERS.map((layer) => new THREE.Vector4(layer.mean[0], layer.mean[1], layer.mean[2], ('plain' in layer ? -1 : 1) / layer.metres)),
  'vec4',
).setGroup(tsl.renderGroup);

const hash = Fn(([p]: Node[]) => fract(sin(p.dot(vec2(127.1, 311.7))).mul(43758.5453)));
const noise = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const w = f.mul(f).mul(f.mul(-2).add(3)).toVar();
  return mix(mix(hash(i), hash(i.add(vec2(1, 0))), w.x), mix(hash(i.add(vec2(0, 1))), hash(i.add(1)), w.x), w.y);
});

/** Derivadas de una posición en metros: hay que tomarlas fuera de cualquier rama. */
export const footprint = (metres: Node): { dx: Node; dy: Node } => ({ dx: dFdx(metres).toVar(), dy: dFdy(metres).toVar() });

/**
 * Lee un material en `metres` (posición sobre la superficie). `spread`: rompe la repetición mezclando dos
 * lecturas corridas según una mancha grande. Lo que tiene dibujo (tejas, bloque, adoquín) no se puede correr.
 */
export function sampleMaterial(layer: number | Node, metres: Node, { dx, dy }: { dx: Node; dy: Node }, spread?: boolean): MaterialSample {
  const id = typeof layer === 'number' ? int(layer) : layer;
  const about = info.element(id).toVar();
  const scale = abs(about.w).toVar();
  const uv = metres.mul(scale).toVar();
  const step = scale.mul(uCoarse).toVar();
  const [gx, gy] = [dx.mul(step).toVar(), dy.mul(step).toVar()];
  const finer = scale.mul(uCoarseSurface).toVar();
  const [sx, sy] = [dx.mul(finer).toVar(), dy.mul(finer).toVar()];
  const read = (map: Node, at: Node): Node => map.sample(at).depth(id).grad(...(map === uSurface ? [sx, sy] : [gx, gy]));
  // Quien la llama fuera de un `Fn` no puede asignar: ahí se lee de una vez.
  const [color, surface] = [uColor, uSurface].map((map) => vec4(spread === false ? read(map, uv) : 0).toVar());
  const take = (at: Node): void => {
    color.assign(read(uColor, at));
    surface.assign(read(uSurface, at));
  };
  const mixed = (): void => {
    const index = noise(uv.mul(0.37)).mul(8).toVar();
    const cell = floor(index).toVar();
    const offset = (k: Node): Node => sin(vec2(3, 7).mul(k));
    const [a, b] = [uv.add(offset(cell)).toVar(), uv.add(offset(cell.add(1))).toVar()];
    const blend = smoothstep(0.2, 0.8, fract(index)).toVar();
    // La que más pesa siempre; la otra, solo donde de verdad se mezclan (cada lectura son dos texturas inclinadas).
    const later = blend.greaterThan(0.5).toVar();
    take(select(later, b, a));
    const share = min(blend, blend.oneMinus()).toVar();
    If(share.greaterThan(0), () => {
      const other = select(later, a, b).toVar();
      color.assign(mix(color, read(uColor, other), share));
      surface.assign(mix(surface, read(uSurface, other), share));
    });
  };
  if (spread === true) mixed();
  else if (spread === undefined) If(about.w.lessThan(0), mixed).Else(() => take(uv));
  // Sin asignar, por lo mismo.
  const settled = mix(vec4(...FLAT.map((v) => v / 255)), surface, uRelief).toVar();
  return {
    tint: color.rgb.div(about.rgb),
    shade: dot(color.rgb, luma).div(dot(about.rgb, luma)),
    albedo: color.rgb,
    height: color.a,
    slope: settled.xy.mul(2).sub(1),
    roughness: settled.z,
    occlusion: settled.w,
  };
}

/** Normal en el mundo con la inclinación del material sobre una cara de ejes `along` y `up`. */
export const bumped = (normal: Node, along: Node, up: Node, slope: Node, strength: number | Node = 1): Node =>
  normal.add(along.mul(slope.x).add(up.mul(slope.y)).mul(strength)).normalize();

