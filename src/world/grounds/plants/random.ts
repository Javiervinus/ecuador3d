export type Random = () => number;

/** Azar estable: la misma semilla da siempre lo mismo. */
export function randomFrom(seed: number): Random {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const between = ([a, b]: readonly [number, number] | number[], random: Random): number => a + (b - a) * random();

/** El mismo `hash` de TSL: el shader de cerca y la malla de lejos mueven igual cada masa de hojas. */
export function hash(seed: number): number {
  const state = (Math.imul(seed >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737) >>> 0;
  return (((word >>> 22) ^ word) >>> 0) / 4294967296;
}
