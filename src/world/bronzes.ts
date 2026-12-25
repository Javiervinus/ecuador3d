import * as THREE from 'three/webgpu';
import { files, look } from '../../config/rotonda.json';
import { sendOnce, sendTextureOnce } from '../render/three/sendOnce';
import { BronzeMaterial } from '../render/shading/bronze';
import { loadTextures } from '../render/textureFiles';
import { tsl } from '../render/tsl';
import type { Uploads } from '../render/uploads';

interface Level {
  vertices: number;
  position: number;
  normal: number;
  pair: number;
  solid: { offset: number; count: number };
  thin: { offset: number; count: number };
}
interface Header {
  min: number[];
  max: number[];
  palette: string[];
  levels: Level[];
}

/** Un monumento ya hecho, de cerca y de lejos, en su marco (config/rotonda.json). */
export interface Bronzes {
  near: THREE.Group;
  far: THREE.Group;
  /** Hasta dónde se ve el de cerca (m). */
  distance: number;
}

/** Baja el Hemiciclo de La Rotonda (pipeline/sculpture/build_rotonda.ts): se sube tal cual, sin armar nada. */
export async function loadBronzes(uploads: Uploads): Promise<Bronzes> {
  const response = await fetch(new URL(files.mesh, document.baseURI).href);
  if (!response.ok) throw new Error(`${files.mesh}: ${response.status}`);
  const data = await response.arrayBuffer();
  const first = 4 + new DataView(data).getUint32(0, true);
  const { min, max, palette, levels } = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, first - 4))) as Header;
  const size = max.map((v, k) => v - min[k]);
  const relief = await loadTextures(files.relief, async (texture) => {
    texture.anisotropy = look.anisotropy;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    sendTextureOnce(texture);
    await uploads.textures([texture]);
    return texture;
  });
  const colors = tsl.uniformArray(palette.map((c) => new THREE.Color(c)), 'color');
  const [solid, thin] = [false, true].map((both) => new BronzeMaterial(relief, colors, { min, size }, both) as unknown as THREE.Material);
  const [near, far] = levels.map((level, k) => {
    // La posición va dos veces por el mismo búfer: su cuarto valor dice qué pieza es (render/shading/bronze.ts).
    const position = new THREE.BufferAttribute(new Uint16Array(data, first + level.position, level.vertices * 4), 4, true);
    const normal = new THREE.BufferAttribute(new Int8Array(data, first + level.normal, level.vertices * 4), 4, true);
    const pair = new THREE.BufferAttribute(new Uint16Array(data, first + level.pair, level.vertices * 2), 2, true);
    const group = new THREE.Group();
    group.name = `rotonda-${k ? 'far' : 'near'}`;
    group.position.fromArray(min);
    group.scale.fromArray(size);
    for (const [part, material] of [[level.solid, solid], [level.thin, thin]] as const) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', position);
      g.setAttribute('aPiece', position);
      g.setAttribute('normal', normal);
      g.setAttribute('uv', pair);
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(data, first + part.offset, part.count), 1));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      sendOnce(g);
      const mesh = new THREE.Mesh(g, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  });
  return { near, far, distance: look.near };
}
