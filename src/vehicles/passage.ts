import { type Solid, type SolidKind, type Solids, touch, type Touch } from './solids';

/** Qué se atraviesa en este momento. */
export interface Pass {
  /** ¿Se atraviesa lo de esa clase que tiene su centro en (x, z)? */
  lets(kind: SolidKind, x: number, z: number): boolean;
}

/**
 * Lo que atraviesa alguien (el carro o quien va a pie): las clases apagadas en los ajustes. Al volver a
 * encender una, lo que en ese momento tenía encima se sigue atravesando hasta que sale de ahí: ni salta, ni
 * lo empuja, ni queda trabado.
 */
export class Passage implements Pass {
  private readonly off = new Set<SolidKind>();
  private leaving: Solid[] = [];
  private readonly hit: Touch = { x: 0, z: 0, nx: 0, nz: 0, depth: 0 };

  /** null con todo encendido: quien pregunta no hace nada de más. */
  get now(): Pass | null {
    return this.off.size || this.leaving.length ? this : null;
  }

  /** Desde ahora se atraviesa esa clase. */
  open(kind: SolidKind): void {
    this.off.add(kind);
    this.leaving = this.leaving.filter((s) => s.kind !== kind);
  }

  /** Vuelve a ser sólida, menos lo que `body` tiene encima ahora (`near`: todo lo que hay alrededor). */
  close(kind: SolidKind, body: Solid, near: Solids): void {
    if (!this.off.delete(kind)) return;
    for (let k = 0; k < near.count; k++) {
      const s = near.list[k];
      if (s.kind === kind && touch(body, s, 0, this.hit)) this.leaving.push({ ...s });
    }
  }

  lets(kind: SolidKind, x: number, z: number): boolean {
    if (this.off.has(kind)) return true;
    for (const s of this.leaving) if (!s.owner && s.kind === kind && s.x === x && s.z === z) return true;
    return false;
  }

  /** Cada cuadro: lo que `body` ya dejó atrás vuelve a ser sólido. Lo que se mueve se busca en `around`. */
  leave(body: Solid, around: Solids | null): void {
    if (!this.leaving.length) return;
    this.leaving = this.leaving.filter((s) => {
      const now = s.owner ? around?.list.find((it, k) => k < around.count && it.owner === s.owner) : s;
      return !!now && touch(body, now, 0, this.hit);
    });
  }

  /** Saca de `around` lo que `body` atraviesa. */
  sift(body: Solid, around: Solids): void {
    this.leave(body, around);
    if (!this.now) return;
    const { list } = around;
    let kept = 0;
    for (let k = 0; k < around.count; k++) {
      const s = list[k];
      if (s.owner ? this.off.has(s.kind) || this.leaving.some((it) => it.owner === s.owner) : this.lets(s.kind, s.x, s.z)) continue;
      list[k] = list[kept];
      list[kept++] = s;
    }
    around.count = kept;
  }
}
