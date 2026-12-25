/** Pieza del mundo físico: obstáculo, o piso donde se puede estar (su tope). */
export interface Shape {
  kind: 'circle' | 'ring' | 'box' | 'poly';
  x: number;
  z: number;
  /** circle: radio; ring: radio exterior; box: medio largo (a lo largo de `angle`). */
  a: number;
  /** ring: radio interior; box: medio ancho. */
  b: number;
  /** ring: centro del sector; box: dirección del largo (rad, atan2(z, x) en el mundo). */
  angle: number;
  /** Coseno y seno de `angle`, calculados al crear la pieza (la física prueba las cajas en cada consulta). */
  cos: number;
  sin: number;
  /** ring: medio ancho del sector (rad). */
  halfArc: number;
  top: number;
  /** Desde dónde ocupa (un alero, la bóveda de un pasaje): debajo se pasa. -Infinity = desde el suelo. */
  bottom: number;
  floor: boolean;
  /** Un poste o un tronco: los ajustes dejan atravesarlo. */
  prop: boolean;
  /** poly: contorno (x, z del mundo, intercalados); su tope va `top` sobre el terreno (una vereda). */
  outline?: Float32Array;
}

/** ¿Cae (x, z) dentro de la pieza, con un margen (m)? */
export function inside(s: Shape, x: number, z: number, margin: number): boolean {
  const dx = x - s.x;
  const dz = z - s.z;
  switch (s.kind) {
    case 'circle':
      return dx * dx + dz * dz <= (s.a + margin) * (s.a + margin);
    case 'ring': {
      const d = Math.hypot(dx, dz);
      if (d > s.a + margin || d < s.b - margin) return false;
      // Ángulo del punto desde el centro del sector, ya entre −π y π (el punto girado −angle).
      const t = Math.atan2(dz * s.cos - dx * s.sin, dx * s.cos + dz * s.sin);
      return Math.abs(t) <= s.halfArc + margin / Math.max(d, 1);
    }
    case 'box':
      return Math.abs(dx * s.cos + dz * s.sin) <= s.a + margin && Math.abs(dz * s.cos - dx * s.sin) <= s.b + margin;
    case 'poly':
      return dx * dx + dz * dz <= (s.a + margin) * (s.a + margin) && !!s.outline && inPolygon(s.outline, x, z);
  }
}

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
