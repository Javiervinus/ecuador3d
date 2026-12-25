/** Plantilla de URL de la fuente de tiles satelitales (config/region.json → imagery.urlTemplate). */
declare const __IMAGERY_SOURCE__: string;

/** Lo que se sabe de cada lugar modelado sin bajar su archivo (server/placesIndex.ts). */
declare module 'virtual:places' {
  const places: readonly import('./world/places/summary').PlaceSummary[];
  export default places;
}
