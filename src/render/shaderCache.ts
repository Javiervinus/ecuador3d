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

/**
 * three.js 0.186.1 guarda para siempre lo que armó para dibujar un objeto (y con él su malla y sus datos)
 * mientras no se borre su material. Muchos tramos comparten el suyo (cables, postes, relieve de las fachadas,
 * veredas): en cada vuelo quedaban cientos de MB de mallas que ya nadie veía. Aquí se va con su geometría.
 */
export function releaseWithGeometry(renderer: THREE.WebGPURenderer): void {
  const { _objects: objects } = renderer as Node;
  const create = objects.createRenderObject;
  objects.createRenderObject = function (...args: unknown[]) {
    const renderObject = create.apply(this, args);
    const { geometry } = renderObject;
    geometry.removeEventListener('dispose', renderObject.onGeometryDispose);
    // `dispose` quita también este aviso.
    renderObject.onGeometryDispose = () => renderObject.dispose();
    geometry.addEventListener('dispose', renderObject.onGeometryDispose);
    return renderObject;
  };
}
