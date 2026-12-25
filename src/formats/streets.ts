/** Lo que el worker de calles escribe por texel y el shader de la calzada lee: remiendos, rombos de «no bloquear» y bordes de parterre. */

/**
 * Un remiendo entra en un número, que el worker de calles guarda en los texeles que toca y el shader lee sin
 * mezclarlo con los de al lado: con él y la posición en la calle sale el rectángulo exacto. (La distancia a su borde,
 * guardada cada `texel` metros, le comía las esquinas.) Son cuatro medidas por pasos:
 *
 *   dónde va a lo largo (metros enteros dentro de `period`), medio largo, medio ancho, y a qué lado del eje
 *
 * `period` es roads.raster.period (config/game.json), que es lo que el shader sabe de la posición a lo largo: el
 * remiendo más largo, con `margin` a cada lado y medio texel más, tiene que caber.
 */
export const PATCH = { period: 8, lengths: 8, widths: 4, sides: 16, sideStep: 0.8, margin: 0.95 } as const;
/** El medio float es exacto en pasos de 1/1024 entre −2 y 2: caben 4096. */
export const PATCH_CODE = { steps: 1024, from: -2 } as const;

/** Desde aquí, el número del remiendo de un texel (T4) dice en cuántos rombos se parte su cruce. */
export const GRID_CODE = 8;
/** Lo que se le suma al lugar a lo largo, para distinguirlo del vector a una tapa (más corto) y de donde no hay ninguna (más largo). */
export const GRID_AT = 8;
/** Un cruce se parte en `n` por `m` rombos, cada uno menor que esto: su número es GRID_CODE + n + GRID_STRIDE · m. */
export const GRID_STRIDE = 16;

/** El borde de un parterre (world/streets/verge.ts): código (en negativo) de cada cosa; una franja le suma los metros que entra ahí la media luna blanca. */
export const VERGE = { paint: 10, bed: 20, both: 40 } as const;
