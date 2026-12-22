import type * as THREE from 'three/webgpu';
import type { OutfitConfig } from '../core/types';
import { OutfitMaterial } from '../render/shading/outfit';

/**
 * Ropa procedural sobre un cuerpo base (que viene en ropa interior): cada prenda es una
 * franja de la pose de reposo (T) del modelo — suela, zapatillas, pantalón, camiseta con
 * mangas y cuello — que el shader pinta encima de la piel. En el shader de vértices la tela
 * se separa del cuerpo a lo largo de la normal (holgura), así no parece pintada y los bordes
 * quedan como dobladillos. Como todo se decide con la posición de reposo, la ropa se mueve
 * pegada al esqueleto. Sin texturas ni mallas extra: nada que descargar y casi nada por píxel.
 */
export function applyOutfit(root: THREE.Object3D, cfg: OutfitConfig): void {
  if (!cfg.pieces.length) return;
  const dressed = new Map<THREE.Material, OutfitMaterial>();
  const dress = (m: THREE.Material): THREE.Material => {
    if (m.name !== cfg.material) return m;
    let material = dressed.get(m);
    if (!material) dressed.set(m, (material = new OutfitMaterial(m as THREE.MeshStandardMaterial, cfg)));
    return material as unknown as THREE.Material;
  };
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) mesh.material = Array.isArray(mesh.material) ? mesh.material.map(dress) : dress(mesh.material);
  });
}
