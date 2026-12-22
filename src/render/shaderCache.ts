import type * as THREE from 'three/webgpu';
import type { Node } from './tsl';

/**
 * Los shaders ya armados se quedan. three.js los borra cuando se va el último objeto que los usa: al
 * llegar lejos se sueltan todos los tramos de una vez, y el primero que aparece tenía que armar y
 * compilar otra vez el suyo (más de medio segundo con el de los edificios). Son pocos: uno por clase de
 * material y de malla, no uno por objeto.
 */
export function keepShaders(renderer: THREE.WebGPURenderer): void {
  const { _nodes: nodes, _pipelines: pipelines } = renderer as Node;
  nodes.nodeBuilderCache.delete = () => false;
  pipelines._releasePipeline = () => {};
  pipelines._releaseProgram = () => {};
}
