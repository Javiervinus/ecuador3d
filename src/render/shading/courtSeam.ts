import { COURT_SEAM } from '../../formats/ground';
import { type Node, tsl } from '../tsl';
import { repeat } from '../unroll';

const { If, abs, clamp, dot, floor, fract, length, max, min, normalize, select, step, vec2, vec4 } = tsl;

export interface CourtMaps {
  t3: Node;
  t4: Node;
  /** Texeles por lado, con el borde. */
  side: Node;
  /** Metros de un texel. */
  metre: Node;
}

/**
 * Entre dos canchas pegadas, corrige lo leído de T3 y T4 en `cell` (texeles desde la esquina del tramo): de cada uno de los
 * cuatro texeles de alrededor saca el lugar exacto del punto en la cancha de ese texel, y se queda con la que lo contiene.
 * Mezclados, esos cuatro recorren una cancha entera en un metro (ver world/streets/courtSeams.ts).
 */
export function courtSeam({ t3: map3, t4: map4, side, metre }: CourtMaps, cell: Node, t3: Node, t4: Node): void {
  const load = (map: Node, at: Node): Node => map.load(tsl.ivec2(at));
  // Lo marcado está a menos de dos texeles del borde: el interior de la cancha no paga la lectura de abajo.
  If(t3.y.lessThan(metre).and(t3.y.greaterThan(metre.mul(-2.0))), () => {
    If(fract(load(map3, floor(cell.add(1.0))).z).greaterThan(COURT_SEAM / 2), () => {
      const at = cell.add(0.5).toVar();
      const corner = floor(at).toVar();
      const FAR = 1e3;
      // La cancha más cercana y la que le sigue: su marco en este punto, cuánto falta para entrar por el lado que más y por el que menos.
      const [frame, other] = [vec4(0).toVar(), vec4(0).toVar()];
      const [gap, gapOther] = [vec2(FAR).toVar(), vec2(FAR).toVar()];
      const owner = corner.toVar();
      // Cuánto falta para el piso de la que esté más cerca: su contorno, que no es el de las líneas.
      const edge = tsl.float(FAR).toVar();
      repeat(4, (k) => {
        const [i, j] = [k % 2, k >> 1];
        const texel = corner.add(vec2(i, j)).toVar();
        const here = load(map4, texel).toVar();
        // El eje de la cancha sale de comparar con el texel de afuera, si es de la misma: ahí el marco cambia lo que mide un texel.
        const next = (x: number, y: number): Node => {
          const there = load(map4, clamp(texel.add(vec2(x, y)), vec2(0), vec2(side.sub(1.0))));
          const turn = there.sub(here).div(metre.mul(x + y)).toVar();
          return turn.mul(step(abs(length(turn).sub(1.0)), 0.15));
        };
        const [along, across] = [next(i * 2 - 1, 0), next(0, j * 2 - 1)].map((n) => n.toVar());
        const axis = vec2(along.x.add(across.y), across.x.sub(along.y)).toVar();
        If(dot(axis, axis).greaterThan(0.5), () => {
          axis.assign(normalize(axis));
          const d = at.sub(texel).mul(metre).toVar();
          const now = vec4(here.xy.add(vec2(dot(d, axis), d.y.mul(axis.x).sub(d.x.mul(axis.y)))), here.zw).toVar();
          const over = abs(now.xy).sub(now.zw).toVar();
          const left = vec2(max(over.x, over.y), min(over.x, over.y)).toVar();
          edge.assign(min(edge, left.x.add(load(map3, texel).y).sub(max(abs(here.x).sub(here.z), abs(here.y).sub(here.w)))));
          const same = length(now.sub(frame)).lessThan(0.3).toVar();
          If(left.x.lessThan(gap.x), () => {
            other.assign(select(same, other, frame));
            gapOther.assign(select(same, gapOther, gap));
            frame.assign(now);
            gap.assign(left);
            owner.assign(texel);
          }).ElseIf(same.not().and(left.x.lessThan(gapOther.x)), () => {
            other.assign(now);
            gapOther.assign(left);
          });
        });
      });
      If(gap.x.lessThan(FAR / 2), () => {
        const mine = load(map3, owner).toVar();
        t4.assign(frame);
        t3.z.assign(floor(mine.z));
        If(max(gap.y, gapOther.y).lessThan(0.0), () => {
          // Si casi se tocan, el piso no se corta entre las dos. Si no, llega hasta el contorno: lo leído mezcla las dos, y una franja
          // más angosta que dos texeles saldría a pedazos.
          t3.y.assign(select(fract(mine.z).greaterThan(COURT_SEAM * 1.5), metre.negate(), max(t3.y, edge)));
        });
      });
    });
  });
}
