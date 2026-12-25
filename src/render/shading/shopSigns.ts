import { type Node, tsl } from '../tsl';
import { repeat } from '../unroll';

const { Fn, If, abs, clamp, dot, float, fract, int, length, log2, max, min, mix, select, sin, smoothstep, step, sub, vec2, vec3, vec4 } = tsl;

/** Tipos de letrero, en el orden de config → shops.signs.types. */
const TYPE = { board: 0, box: 1, lona: 2, wall: 3, awning: 4 } as const;

interface Tools {
  /** Atlas de distancias (rojo: tipografía condensada; verde: la pintada) y sus medidas. */
  atlas: Node;
  layout: { cell: number[]; pad: number; base: number; rows: number; columns: number; cap: number; spread: number; unit: number };
  /** Parte que cubren las letras, por tipografía. */
  ink: Node;
  /** Probabilidad acumulada de los cuatro primeros tipos y cuánto alumbra cada uno de noche. */
  types: Node;
  glow: Node;
  /** (parte con letra pintada, alto de la letra, ancho útil, cuánto se angosta un nombre largo). */
  text: Node;
  /** (parte con franja, parte con contorno). */
  extras: Node;
  /** Color de letra número `n` sobre un letrero oscuro o claro, y cuántos hay. */
  onDark: (n: Node) => Node;
  onLight: (n: Node) => Node;
  inks: { dark: number; light: number };
  gyeSpan: Node;
  gyeRect: Node;
  gyeStripes: Node;
  /** Letras del nombre más largo que puede haber y cuántas trae cada lectura; `lettersAt` da las de la lectura `group`. */
  longest: number;
  perTexel: number;
  lettersAt: (named: Node, start: Node, row: Node, group: number) => (k: number) => Node;
  advanceOf: (glyph: Node, painted: Node) => Node;
}

/**
 * El letrero de un local: tablero, caja de luz, lona, pintado en el muro o cenefa de toldo, con su nombre
 * en letras proporcionales. De lejos, su color promedio.
 */
export function shopSigns(t: Tools) {
  const { cell, pad, base, rows, columns, cap, spread, unit } = t.layout;

  /** Letras en `p` (alturas de mayúscula desde el arranque del texto): distancia al borde, en las mismas. */
  const gyeInk = Fn(([p, letters, painted, named, start, row, pixel]: Node[]) => {
    const cursor = float(0).toVar();
    const glyph = int(-1).toVar();
    // Una lectura trae varias letras; lo que sigue a la letra encontrada no se lee.
    repeat(Math.ceil(t.longest / t.perTexel), (group) => {
      const before = group * t.perTexel;
      If(glyph.lessThan(0).and(int(letters).greaterThan(int(before))), () => {
        const letterAt = t.lettersAt(named, start, row, group);
        repeat(Math.min(t.perTexel, t.longest - before), (k) => {
          If(glyph.lessThan(0).and(int(letters).greaterThan(int(before + k))), () => {
            const g = int(letterAt(k)).toVar();
            const next = cursor.add(t.advanceOf(g, painted)).toVar();
            If(p.x.lessThan(next), () => {
              glyph.assign(g);
            }).Else(() => {
              cursor.assign(next);
            });
          });
        });
      });
    });
    const res = float(-1).toVar();
    If(glyph.greaterThanEqual(0), () => {
      const at = vec2(p.x.sub(cursor).mul(cap).add(pad), float(base).sub(p.y.mul(cap)));
      const corner = vec2(float(glyph.mod(int(columns))), float(glyph.div(int(columns)))).mul(vec2(cell[0], cell[1]));
      const uv = corner.add(clamp(at, vec2(0.5), vec2(cell[0] - 0.5, cell[1] - 0.5))).div(vec2(columns * cell[0], rows * cell[1]));
      const field = t.atlas.sample(uv).level(clamp(log2(max(pixel.mul(cap), 1)), 0, 2)).toVar();
      res.assign(select(painted, field.y, field.x).sub(0.5).mul((2 * spread) / cap));
    });
    return res;
  });

  /**
   * Color y opacidad del letrero en `p` (m); `frame` es el sitio que le toca sobre el local. `luck` son
   * tres azares del negocio (los de una cadena, iguales en todos) y uno de la crujía. Deja en `glow`
   * cuánto alumbra de noche.
   */
  const gyeSign = Fn(([at, frame, pixel, named, start, row, letters, widths, luck, ground, glow]: Node[]) => {
    const p = at.toVar();
    const fw = pixel.toVar();
    const pick = luck.x.toVar();
    const kind = step(t.types.x, pick).add(step(t.types.y, pick)).add(step(t.types.z, pick)).add(step(t.types.w, pick)).toVar();
    const is = (code: number): Node => kind.equal(code);
    const across = p.x.sub(frame.x).div(frame.z.sub(frame.x)).toVar();
    const mid = across.mul(sub(1, across)).mul(4).toVar();
    const box = frame.toVar();
    const color = ground.toVar();
    const light = dot(ground, vec3(0.2126, 0.7152, 0.0722)).greaterThan(0.3).toVar();
    const ink = select(light, t.onLight(luck.y.mul(t.inks.light)), t.onDark(luck.y.mul(t.inks.dark))).toVar();
    const alpha = float(1).toVar();
    const shade = float(1).toVar();
    glow.assign(t.glow.x);
    If(is(TYPE.box), () => {
      // Caja de acrílico con luz adentro: canto de aluminio.
      glow.assign(t.glow.y);
      shade.assign(abs(p.y.sub(box.y.add(box.w).mul(0.5))).div(box.w.sub(box.y)).mul(-0.3).add(1.08));
    }).ElseIf(is(TYPE.lona), () => {
      // Lona amarrada de las esquinas: cuelga un poco al medio, desteñida y con arrugas.
      glow.assign(0);
      box.addAssign(vec4(0.1, sub(0.07, mid.mul(0.06)), -0.1, sub(-0.03, mid.mul(0.04))));
      color.assign(mix(color, vec3(0.62, 0.6, 0.56), luck.w.mul(0.3).add(0.1)));
      ink.assign(mix(ink, color, luck.w.mul(0.2)));
      shade.assign(sin(p.x.mul(9).add(p.y.mul(4)).add(luck.w.mul(20))).mul(0.05).mul(sub(1, smoothstep(0.02, 0.2, fw.x))).add(0.97));
    }).ElseIf(is(TYPE.wall), () => {
      // Pintado en la pared: con fondo o solo las letras.
      glow.assign(0);
      const bare = luck.w.greaterThan(0.55).toVar();
      alpha.assign(select(bare, 0, 0.94));
      ink.assign(select(bare, select(light, t.onLight(luck.y.mul(t.inks.light)), ground), ink));
    }).ElseIf(is(TYPE.awning), () => {
      // Toldo: la tela inclinada arriba, a rayas o lisa, y la cenefa con ondas donde va el nombre.
      glow.assign(0);
      const fold = box.y.add(box.w.sub(box.y).mul(0.74)).toVar();
      const slope = step(fold, p.y).toVar();
      const striped = t.gyeStripes(p.x, float(0.44), float(0.22), fw.x).mul(step(0.4, luck.w)).mul(slope);
      color.assign(mix(color, vec3(0.86, 0.84, 0.78), striped));
      shade.assign(mix(0.92, p.y.sub(fold).div(box.w.sub(fold)).mul(-0.25).add(1.22), slope));
      box.assign(vec4(box.x, box.y.sub(0.04).add(abs(sin(p.x.mul(10.5))).oneMinus().mul(0.05)), box.z, box.w));
    });
    const inside = t.gyeRect(p, box, fw).toVar();
    alpha.mulAssign(inside);

    // Franja de abajo con algo escrito que no llega a leerse.
    const tall = box.w.sub(box.y).toVar();
    // En el toldo, entre las ondas y el quiebre de la tela: derecho, aunque el borde ondee.
    const hem = frame.w.sub(frame.y);
    const foot = select(is(TYPE.awning), frame.y.add(hem.mul(0.04)), box.y).toVar();
    const top = select(is(TYPE.awning), frame.y.add(hem.mul(0.74)), box.w).toVar();
    const strip = step(luck.z, t.extras.x).mul(step(kind, 2.5)).toVar();
    If(strip.greaterThan(0), () => {
      const edge = box.y.add(tall.mul(0.24)).toVar();
      foot.assign(edge);
      const mark = p.x.sub(frame.x.add(frame.z).mul(0.5)).toVar();
      const group = step(0.26, fract(mark.div(0.36)));
      const strokes = t.gyeStripes(mark.add(9), float(0.066), float(0.044), fw.x).mul(group).mul(step(abs(mark), 0.72)).mul(t.gyeSpan(p.y, box.y.add(tall.mul(0.07)), box.y.add(tall.mul(0.17)), fw.y));
      color.assign(mix(color, mix(ink, ground, strokes.mul(0.85)), t.gyeSpan(p.y, box.y, edge, fw.y)));
    });

    // El nombre: del alto que quepa; uno largo se angosta un poco antes de achicarse.
    const painted = fract(luck.y.mul(5.7).add(luck.z.mul(3.1))).lessThan(t.text.x).toVar();
    const units = select(painted, widths.y, widths.x).div(unit).toVar();
    const room = box.z.sub(box.x).mul(t.text.z).toVar();
    const size = min(top.sub(foot).mul(select(is(TYPE.awning), 0.8, t.text.y)), room.div(units.mul(t.text.w))).toVar();
    const wide = min(units.mul(size), room).toVar();
    const q = vec2(p.x.sub(frame.x.add(frame.z).sub(wide).mul(0.5)).div(wide).mul(units), p.y.sub(foot.add(top).sub(size).mul(0.5)).div(size)).toVar();
    If(is(TYPE.lona), () => {
      q.y.addAssign(mid.mul(0.05).div(size));
    });
    const px = max(fw.x.mul(units).div(wide), fw.y.div(size)).toVar();
    const far = smoothstep(0.2, 0.55, px).toVar();
    const mean = t.gyeRect(q, vec4(0, 0, units, 1), vec2(px)).mul(select(painted, t.ink.y, t.ink.x)).toVar();
    const letter = mean.toVar();
    const rim = float(0).toVar();
    If(far.lessThan(1).and(q.x.greaterThan(-0.1)).and(q.x.lessThan(units.add(0.1))).and(q.y.greaterThan(-0.3)).and(q.y.lessThan(1.4)), () => {
      const away = gyeInk(q, letters, painted, named, start, row, px).toVar();
      letter.assign(mix(clamp(away.div(px).add(0.5), 0, 1), mean, far));
      const outlined = step(fract(luck.z.mul(7.3).add(luck.y)), t.extras.y).mul(step(kind, 3.5));
      rim.assign(clamp(away.add(0.075).div(px).add(0.5), 0, 1).mul(sub(1, far)).mul(outlined).mul(sub(1, letter)));
    });
    const contrast = select(dot(ink, vec3(0.2126, 0.7152, 0.0722)).greaterThan(0.3), vec3(0.03), vec3(0.85)).toVar();
    const written = max(letter, rim).toVar();
    color.assign(mix(mix(color, contrast, rim), ink, letter));
    alpha.assign(max(alpha, written.mul(inside)));

    // Lo que lo sujeta: el canto de la caja y los ojales de la lona.
    const near = sub(1, smoothstep(0.02, 0.05, max(fw.x, fw.y))).toVar();
    If(near.greaterThan(0).and(kind.lessThan(2.5)), () => {
      const inner = t.gyeRect(p, box.add(vec4(0.035, 0.035, -0.035, -0.035)), fw).toVar();
      const metal = inside.sub(inner).mul(step(kind, 1.5)).mul(near);
      color.assign(mix(color, select(is(TYPE.box), vec3(0.48, 0.49, 0.5), color.mul(0.55)), metal));
      If(is(TYPE.lona), () => {
        const side = select(across.lessThan(0.5), box.x.add(0.07), box.z.sub(0.07));
        const level = select(p.y.lessThan(box.y.add(box.w).mul(0.5)), box.y.add(0.06), box.w.sub(0.06));
        const eyelet = length(p.sub(vec2(side, level)));
        color.assign(mix(color, vec3(0.08), sub(1, smoothstep(0.016, fw.x.add(0.02), eyelet)).mul(near)));
      });
    });
    return vec4(color.mul(shade), alpha);
  });

  return { gyeSign };
}
