import * as THREE from 'three/webgpu';
import { Batch } from './monumentParts';

/** Un bronce ya hecho (pipeline/sculpture/build_psa_bronzes.ts) y dónde va: pie en `at` a la altura `y` del mundo, mirando a `face` (dirección en planta). */
export interface Bronze {
  id: string;
  name: string;
  at: number[];
  y: number;
  face: number[];
  /** Radio que ataja al caminar (m). */
  solid: number;
  source: string;
}

export interface BronzeSet {
  file: string;
  finish: string;
  color: string;
  /** Hasta dónde se ven (m). */
  near: number;
  figures: Bronze[];
}

interface Header {
  figures: { id: string; min: number[]; max: number[]; vertices: number; position: number; normal: number; index: number; count: number }[];
}

/** Baja las figuras y las junta en una malla, cada una en su lugar. */
export async function bronzeMesh(set: BronzeSet, material: THREE.Material, color: THREE.Color): Promise<THREE.Mesh> {
  const response = await fetch(new URL(set.file, document.baseURI).href);
  if (!response.ok) throw new Error(`${set.file}: ${response.status}`);
  const data = await response.arrayBuffer();
  const first = 4 + new DataView(data).getUint32(0, true);
  const { figures } = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, first - 4))) as Header;
  const batch = new Batch();
  for (const spot of set.figures) {
    const f = figures.find((x) => x.id === spot.id);
    if (!f) throw new Error(`${set.file}: no trae "${spot.id}"`);
    const packed = new Uint16Array(data, first + f.position, f.vertices * 4);
    const normal = new Int8Array(data, first + f.normal, f.vertices * 4);
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(f.vertices * 3);
    const n = new Float32Array(f.vertices * 3);
    for (let v = 0; v < f.vertices; v++) {
      for (let c = 0; c < 3; c++) {
        p[v * 3 + c] = f.min[c] + (packed[v * 4 + c] / 65535) * (f.max[c] - f.min[c]);
        n[v * 3 + c] = normal[v * 4 + c] / 127;
      }
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(data, first + f.index, f.count), 1));
    const place = new THREE.Matrix4().makeRotationY(-Math.atan2(spot.face[1], spot.face[0])).setPosition(spot.at[0], spot.y, spot.at[1]);
    // La sombra que se hace a sí misma viene por vértice, en el mismo orden.
    let v = 0;
    batch.geometry(g, place, color, { ao: () => packed[v++ * 4 + 3] / 65535 });
  }
  const mesh = new THREE.Mesh(batch.build(), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
