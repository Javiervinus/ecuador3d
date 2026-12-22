import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as THREE from 'three/webgpu';
import config from '../../config/people.json';
import { InstancedMesh } from '../render/instancing';
import { DATA_WIDTH_BITS, PEOPLE_ATTRIBUTES, type PeopleAttribute, PeopleMaterial } from '../render/shading/people';
import { sendTextureOnce } from '../render/sendOnce';
import { loadTextures } from '../render/textureFiles';
import type { Uploads } from '../render/uploads';
import { createContactMaterial } from '../vehicles/fleetMaterial';

/** Clip horneado: columnas [start, start + frames) de la textura de huesos. */
export interface PeopleClip {
  name: string;
  start: number;
  frames: number;
  duration: number;
  /** m/s a los que avanza a ritmo normal con el modelo a escala 1 (0: en el lugar). */
  stride: number;
}

/** Lo que arma pipeline/build_people.ts junto a los datos. */
interface Manifest {
  box: { min: number[]; size: number };
  vertices: { count: number; bytes: number };
  corners: { count: number; bytes: number };
  bones: { frames: number; rows: number };
  skeletons: { clips: PeopleClip[] }[];
  people: {
    id: string;
    skeleton: number;
    layer: number;
    height: number;
    /** Luminosidad media de la tela de arriba y de abajo (0: no se tiñe). */
    means: { top: number; bottom: number };
    levels: { start: number; count: number }[];
  }[];
}

export type CharacterConfig = (typeof config.characters)[number] & { hours?: number[]; slow?: boolean };

/** Una de las personas del archivo, con su ficha de la config. */
export interface Character {
  cfg: CharacterConfig;
  data: Manifest['people'][number];
  clips: Map<string, PeopleClip>;
}

/** Cómo se ve alguien en este cuadro. */
export interface Figure {
  character: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  scale: number;
  girth: number;
  /** Colores de la ropa, tono de piel y color de lo que carga: aTop y aBottom. */
  look: Float32Array;
  frame: number;
  other: number;
  blend: number;
  /** Qué lleva consigo (PROPS). */
  prop: number;
  /** Cuánto se ve (0..1): aparece de a poco. */
  shown: number;
}

/** Lo que alguien puede llevar: un teléfono en la mano (mirándolo o hablando), su carrito de ventas al lado, una mochila o una funda de compras. */
export const PROPS = { none: 0, phone_text: 1, phone_talk: 2, cart: 3, backpack: 4, bag: 5 } as const;

/** El modelo mira hacia +z; el rumbo cero, hacia +x. */
const YAW = Math.PI / 2;
const LEVELS = config.levels.length;
/** El nivel que da la sombra de todos los cercanos. */
const SHADOW_LEVEL = 2;

interface Batch {
  mesh: InstancedMesh;
  attributes: Record<PeopleAttribute, THREE.InstancedBufferAttribute>;
}

function dataTexture(texels: number, fill: (bytes: Uint8Array) => void): THREE.DataTexture {
  const width = 1 << DATA_WIDTH_BITS;
  const height = Math.ceil(texels / width);
  const data = new Uint32Array(width * height * 4);
  fill(new Uint8Array(data.buffer));
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.needsUpdate = true;
  sendTextureOnce(texture);
  return texture;
}

/** Los colores pesan casi todo: suben de a pocas capas. */
async function sendColors(renderer: THREE.WebGPURenderer, uploads: Uploads, color: THREE.CompressedArrayTexture): Promise<THREE.CompressedArrayTexture> {
  const { anisotropy, layersPerUpload } = config.draw;
  color.anisotropy = anisotropy;
  color.minFilter = THREE.LinearMipmapLinearFilter;
  color.magFilter = THREE.LinearFilter;
  const { depth } = color.image;
  // Sin un formato comprimido que sirva llegan como RGBA, y así three.js solo las sube enteras.
  const step = (color.format as number) === THREE.RGBAFormat ? depth : layersPerUpload;
  for (let layer = 0; layer < depth; layer += step) {
    await uploads.run(() => {
      if (step < depth) for (let k = layer; k < Math.min(depth, layer + step); k++) color.addLayerUpdate(k);
      if (layer + step >= depth) sendTextureOnce(color);
      color.needsUpdate = true;
      renderer.initTexture(color);
    });
  }
  return color;
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`No se pudo cargar ${url} (${response.status})`);
  return response;
}

/**
 * Las personas que se dibujan (config/people.json; las arma pipeline/build_people.ts): una malla
 * instanciada por nivel de detalle para todas, sus sombras con el nivel simple y una mancha de contacto
 * bajo los pies. Cuesta los mismos dibujos con una persona que con doscientas.
 */
export class People {
  readonly group = new THREE.Group();
  readonly characters: Character[];
  private readonly batches: Batch[];
  private readonly patches: InstancedMesh;
  private readonly shadowOnly: Figure[] = [];

  private constructor(manifest: Manifest, material: THREE.Material, capacity: number) {
    this.characters = manifest.people.map((data) => {
      const cfg = config.characters.find((c) => c.id === data.id);
      if (!cfg) throw new Error(`config/people.json no tiene a "${data.id}": falta correr npm run people`);
      return { cfg, data, clips: new Map(manifest.skeletons[data.skeleton].clips.map((clip) => [clip.name, clip])) };
    });
    this.batches = Array.from({ length: LEVELS }, (_, level) => {
      const corners = Math.max(...manifest.people.map((p) => p.levels[level].count));
      const geometry = new THREE.BufferGeometry();
      const index = new Float32Array(corners * 3);
      for (let k = 0; k < corners; k++) index[k * 3] = k;
      const position = new THREE.BufferAttribute(index, 3);
      geometry.setAttribute('position', position);
      // three.js pide normales; las de verdad salen de la textura de vértices.
      geometry.setAttribute('normal', position);
      const attributes = {} as Batch['attributes'];
      for (const name of PEOPLE_ATTRIBUTES) {
        attributes[name] = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        geometry.setAttribute(name, attributes[name]);
      }
      const mesh = new InstancedMesh(geometry, material, capacity);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = level === SHADOW_LEVEL;
      mesh.receiveShadow = level < LEVELS - 1;
      mesh.name = `people-${config.levels[level].name}`;
      this.group.add(mesh);
      return { mesh, attributes };
    });
    this.castTogether();
    const { contact } = config.draw;
    this.patches = new InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), createContactMaterial(contact, 'people-contact'), capacity);
    this.patches.count = 0;
    this.patches.frustumCulled = false;
    this.patches.renderOrder = -1;
    this.patches.name = 'people-contact';
    this.group.add(this.patches);
    this.group.name = 'pedestrians';
  }

  /** Baja los datos y los sube por partes: la ciudad sigue andando mientras tanto. */
  static async load(renderer: THREE.WebGPURenderer, uploads: Uploads, base: string, capacity: number): Promise<People> {
    const url = (file: string): string => new URL(file, base).href;
    const [manifest, mesh, frames] = await Promise.all([
      download(url(config.files.manifest)).then((r) => r.json() as Promise<Manifest>),
      download(url(config.files.mesh)).then((r) => r.arrayBuffer()),
      download(url(config.files.bones)).then((r) => r.arrayBuffer()),
      MeshoptDecoder.ready,
    ]);
    const vertices = await uploads.run(() => {
      const { count, bytes } = manifest.vertices;
      return dataTexture(count * 2, (out) => MeshoptDecoder.decodeVertexBuffer(out.subarray(0, count * 32), count, 32, new Uint8Array(mesh, 0, bytes)));
    });
    const corners = await uploads.run(() => {
      const { count, bytes } = manifest.corners;
      return dataTexture(Math.ceil(count / 4), (out) => MeshoptDecoder.decodeIndexBuffer(out.subarray(0, count * 4), count, 4, new Uint8Array(mesh, manifest.vertices.bytes, bytes)));
    });
    const bones = await uploads.run(() => {
      const { frames: width, rows } = manifest.bones;
      const out = new Uint16Array(width * rows * 4);
      MeshoptDecoder.decodeVertexBuffer(new Uint8Array(out.buffer), width * rows, 8, new Uint8Array(frames));
      const texture = new THREE.DataTexture(out, width, rows, THREE.RGBAFormat, THREE.HalfFloatType);
      texture.needsUpdate = true;
      sendTextureOnce(texture);
      return texture;
    });
    await uploads.textures([vertices, corners, bones]);
    const color = await loadTextures(config.files.color, (texture) => sendColors(renderer, uploads, texture));
    return new People(manifest, new PeopleMaterial({ vertices, corners, bones, color }, manifest.box), capacity);
  }

  /** Clip de esa persona por su nombre. */
  clip(character: number, name: string): PeopleClip {
    const clip = this.characters[character].clips.get(name);
    if (!clip) throw new Error(`${this.characters[character].cfg.id} no tiene la animación "${name}"`);
    return clip;
  }

  begin(): void {
    for (const { mesh } of this.batches) mesh.count = 0;
    this.patches.count = 0;
    this.shadowOnly.length = 0;
  }

  /** Dibuja a alguien a `distance` m de la cámara. */
  add(figure: Figure, distance: number): void {
    const { distances, band, contact } = config.draw;
    let level = 0;
    while (level < distances.length && distance > distances[level] + band / 2) level++;
    // Cerca de un cambio de nivel se dibujan los dos, tramados y complementarios.
    const edge = distances[level];
    const next = edge !== undefined ? (distance - edge) / band + 0.5 : 0;
    if (next > 0) {
      this.write(level, figure, figure.shown * (1 - next));
      this.write(level + 1, figure, next - 1);
    } else this.write(level, figure, figure.shown);
    if (level < SHADOW_LEVEL && !(level === SHADOW_LEVEL - 1 && next > 0)) this.shadowOnly.push(figure);

    if (distance > contact.far) return;
    const slot = this.patches.count++;
    _quat.setFromAxisAngle(_up, figure.heading);
    _scale.set(contact.size[0] * figure.scale * figure.shown, 1, contact.size[1] * figure.scale * figure.shown);
    this.patches.setMatrixAt(slot, _m.compose(_pos.set(figure.x, figure.y + contact.lift, figure.z), _quat, _scale));
  }

  private write(level: number, figure: Figure, share: number): void {
    const { mesh, attributes } = this.batches[level];
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const slot = mesh.count++;
    const person = this.characters[figure.character].data;
    const source = person.levels[level];
    _quat.setFromAxisAngle(_up, YAW + figure.heading);
    _scale.set(figure.scale * figure.girth, figure.scale, figure.scale * figure.girth);
    mesh.setMatrixAt(slot, _m.compose(_pos.set(figure.x, figure.y, figure.z), _quat, _scale));
    const at = slot * 4;
    const pose = attributes.aPose.array as Float32Array;
    pose[at] = figure.frame;
    pose[at + 1] = figure.other;
    pose[at + 2] = figure.blend;
    pose[at + 3] = share;
    const from = attributes.aSource.array as Float32Array;
    from[at] = source.start;
    from[at + 1] = source.count;
    from[at + 2] = person.layer;
    from[at + 3] = figure.prop;
    const [top, bottom] = [attributes.aTop.array as Float32Array, attributes.aBottom.array as Float32Array];
    for (let c = 0; c < 4; c++) {
      top[at + c] = figure.look[c];
      bottom[at + c] = figure.look[c + 4];
    }
  }

  commit(): void {
    const simple = this.batches[SHADOW_LEVEL];
    const shown = simple.mesh.count;
    for (const figure of this.shadowOnly) this.write(SHADOW_LEVEL, figure, 1);
    this.casting = simple.mesh.count;
    this.batches.forEach(({ mesh, attributes }) => {
      if (mesh.count) {
        touch(mesh.instanceMatrix, mesh.count);
        for (const attribute of Object.values(attributes)) touch(attribute, mesh.count);
      }
    });
    simple.mesh.count = shown;
    for (const { mesh } of this.batches) mesh.visible = mesh.count > 0;
    simple.mesh.visible = this.casting > 0;
    this.patches.visible = this.patches.count > 0;
    if (this.patches.count) touch(this.patches.instanceMatrix, this.patches.count);
  }

  /** Cuántos dan sombra: los que se dibujan en el nivel simple y, a continuación, los más cercanos. */
  private casting = 0;

  private castTogether(): void {
    const { mesh } = this.batches[SHADOW_LEVEL];
    let shown = 0;
    mesh.onBeforeShadow = () => {
      shown = mesh.count;
      mesh.count = this.casting;
    };
    mesh.onAfterShadow = () => {
      mesh.count = shown;
    };
  }

  /** Corre `compile` con todas las mallas a la vista (sin gente están escondidas). */
  warm<T>(compile: (group: THREE.Group) => T): T {
    for (const { mesh } of this.batches) mesh.visible = true;
    this.patches.visible = true;
    return compile(this.group);
  }
}

function touch(attribute: THREE.InstancedBufferAttribute, count: number): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _m = new THREE.Matrix4();
