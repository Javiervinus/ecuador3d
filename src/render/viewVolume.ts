import * as THREE from 'three/webgpu';
import type { Node } from './tsl';

/** Una cámara de sombras que además descarta lo que no puede dar sombra en la imagen (`aroundPoints`). */
export type SightedCamera = THREE.Camera & { sight?: Float64Array };

/**
 * El contorno de `points` visto desde la luz (los puntos vienen en su marco, `orientation`), `slack` metros más
 * ancho: un plano del mundo por lado (normal hacia adentro y distancia), todos a lo largo de los rayos.
 */
export function aroundPoints(points: THREE.Vector3[], orientation: THREE.Matrix4, slack: number): Float64Array {
  const sorted = points.map(({ x, y }) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: number[][]): number[][] => {
    const out: number[][] = [];
    for (const p of list) {
      for (; out.length > 1; out.pop()) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  const outline = [...half(sorted), ...half(sorted.reverse())];
  const e = orientation.elements;
  const planes = new Float64Array(outline.length * 4);
  outline.forEach(([x, y], k) => {
    const [x2, y2] = outline[(k + 1) % outline.length];
    const length = Math.hypot(x2 - x, y2 - y);
    // El contorno gira hacia la izquierda: adentro queda de ese lado.
    const nx = (y - y2) / length;
    const ny = (x2 - x) / length;
    planes.set([e[0] * nx + e[4] * ny, e[1] * nx + e[5] * ny, e[2] * nx + e[6] * ny, slack - nx * x - ny * y], k * 4);
  });
  return planes;
}

/** Si una esfera del mundo queda entera fuera de ese contorno. */
export function outsideOf(planes: Float64Array, x: number, y: number, z: number, radius: number): boolean {
  for (let k = 0; k < planes.length; k += 4) if (planes[k] * x + planes[k + 1] * y + planes[k + 2] * z + planes[k + 3] < -radius) return true;
  return false;
}

/**
 * Lo que alcanza a ver una cámara, para descartar rápido: la misma cuenta que `Frustum.intersectsObject` de
 * three.js 0.186.1 (la esfera de cada malla contra los seis planos), sin copiar esferas ni pasar por cuatro
 * funciones. Lo que descarta esta, lo descarta también la otra.
 */
export class ViewVolume {
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private readonly planes = new Float64Array(24);
  private sight: Float64Array | undefined;

  look(camera: Node): void {
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix, camera.coordinateSystem, camera.reversedDepth);
    this.sight = (camera as SightedCamera).sight;
    this.frustum.planes.forEach(({ normal, constant }, k) => this.planes.set([normal.x, normal.y, normal.z, constant], k * 4));
  }

  /** Si la malla queda entera afuera. La que todavía no tiene su esfera la mide three.js. */
  misses(mesh: Node): boolean {
    const own = mesh.boundingSphere;
    const sphere = own === undefined ? mesh.geometry.boundingSphere : own;
    if (sphere === null) return false;
    const { x: cx, y: cy, z: cz } = sphere.center;
    const e = mesh.matrixWorld.elements;
    const x = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
    const y = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
    const z = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
    const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
    const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
    const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
    const reach = -sphere.radius * Math.sqrt(Math.max(sx, sy, sz));
    const { planes } = this;
    for (let k = 0; k < 24; k += 4) if (planes[k] * x + planes[k + 1] * y + planes[k + 2] * z + planes[k + 3] < reach) return true;
    return this.sight !== undefined && outsideOf(this.sight, x, y, z, -reach);
  }
}
