/** Punto dentro de un contorno (x, z intercalados). */
export function inPolygon(ring: Float32Array, x: number, z: number): boolean {
  let hit = false;
  const n = ring.length / 2;
  for (let k = 0, m = n - 1; k < n; m = k++) {
    const xk = ring[k * 2];
    const zk = ring[k * 2 + 1];
    const xm = ring[m * 2];
    const zm = ring[m * 2 + 1];
    if (zk > z !== zm > z && x < ((xm - xk) * (z - zk)) / (zm - zk) + xk) hit = !hit;
  }
  return hit;
}
