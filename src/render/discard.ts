import * as THREE from 'three/webgpu';

function release(o: THREE.Object3D): void {
  (o as Partial<THREE.Mesh>).geometry?.dispose();
  // Las repetidas y los lotes tienen además texturas suyas.
  if (o instanceof THREE.InstancedMesh || o instanceof THREE.BatchedMesh) o.dispose();
}

/** Quita lo que cuelga de `root` y suelta sus búferes. Solo para lo que nadie más usa: sus datos no se vuelven a subir. */
export function discard(root: THREE.Object3D): void {
  root.traverse(release);
  root.clear();
}

/** Lo mismo con piezas de un grupo que comparten varios; la lista queda vacía. */
export function discardAll(pieces: THREE.Object3D[]): void {
  for (const piece of pieces.splice(0)) {
    piece.removeFromParent();
    piece.traverse(release);
  }
}
