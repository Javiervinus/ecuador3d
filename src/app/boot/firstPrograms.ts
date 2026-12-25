import type * as THREE from 'three/webgpu';
import type { Programs } from '../../render/programs';

/** `mixed`: sus piezas no usan todas el mismo programa. */
type Group = readonly [group: THREE.Object3D, pieces: 'alike' | 'mixed'];

/** Los programas de la ciudad son los más largos: se piden con la primera pieza de cada clase, mientras llega el resto. */
export function askAsTheyArrive(programs: Programs, groups: readonly Group[]): void {
  const asked = new Set<unknown>();
  for (const [group, pieces] of groups) {
    const ask = (piece: THREE.Object3D): void => {
      const { material } = piece as THREE.Mesh;
      if (!material || Array.isArray(material)) return;
      const kind = pieces === 'mixed' ? `${material.type}${material.customProgramCacheKey()}` : group;
      if (asked.has(kind)) return;
      asked.add(kind);
      void programs.compile(piece);
    };
    group.children.forEach(ask);
    group.addEventListener('childadded', ({ child }) => ask(child));
  }
}
