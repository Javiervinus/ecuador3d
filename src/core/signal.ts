/** Un aviso que se da una vez, y al que cualquiera puede esperar. */
export class Signal<T = void> {
  readonly given: Promise<T>;
  readonly give: (value: T) => void;

  constructor() {
    let give!: (value: T) => void;
    this.given = new Promise<T>((resolve) => (give = resolve));
    this.give = give;
  }
}
