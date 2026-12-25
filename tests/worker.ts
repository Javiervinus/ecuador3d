/** Un worker del juego corriendo aquí mismo: recibe los mismos mensajes y contesta lo mismo. */
interface Scope {
  onmessage: ((event: { data: unknown }) => unknown) | null;
  postMessage: (message: unknown) => void;
}
const scope = globalThis as unknown as Scope;

export type Ask = (message: object) => Promise<object>;

/** `load` importa el archivo del worker. Uno por archivo de pruebas: todos se cuelgan del mismo lugar. */
export async function startWorker(load: () => Promise<unknown>): Promise<Ask> {
  await load();
  const receive = scope.onmessage!;
  return async (message) => {
    let answer: Record<string, unknown> = {};
    scope.postMessage = (reply) => (answer = reply as Record<string, unknown>);
    // Entre dos hilos viaja una copia.
    await receive({ data: structuredClone({ id: 0, ...message }) });
    const { id: _, ok, error, ...result } = answer;
    if (ok === false) throw new Error(String(error));
    return result;
  };
}

/** Lo que se puede bajar en una prueba: dirección y contenido. */
export function serve(files: Record<string, unknown>): void {
  globalThis.fetch = (url) => {
    const file = files[String(url)];
    return Promise.resolve(file === undefined ? new Response(null, { status: 404 }) : new Response(JSON.stringify(file)));
  };
}
