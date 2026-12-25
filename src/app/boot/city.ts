import type { Dressed } from './dress';
import type { Raised } from './raise';

/** La ciudad armada. Cada pieza pide de aquí solo lo que usa. */
export type City = Raised & Dressed;
