import * as THREE from 'three/webgpu';
import config from '../../config/materials.json';
import { sendTextureOnce } from './sendOnce';
import { loadTextures } from './textureFiles';
import { type Node, sharedTexture, tsl } from './tsl';

/**
 * Materiales con relieve (asfalto, enlucido, bloque, teja…): dos arreglos de texturas comunes a todo lo
 * que se dibuja, una capa por material (config/materials.json, los arma pipeline/build_materials.ts).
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

const uColor = sharedTexture(placeholder(({ mean }) => {
  const [r, g, b] = new THREE.Color(mean[0], mean[1], mean[2]).convertLinearToSRGB().toArray();
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), 128];
}, THREE.SRGBColorSpace));
const uSurface = sharedTexture(placeholder(() => [128, 128, 200, 255], THREE.NoColorSpace));

/** El color ya está a su tamaño: el de media resolución no lo reemplaza, aunque llegue después. */
let sharp = false;

/**
 * Baja los arreglos y los pone en todos los materiales. Primero el color a media resolución, que pesa la octava
 * parte que los dos grandes: al entrar, el suelo ya tiene dibujo. Los grandes se piden apenas ese terminó de bajar.
 * No se destruye al llegar el grande: lo que está fuera de vista todavía lo tiene en la mano.
 */
export async function loadMaterials(renderer: THREE.WebGPURenderer): Promise<void> {
  const { first, color, surface } = config.files;
  const put = (target: { value: THREE.Texture }, file: string, arrived?: () => void): Promise<void> =>
    loadTextures(
      file,
      (texture) => {
        if (file === first && sharp) return texture.dispose();
        prepare(texture);
        sendTextureOnce(texture);
        renderer.initTexture(texture);
        target.value = texture;
        sharp ||= file === color;
      },
      arrived,
    );
  if (first !== color && !sharp) {
    await new Promise<void>((next) => {
      put(uColor, first, next)
        .catch((err: unknown) => console.warn('Materiales a media resolución:', err))
        .finally(next);
    });
  }
  await Promise.all([put(uColor, color), put(uSurface, surface)]);
}

export interface MaterialSample {
  /** Albedo dividido por el color medio de la capa: multiplica al color pedido sin cambiarlo. */
  tint: Node;
  albedo: Node;
  height: Node;
  /** Inclinación de la superficie a lo largo de u y de v. */
  slope: Node;
  roughness: Node;
  occlusion: Node;
}

const { Fn, If, abs, dFdx, dFdy, floor, fract, int, mix, sin, smoothstep, vec2, vec4 } = tsl;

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
  const [gx, gy] = [dx.mul(scale).toVar(), dy.mul(scale).toVar()];
  const read = (map: Node, at: Node): Node => map.sample(at).depth(id).grad(gx, gy);
  const color = vec4(read(uColor, uv)).toVar();
  const surface = vec4(read(uSurface, uv)).toVar();
  const mixed = (): void => {
    const index = noise(uv.mul(0.37)).mul(8).toVar();
    const cell = floor(index).toVar();
    const offset = (k: Node): Node => sin(vec2(3, 7).mul(k));
    const [a, b] = [uv.add(offset(cell)).toVar(), uv.add(offset(cell.add(1))).toVar()];
    const blend = smoothstep(0.2, 0.8, fract(index)).toVar();
    color.assign(mix(read(uColor, a), read(uColor, b), blend));
    surface.assign(mix(read(uSurface, a), read(uSurface, b), blend));
  };
  if (spread === true) mixed();
  else if (spread === undefined) If(about.w.lessThan(0), mixed);
  return {
    tint: color.rgb.div(about.rgb),
    albedo: color.rgb,
    height: color.a,
    slope: surface.xy.mul(2).sub(1),
    roughness: surface.z,
    occlusion: surface.w,
  };
}

/** Normal en el mundo con la inclinación del material sobre una cara de ejes `along` y `up`. */
export const bumped = (normal: Node, along: Node, up: Node, slope: Node, strength: number | Node = 1): Node =>
  normal.add(along.mul(slope.x).add(up.mul(slope.y)).mul(strength)).normalize();

