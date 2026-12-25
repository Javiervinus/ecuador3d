/** Algo que se pidió, y lo que se sabe de él sin esperarlo. */
export class Coming<T> {
  /** `null` hasta que llega (o si lo que llegó es `null`: ver `here`). */
  now: T | null = null;
  here = false;

  constructor(readonly job: Promise<T>) {
    void job.then((value) => {
      this.now = value;
      this.here = true;
    });
  }
}
