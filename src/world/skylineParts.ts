/** Los edificios de un chunk dentro de un grupo del horizonte lejano. */
export interface SkylinePart {
  /** 2·chunk + nivel (1: los altos, que se ven desde toda la ciudad). */
  code: number;
  positions: Float32Array;
  facade: Float32Array;
  tint: Uint8Array;
  index: Uint32Array;
}

/**
 * Separa la geometría de un grupo del horizonte según el "c" de cada vértice (2·chunk + nivel
 * de su edificio): cada chunk y nivel queda con sus propios vértices, renumerados.
 */
export function splitByChunk(r: Omit<SkylinePart, 'code'>, chunkOf: Uint16Array): SkylinePart[] {
  const vertices = chunkOf.length;
  const local = new Uint32Array(vertices);
  const counts = new Map<number, { vertices: number; indices: number }>();
  for (let v = 0; v < vertices; v++) {
    let c = counts.get(chunkOf[v]);
    if (!c) counts.set(chunkOf[v], (c = { vertices: 0, indices: 0 }));
    local[v] = c.vertices++;
  }
  for (let t = 0; t < r.index.length; t += 3) counts.get(chunkOf[r.index[t]])!.indices += 3;
  const parts = new Map<number, SkylinePart & { filled: number }>();
  for (const [code, c] of counts) {
    parts.set(code, {
      code,
      positions: new Float32Array(c.vertices * 3),
      facade: new Float32Array(c.vertices * 4),
      tint: new Uint8Array(c.vertices * 4),
      index: new Uint32Array(c.indices),
      filled: 0,
    });
  }
  const { positions, facade, tint } = r;
  for (let v = 0; v < vertices; v++) {
    const p = parts.get(chunkOf[v])!;
    const l = local[v];
    for (let k = 0; k < 3; k++) p.positions[l * 3 + k] = positions[v * 3 + k];
    for (let k = 0; k < 4; k++) {
      p.facade[l * 4 + k] = facade[v * 4 + k];
      p.tint[l * 4 + k] = tint[v * 4 + k];
    }
  }
  for (let t = 0; t < r.index.length; t += 3) {
    const p = parts.get(chunkOf[r.index[t]])!;
    for (let k = 0; k < 3; k++) p.index[p.filled++] = local[r.index[t + k]];
  }
  return [...parts.values()].map(({ filled: _, ...part }) => part);
}
