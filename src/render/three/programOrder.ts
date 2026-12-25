/** Lo que la página y sus ayudantes se dicen de cada programa (programHelpers.ts y programWorker.ts). */

/** Un programa con sus textos y la forma de sus datos: los objetos de la página no se pueden mandar. */
export interface ProgramOrder {
  vertexCode: string;
  fragmentCode: string;
  /** La forma de cada grupo de datos, en orden. */
  groups: GPUBindGroupLayoutEntry[][];
  vertex: Omit<GPUVertexState, 'module'>;
  fragment: Omit<GPUFragmentState, 'module'>;
  primitive?: GPUPrimitiveState;
  depthStencil?: GPUDepthStencilState;
  multisample?: GPUMultisampleState;
}

export interface ProgramJob {
  /** Lo que la página le pidió a la tarjeta: con otra lista el programa podría no ser el mismo. */
  features: string[];
  /** Sin programa, solo se abre la conexión. */
  order: ProgramOrder | null;
}

/** Sin error, el programa quedó hecho. */
export interface ProgramDone {
  error?: string;
  /** Este navegador no le da tarjeta a un worker: no vale la pena pedirle nada más. */
  noCard?: boolean;
}
