/**
 * Lo que falla al cargar la ciudad. Quien lo descubre lo dice aquí, sin saber cómo se muestra: de eso se encarga la
 * interfaz (ui/bootNotice.ts), que se anota con `onFailure`.
 */
export interface FailureNotices {
  /** Sin esto no se puede jugar. */
  startFailed: (err: unknown) => void;
  /** Falta algo sin lo que se puede jugar. */
  missing: (reason: Error) => void;
}

let notices: FailureNotices = { startFailed: console.error, missing: console.error };

export const onFailure = (how: FailureNotices): void => void (notices = how);
export const startFailed = (err: unknown): void => notices.startFailed(err);
export const reportMissing = (reason: Error): void => notices.missing(reason);
