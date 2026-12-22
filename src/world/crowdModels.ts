import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { interleaveAttributes, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GameConfig } from '../core/types';
import { InstancedMesh } from '../render/instancing';
import { CrowdMaterial, PART_BODY, PART_EYES, PART_HAIR, ROWS_PER_JOINT } from '../render/shading/crowd';

type PedestriansConfig = GameConfig['pedestrians'];
export type CrowdBodyConfig = PedestriansConfig['bodies'][number];

/** Atributos por persona que lee el shader (los escribe Pedestrians en cada cuadro): */
export const CROWD_ATTRIBUTES = [
  /** fila de la animación, fila de la que se viene y cuánto queda de ella (la mezcla al cambiar de clip) */
  'aAnim',
  /** color de la parte de arriba y hasta dónde llegan las mangas (|x| en la pose de reposo) */
  'aTop',
  /** color del pantalón y dónde termina abajo (y en la pose de reposo) */
  'aBottom',
  /** color de los zapatos y hasta dónde suben */
  'aFeet',
  /** color del pelo y tono de piel (factor sobre la textura) */
  'aHead',
] as const;
export type CrowdAttribute = (typeof CROWD_ATTRIBUTES)[number];

/** Clip horneado en la textura de huesos: filas [start, start + frames), una por cuadro. */
export interface BakedClip {
  start: number;
  frames: number;
  duration: number;
  /** m/s a los que el clip va a ritmo normal con el modelo a escala 1 (0: en el lugar). */
  stride: number;
}

/** Un tipo de peatón listo para dibujar: su cuerpo con cada peinado y nivel de detalle. */
export interface CrowdBody {
  cfg: CrowdBodyConfig;
  /** meshes[peinado][nivel de detalle], con sus atributos por persona en attributes[peinado][nivel]. */
  meshes: InstancedMesh[][];
  attributes: Record<CrowdAttribute, THREE.InstancedBufferAttribute>[][];
  clips: Map<string, BakedClip>;
  /** Estatura del modelo (m, de los pies a la coronilla, sin peinado). */
  height: number;
  /** Giro (rad, alrededor de y) que deja al modelo mirando hacia +x. */
  yaw: number;
}

/** Copia de un atributo en floats sin normalizar (así se pueden unir piezas de tipos distintos). */
function floatAttribute(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const n = a.count;
  const size = a.itemSize;
  const out = new Float32Array(n * size);
  const get = [a.getX, a.getY, a.getZ, a.getW];
  for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) out[i * size + c] = get[c].call(a, i);
  return new THREE.BufferAttribute(out, size);
}

/** Una malla del modelo como pieza de un peatón: sus atributos de piel en el espacio del modelo. */
function piece(mesh: THREE.SkinnedMesh, part: number): THREE.BufferGeometry {
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
    const a = src.getAttribute(name);
    if (!a) throw new Error(`La malla ${mesh.name} de los peatones no tiene "${name}"`);
    g.setAttribute(name, floatAttribute(a));
  }
  if (src.index) g.setIndex(src.index.clone());
  // Las posiciones de reposo, en el espacio en que se hornearon los huesos.
  g.applyMatrix4(mesh.bindMatrix);
  g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(part), 1));
  return g;
}

/** Junta los atributos de los vértices en un búfer: WebGPU admite 8 por malla y cada persona ya usa 6. */
function packVertices(geometry: THREE.BufferGeometry): void {
  const names = Object.keys(geometry.attributes);
  const packed = interleaveAttributes(names.map((name) => geometry.attributes[name] as THREE.BufferAttribute)) as unknown as
    | THREE.InterleavedBufferAttribute[]
    | null;
  if (!packed) throw new Error('No se pudieron juntar los atributos de los peatones');
  names.forEach((name, k) => geometry.setAttribute(name, packed[k]));
}

/**
 * Hornea los clips en una textura de floats: por cuadro, una fila con la matriz de cada hueso
 * ya lista para el shader (hueso · inversa de enlace, llevada al espacio del modelo). Para los
 * clips de caminar mide además su velocidad de zancada: la del pie apoyado (el más bajo), que
 * se mueve hacia atrás respecto del cuerpo justo a la velocidad a la que hay que avanzar para
 * que no patine; y de ahí sale hacia dónde mira el modelo.
 */
function bake(
  root: THREE.Object3D,
  body: THREE.SkinnedMesh,
  animations: THREE.AnimationClip[],
  wanted: { clip: string; walk: boolean }[],
  anim: PedestriansConfig['animation'],
): { texture: THREE.DataTexture; clips: Map<string, BakedClip>; forward: THREE.Vector2 } {
  const skeleton = body.skeleton;
  const joints = skeleton.bones.length;
  const width = joints * ROWS_PER_JOINT;
  const plans = wanted.map((w) => {
    const clip = animations.find((a) => a.name === w.clip);
    if (!clip) throw new Error(`El modelo de peatones no trae la animación "${w.clip}"`);
    return { ...w, clip, frames: Math.max(1, Math.round(clip.duration * anim.fps)) };
  });
  const rows = plans.reduce((sum, p) => sum + p.frames, 0);
  const data = new Float32Array(width * rows * 4);
  const feet = anim.feet.map((name) => {
    const bone = skeleton.getBoneByName(name);
    if (!bone) throw new Error(`El esqueleto de los peatones no tiene el hueso "${name}"`);
    return bone;
  });
  root.updateMatrixWorld(true);
  const toModel = new THREE.Matrix4().multiplyMatrices(body.matrixWorld, body.bindMatrixInverse);
  const mixer = new THREE.AnimationMixer(root);
  const clips = new Map<string, BakedClip>();
  const forward = new THREE.Vector2();
  const m = new THREE.Matrix4();
  const foot = new THREE.Vector3();
  let row = 0;
  for (const plan of plans) {
    const action = mixer.clipAction(plan.clip);
    action.reset().play();
    const track: THREE.Vector3[][] = feet.map(() => []);
    for (let f = 0; f < plan.frames; f++) {
      mixer.setTime((f * plan.clip.duration) / plan.frames);
      root.updateMatrixWorld(true);
      skeleton.update();
      const matrices = skeleton.boneMatrices;
      if (!matrices) throw new Error('El esqueleto de los peatones no tiene matrices');
      for (let j = 0; j < joints; j++) {
        m.fromArray(matrices, j * 16).premultiply(toModel);
        const e = m.elements;
        const o = ((row + f) * width + j * ROWS_PER_JOINT) * 4;
        for (let r = 0; r < ROWS_PER_JOINT; r++) {
          data[o + r * 4] = e[r];
          data[o + r * 4 + 1] = e[4 + r];
          data[o + r * 4 + 2] = e[8 + r];
          data[o + r * 4 + 3] = e[12 + r];
        }
      }
      feet.forEach((bone, k) => track[k].push(foot.setFromMatrixPosition(bone.matrixWorld).clone()));
    }
    action.stop();
    let stride = 0;
    if (plan.walk) {
      // Velocidad del pie apoyado en cada cuadro (el más bajo de los dos, si sigue siéndolo en el siguiente).
      const dt = plan.clip.duration / plan.frames;
      const speeds: number[] = [];
      const sum = new THREE.Vector2();
      for (let f = 0; f < plan.frames; f++) {
        const next = (f + 1) % plan.frames;
        let low = 0;
        for (let k = 1; k < track.length; k++) if (track[k][f].y < track[low][f].y) low = k;
        if (track.some((t, k) => k !== low && t[next].y < track[low][next].y)) continue;
        const vx = (track[low][next].x - track[low][f].x) / dt;
        const vz = (track[low][next].z - track[low][f].z) / dt;
        sum.x -= vx;
        sum.y -= vz;
        speeds.push(Math.hypot(vx, vz));
      }
      speeds.sort((a, b) => a - b);
      stride = speeds.length ? speeds[speeds.length >> 1] : 0;
      if (sum.lengthSq() > 0) forward.add(sum.normalize());
    }
    clips.set(plan.clip.name, { start: row, frames: plan.frames, duration: plan.clip.duration, stride });
    row += plan.frames;
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  if (forward.lengthSq() === 0) throw new Error('No se pudo medir hacia dónde caminan los peatones (¿faltan clips de caminar?)');
  forward.normalize();

  const texture = new THREE.DataTexture(data, width, rows, THREE.RGBAFormat, THREE.FloatType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, clips, forward };
}

/** Textura de la primera malla del modelo con ese nombre (la de su material). */
function textureOf(mesh: THREE.SkinnedMesh): THREE.Texture {
  const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
  if (!material.map) throw new Error(`La malla ${mesh.name} de los peatones no tiene textura`);
  return material.map;
}

/**
 * Carga un tipo de peatón (config/assets.json → crowd, armado por el paso `assets` con sus
 * peinados y niveles de detalle) y arma una malla instanciada por peinado y nivel de detalle,
 * con capacidad para `capacity` personas cada una.
 */
export async function loadCrowdBody(
  url: string,
  bodyCfg: CrowdBodyConfig,
  cfg: PedestriansConfig,
  capacity: number,
): Promise<CrowdBody> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const byName = new Map<string, THREE.SkinnedMesh>();
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) byName.set(o.name, o as THREE.SkinnedMesh);
  });
  const find = (name: string, lod: number): THREE.SkinnedMesh => {
    const key = lod ? `${name}_LOD${lod}` : name;
    const mesh = byName.get(key);
    if (!mesh) throw new Error(`${url} no tiene la malla "${key}" (config/game.json → pedestrians.bodies)`);
    return mesh;
  };
  const body = find(bodyCfg.body, 0);

  const a = cfg.animation;
  const wanted = [
    ...a.walk.map((c) => ({ clip: c.clip, walk: true })),
    ...[...a.idle, ...a.talk].map((c) => ({ clip: c.clip, walk: false })),
  ].filter((w, i, all) => all.findIndex((o) => o.clip === w.clip) === i);
  const baked = bake(root, body, gltf.animations, wanted, a);
  body.geometry.computeBoundingBox();
  const box = body.geometry.boundingBox!.clone().applyMatrix4(body.bindMatrix);
  const height = box.max.y - box.min.y;

  const material = new CrowdMaterial(bodyCfg.outfit, cfg.look, {
    bones: baked.texture,
    skin: textureOf(body),
    hair: textureOf(find(bodyCfg.hair[0].node, 0)),
    eyes: textureOf(find(bodyCfg.eyes, 0)),
  });

  const levels = cfg.lod.distances.length + 1;
  const meshes: InstancedMesh[][] = [];
  const attributes: Record<CrowdAttribute, THREE.InstancedBufferAttribute>[][] = [];
  for (const hair of bodyCfg.hair) {
    const row: InstancedMesh[] = [];
    const rowAttributes: Record<CrowdAttribute, THREE.InstancedBufferAttribute>[] = [];
    for (let lod = 0; lod < levels; lod++) {
      // De lejos sobran los ojos; más lejos, también las cejas.
      const parts = [piece(find(bodyCfg.body, lod), PART_BODY), piece(find(hair.node, lod), PART_HAIR)];
      if (lod < levels - 1) parts.push(piece(find(bodyCfg.eyebrows, lod), PART_HAIR));
      if (lod === 0) parts.push(piece(find(bodyCfg.eyes, lod), PART_EYES));
      const geometry = mergeGeometries(parts);
      if (!geometry) throw new Error(`No se pudo armar el peatón ${bodyCfg.model} con ${hair.node}`);
      for (const p of parts) p.dispose();
      packVertices(geometry);
      const attrs = {} as Record<CrowdAttribute, THREE.InstancedBufferAttribute>;
      for (const name of CROWD_ATTRIBUTES) {
        const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
        geometry.setAttribute(name, attr);
        attrs[name] = attr;
      }
      const mesh = new InstancedMesh(geometry, material, capacity);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.castShadow = lod <= cfg.lod.shadows;
      mesh.receiveShadow = true;
      mesh.name = `pedestrians-${bodyCfg.model}-${hair.node}-${lod}`;
      row.push(mesh);
      rowAttributes.push(attrs);
    }
    meshes.push(row);
    attributes.push(rowAttributes);
  }
  // Las mallas originales ya no se usan (sus texturas sí: las comparte el material).
  for (const mesh of byName.values()) mesh.geometry.dispose();

  return {
    cfg: bodyCfg,
    meshes,
    attributes,
    clips: baked.clips,
    height,
    yaw: Math.atan2(baked.forward.y, baked.forward.x),
  };
}
