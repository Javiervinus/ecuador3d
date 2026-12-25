import * as THREE from 'three/webgpu';
import { InstancedMesh } from './instancing';
import type { Node } from '../tsl';

/** Números por tramo: dónde empieza en el índice, cuántos índices, su primera instancia y cuántas. */
const STRIDE = 4;

/**
 * Muchas piezas distintas del mismo material en un solo objeto: su geometría las trae una tras otra y cada
 * cuadro se dice qué tramos van y cuántas veces. La tarjeta recibe las mismas órdenes que con una malla por
 * pieza, pero el renderer da una sola vuelta (sus recursos, su orden, sus subidas), que es lo que cuesta.
 * three.js dibuja el primer tramo como a cualquier `InstancedMesh`; `installRuns` agrega los demás.
 */
export class RunMesh extends InstancedMesh<THREE.BufferGeometry, THREE.Material> {
  readonly runs: Uint32Array;
  /** Cuántos tramos se dibujan. */
  drawn = 0;
  /** Cuántos dan sombra: los primeros. */
  casting = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, instances: number, runs: number) {
    super(geometry, material, instances);
    this.runs = new Uint32Array(runs * STRIDE);
    this.count = 0;
    this.visible = false;
  }

  noRuns(): void {
    this.drawn = this.casting = 0;
  }

  /** Suma un tramo. Los que dan sombra van antes que los demás. */
  addRun(start: number, count: number, first: number, instances: number, casts: boolean): void {
    const at = this.drawn++ * STRIDE;
    this.runs[at] = start;
    this.runs[at + 1] = count;
    this.runs[at + 2] = first;
    this.runs[at + 3] = instances;
    if (casts) this.casting = this.drawn;
  }

  /** Con los tramos ya puestos: el primero es el que ve three.js. */
  showRuns(): void {
    const { runs } = this;
    this.visible = this.drawn > 0;
    this.castShadow = this.casting > 0;
    if (!this.visible) return;
    this.geometry.setDrawRange(runs[0], runs[1]);
    this.count = runs[3];
  }
}

/** Cuántos tramos van en esta pasada: en el mapa de sombras, solo los que la dan; ninguno si alguien dejó la malla en cero. */
function runsOf({ object, material }: Node): number {
  if (!(object instanceof RunMesh) || object.count === 0) return 0;
  return material.isShadowPassMaterial ? object.casting : object.drawn;
}

/** Un atributo por instancia, como lo enlaza `WebGLBackend._createVao`. */
interface Pointer {
  location: number;
  buffer: WebGLBuffer;
  size: number;
  type: number;
  normalized: boolean;
  stride: number;
  offset: number;
}

/**
 * Hace que los dos backends de three.js 0.186.1 dibujen los tramos de `RunMesh` después del primero, con todo
 * ya enlazado. WebGPU dice en cada orden desde qué instancia lee. WebGL2 no puede: se corren sus punteros.
 */
export function installRuns(backend: Node): void {
  if (backend.isWebGPUBackend) {
    const { _draw: draw } = backend;
    backend._draw = function (renderObject: Node, info: Node, data: Node, pipeline: Node, bindings: Node, buffers: Node, params: Node, pass: Node, sets: Node, slot: Node) {
      draw.call(this, renderObject, info, data, pipeline, bindings, buffers, params, pass, sets, slot);
      const drawn = runsOf(renderObject);
      if (drawn < 2) return;
      const { object } = renderObject;
      const { runs } = object as RunMesh;
      for (let k = 1, at = STRIDE; k < drawn; k++, at += STRIDE) {
        pass.drawIndexed(runs[at + 1], runs[at + 3], runs[at], 0, runs[at + 2]);
        info.update(object, runs[at + 1], runs[at + 3]);
      }
    };
    return;
  }

  const gl = backend.gl as WebGL2RenderingContext;
  const known = new WeakMap<object, Pointer[]>();
  const pointersOf = (attributes: Node[]): Pointer[] => {
    let list = known.get(attributes);
    if (list) return list;
    list = [];
    attributes.forEach((attribute, location) => {
      const { data, itemSize: size, normalized } = attribute;
      if (!(attribute.isInstancedBufferAttribute || data?.isInstancedInterleavedBuffer)) return;
      const { bufferGPU: buffer, type, bytesPerElement: bytes } = backend.get(attribute);
      list!.push({ location, buffer, size, type, normalized, stride: (data?.stride ?? size) * bytes, offset: (data ? attribute.offset : 0) * bytes });
    });
    known.set(attributes, list);
    return list;
  };
  /** Los datos por instancia del VAO que está puesto, desde la instancia `first`. */
  const aim = (pointers: Pointer[], first: number): void => {
    let bound: WebGLBuffer | null = null;
    for (const { location, buffer, size, type, normalized, stride, offset } of pointers) {
      if (buffer !== bound) gl.bindBuffer(gl.ARRAY_BUFFER, (bound = buffer));
      gl.vertexAttribPointer(location, size, type, normalized, stride, offset + first * stride);
    }
  };
  const { draw, bufferRenderer: target } = backend;
  backend.draw = function (renderObject: Node, info: Node) {
    draw.call(this, renderObject, info);
    const drawn = runsOf(renderObject);
    if (drawn < 2) return;
    const { runs } = renderObject.object as RunMesh;
    const pointers = pointersOf(renderObject.getAttributes());
    const bytes = renderObject.getIndex().array.BYTES_PER_ELEMENT;
    for (let k = 1, at = STRIDE; k < drawn; k++, at += STRIDE) {
      aim(pointers, runs[at + 2]);
      target.renderInstances(runs[at] * bytes, runs[at + 1], runs[at + 3]);
    }
    aim(pointers, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  };
}
