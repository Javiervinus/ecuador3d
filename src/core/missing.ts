type Tell = (reason: Error) => void;

let tell: Tell = (reason) => console.error('[retry]', reason.message);

/** Falta algo sin lo que se puede jugar. Lo dice quien lo pidió, y cómo se ve lo decide la interfaz (ui/bootNotice.ts). */
export const missing: Tell = (reason) => tell(reason);

/** Quien se lo dice a la persona. */
export function whenMissing(show: Tell): void {
  tell = show;
}
