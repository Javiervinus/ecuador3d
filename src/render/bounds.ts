import * as THREE from 'three/webgpu';

/**
 * La esfera que envuelve una geometría, como la de `computeBoundingSphere` (centro de la caja, vértice más
 * lejano). La de three.js crea un número suelto por coordenada: megas de basura por cada malla que llega.
 * Con `box`, también su caja.
 */
export function measure(geometry: THREE.BufferGeometry, box = false): void {
  const position = geometry.getAttribute('position');
  if (!(position instanceof THREE.BufferAttribute) || position.itemSize !== 3 || !(position.array instanceof Float32Array) || Object.keys(geometry.morphAttributes).length || (box && !position.count)) {
    if (box) geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return;
  }
  const p = position.array;
  let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let o = 0; o < p.length; o += 3) {
    const x = p[o];
    const y = p[o + 1];
    const z = p[o + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const sphere = (geometry.boundingSphere ??= new THREE.Sphere());
  if (!p.length) {
    sphere.makeEmpty();
    return;
  }
  if (box) {
    const { min, max } = (geometry.boundingBox ??= new THREE.Box3());
    min.set(x0, y0, z0);
    max.set(x1, y1, z1);
  }
  const [cx, cy, cz] = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  let far = 0;
  for (let o = 0; o < p.length; o += 3) {
    const dx = p[o] - cx;
    const dy = p[o + 1] - cy;
    const dz = p[o + 2] - cz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > far) far = d;
  }
  sphere.center.set(cx, cy, cz);
  sphere.radius = Math.sqrt(far);
}
