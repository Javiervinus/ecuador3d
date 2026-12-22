import * as THREE from 'three/webgpu';
import file from '../../config/statues.json';
import { sendOnce, sendTextureOnce } from '../render/sendOnce';
import { BronzeMaterial } from '../render/shading/bronze';
import { loadTextures } from '../render/textureFiles';
import type { Uploads } from '../render/uploads';

interface Level {
  vertices: number;
  indices: number;
  position: number;
  normal: number;
  uv: number;
  index: number;
}
interface Header {
  min: number[];
  max: number[];
  levels: Level[];
}

/** Los bronces de un monumento, de cerca y de lejos, en su marco (config/statues.json). */
export interface Bronzes {
  near: THREE.Mesh;
  far: THREE.Mesh;
  /** Hasta dónde se ven los de cerca (m). */
  distance: number;
}

/** Baja los bronces ya hechos (pipeline/build_statues.ts): se suben tal cual, sin armar nada. */
export async function loadBronzes(uploads: Uploads): Promise<Bronzes> {
  const { files, look } = file;
  const response = await fetch(new URL(files.mesh, document.baseURI).href);
  if (!response.ok) throw new Error(`${files.mesh}: ${response.status}`);
  const data = await response.arrayBuffer();
  const first = 4 + new DataView(data).getUint32(0, true);
  const { min, max, levels } = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, first - 4))) as Header;
  const size = max.map((v, k) => v - min[k]);
  const relief = await loadTextures(files.relief, async (texture) => {
    texture.anisotropy = look.anisotropy;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    sendTextureOnce(texture);
    await uploads.textures([texture]);
    return texture;
  });
  const material = new BronzeMaterial(relief, min, size);
  const [near, far] = levels.map((level, k) => {
    const g = new THREE.BufferGeometry();
    // La posición va dos veces por el mismo búfer: su cuarto valor dice qué pieza es (render/shading/bronze.ts).
    const position = new THREE.BufferAttribute(new Uint16Array(data, first + level.position, level.vertices * 4), 4, true);
    g.setAttribute('position', position);
    g.setAttribute('aPlace', position);
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(data, first + level.normal, level.vertices * 4), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array(data, first + level.uv, level.vertices * 2), 2, true));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(data, first + level.index, level.indices), 1));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    sendOnce(g);
    const mesh = new THREE.Mesh(g, material as unknown as THREE.Material);
    mesh.name = `bronzes-${k ? 'far' : 'near'}`;
    mesh.position.fromArray(min);
    mesh.scale.fromArray(size);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  });
  return { near, far, distance: look.near };
}
