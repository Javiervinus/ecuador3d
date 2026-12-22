import { type Node, tsl } from '../tsl';

const { Fn, If, abs, dot, float, floor, fract, max, min, mix, sin, smoothstep, sqrt, sub, vec3 } = tsl;

/** Una prenda: la franja de la pose de reposo que cubre (m del modelo; números o nodos). */
export interface ClothPiece {
  from?: Node;
  to: Node;
  /** Hasta dónde llega a los lados del eje del cuerpo (mangas). */
  reach?: Node;
  /** Cuello redondo: el borde de arriba baja `drop` en semicírculo a menos de `radius` del eje. */
  collar?: { radius: number; drop: number };
  /** Sin dobladillo (la suela). */
  plain?: boolean;
}

/** Tela: ancho y sombra del dobladillo, fuerza y escala del grano. */
export interface ClothLook {
  hem: number;
  hemShade: number;
  grain: number;
  grainScale: number;
}

/**
 * Busca la prenda que cubre un punto de la pose de reposo (la primera de la lista) y escribe lo que
 * diga `worn`, que recibe su índice y la distancia a su borde.
 */
export function wear(rest: Node, pieces: ClothPiece[], worn: (k: number, edge: Node) => void): void {
  const y = rest.y.toVar();
  const across = abs(rest.x).toVar();
  let chain: Node = null;
  pieces.forEach(({ from, to, reach, collar, plain }, k) => {
    const high = float(to);
    const top = collar ? high.sub(sqrt(max(across.mul(across).div(collar.radius ** 2).oneMinus(), 0)).mul(collar.drop)) : high;
    let inside = y.lessThanEqual(top);
    let edge = top.sub(y);
    if (from !== undefined) {
      inside = inside.and(y.greaterThanEqual(from));
      edge = min(edge, y.sub(from));
    }
    if (reach !== undefined) {
      inside = inside.and(across.lessThanEqual(reach));
      edge = min(edge, float(reach).sub(across));
    }
    const hit = (): void => {
      worn(k, plain ? float(1) : edge);
    };
    chain = chain ? chain.ElseIf(inside, hit) : If(inside, hit);
  });
}

/** Ruido de valor 3D para el grano de la tela. */
const gyeClothNoise = Fn(
  ([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3, f.mul(2))));
    const at = (dx: number, dy: number, dz: number): Node => fract(sin(dot(i.add(vec3(dx, dy, dz)), vec3(127.1, 311.7, 74.7))).mul(43758.5453));
    const layer = (dz: number): Node => mix(mix(at(0, 0, dz), at(1, 0, dz), f.x), mix(at(0, 1, dz), at(1, 1, dz), f.x), f.y);
    return mix(layer(0), layer(1), f.z);
  },
  { p: 'vec3', return: 'float' },
);

/** Cuánto oscurecen la tela su dobladillo y su grano. */
export const clothShade = (look: ClothLook, rest: Node, edge: Node): Node =>
  mix(look.hemShade, 1, smoothstep(0, look.hem, edge)).mul(gyeClothNoise(rest.mul(look.grainScale)).sub(0.5).mul(look.grain).add(1));
