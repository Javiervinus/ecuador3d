import type { Action } from './controls';
import type { GameConfig } from './types';

/** Algo que el jugador enciende o apaga en la pestaña AJUSTES. */
export interface SettingOption {
  id: string;
  label: string;
  /** Qué pasa al apagarlo. */
  text: string;
  default: boolean;
  /** Tecla (acción de `controls.keys`) que lo cambia sin salir del juego, cómo sale en CONTROLES y su aviso. */
  shortcut?: { action: Action; help: string; on: string; off: string };
}

export interface SettingGroup {
  title: string;
  note?: string;
  options: SettingOption[];
}

/**
 * Lo que se elige en la pestaña AJUSTES (config/game.json → settings): cada opción es una entrada de la
 * config, y a quien le importa pregunta con `on` o se entera con `onChange`. Se recuerda en el navegador.
 */
export class Settings {
  readonly groups: SettingGroup[];
  private readonly values = new Map<string, boolean>();
  /** Lo que el jugador eligió alguna vez, y si ya vio el aviso de los choques. */
  private readonly chosen: Record<string, boolean>;
  private readonly listeners: ((id: string, on: boolean) => void)[] = [];

  constructor(private readonly cfg: GameConfig['settings']) {
    this.groups = cfg.groups as SettingGroup[];
    this.chosen = this.load();
    for (const { id, default: value } of this.options()) this.values.set(id, this.chosen[id] ?? value);
  }

  *options(): Generator<SettingOption> {
    for (const group of this.groups) yield* group.options;
  }

  on(id: string): boolean {
    const value = this.values.get(id);
    if (value === undefined) throw new Error(`config/game.json → settings no tiene la opción "${id}"`);
    return value;
  }

  set(id: string, on: boolean): void {
    if (this.on(id) === on) return;
    this.values.set(id, on);
    this.remember(id, on);
    for (const listener of this.listeners) listener(id, on);
  }

  onChange(listener: (id: string, on: boolean) => void): void {
    this.listeners.push(listener);
  }

  /** ¿El jugador ya tocó alguna de estas opciones, o ya vio el aviso? */
  knows(ids: readonly string[]): boolean {
    return [this.cfg.hint.id, ...ids].some((id) => id in this.chosen);
  }

  /** El aviso de una sola vez ya salió. */
  hinted(): void {
    this.remember(this.cfg.hint.id, true);
  }

  /** Las opciones con tecla. */
  shortcuts(): ({ id: string } & NonNullable<SettingOption['shortcut']>)[] {
    return [...this.options()].flatMap(({ id, shortcut }) => (shortcut ? [{ id, ...shortcut }] : []));
  }

  private load(): Record<string, boolean> {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(this.cfg.storageKey) ?? '{}');
      if (saved && typeof saved === 'object') return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'));
    } catch {
      // Almacenamiento bloqueado o estropeado: valen los de la config.
    }
    return {};
  }

  private remember(id: string, on: boolean): void {
    this.chosen[id] = on;
    try {
      localStorage.setItem(this.cfg.storageKey, JSON.stringify(this.chosen));
    } catch {
      // Sin almacenamiento, lo elegido dura hasta cerrar la página.
    }
  }
}
