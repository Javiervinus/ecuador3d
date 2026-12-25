/**
 * De qué es cada pieza de suelo entre calles (una manzana, un parterre), entera: así ni la vereda ni lo que
 * hay detrás cambian de material a la mitad. Lo decide pipeline/streets/fit_streets_pieces.ts; el código junta el
 * suelo (GROUND) con dos marcas.
 */
export const GROUND = { photo: 0, cement: 1, dirt: 2, grass: 3 } as const;
/** La vereda es de baldosa (si no, de cemento). */
export const TILED = 4;
/** Un parterre: su vereda no sigue hasta ninguna fachada. */
export const NARROW = 8;

export const groundOf = (code: number): number => code & 3;

/**
 * El código como va en la textura (T4.x): el signo dice si la vereda es de baldosa y el valor, menos 1, el
 * suelo. Dentro de una pieza es constante, así que el filtrado no inventa nada.
 */
export const pieceValue = (code: number): number => (code & TILED ? 1 : -1) * (1 + groundOf(code));

/** El valor del pasto de un parque, que va seco donde la foto trae tierra: sigue a los de GROUND. */
export const PARK_LAWN = -5;
