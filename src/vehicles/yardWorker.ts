import { atOnce } from '../core/pace';
import { yardSteps } from './yard';

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
interface WorkerScope {
  onmessage: (() => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/** Las carrocerías fuera de la página: un solo pedido y una sola respuesta. */
scope.onmessage = () => {
  const yard = atOnce(yardSteps());
  scope.postMessage(yard, Object.values(yard.mesh).map((list) => list.buffer));
};
