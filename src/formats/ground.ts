/**
 * Contrato de parques y canchas entre el pipeline (pipeline/world/parks.py, paso `roads`:
 * listas "p" y "f" de cada chunk), el worker que los rasteriza y el shader del terreno.
 * Mismo orden que PITCH_SPORTS y PITCH_SURFACES del pipeline.
 */

/** Deporte de la cancha: decide qué líneas se pintan. */
export const PITCH_SPORT = { other: 0, soccer: 1, basketball: 2, volleyball: 3, tennis: 4 } as const;

/** Superficie de la cancha; `photo` = sin etiqueta, la decide el color de la foto. `blue` y `teal`: pisos pintados. */
export const PITCH_SURFACE = { photo: 0, grass: 1, turf: 2, hard: 3, earth: 4, sand: 5, blue: 6, teal: 7, blueTurf: 8 } as const;

/** Código de cancha en la textura: deporte · PITCH_CODE_STRIDE + superficie. */
export const PITCH_CODE_STRIDE = 16;

/** Se suma a ese código donde se juntan dos canchas, y otra vez si el piso sigue de una a otra (world/streets/courtSeams.ts). Mezclado entre texeles, no llega a cambiarlo. */
export const COURT_SEAM = 3 / 16;

/** Entre dos canchas a menos de esto (m), el piso sigue de una a otra: es la misma losa, y el hueco no llega a un texel. */
export const COURT_JOINT = 1;

/** Entre dos canchas duras a menos de esto (m) hay piso, aunque la foto se vea verde. */
export const COURT_APRON = 3;
/** Lo que se escribe ahí en el último canal de T3 (el gasto de la calle, que va de 0 a 1), y desde cuánto se lee, mezclado entre texeles. */
export const APRON = { mark: 2, from: 1.5 } as const;

/**
 * Cuánto pasa de `roads.raster.influence` (m) la distancia del último canal de T0 donde el adoquín es hexagonal (el
 * estacionamiento de una calle con `pavers`, ver streetWear.ts): ahí no hay tierra cerca, y ese número no sale de otra forma.
 */
export const HEXED = 2;
