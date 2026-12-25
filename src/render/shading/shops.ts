import { SHOP_KIND_TEXELS, SHOP_KIT } from '../shopKit';
import { type Node, tsl } from '../tsl';
import { repeatUpTo } from '../unroll';

const { Fn, If, abs, clamp, float, floor, fract, int, ivec2, length, max, min, mix, property, select, smoothstep, step, sub, uint, uvec2, vec2, vec3, vec4 } = tsl;

/** Texels de una franja (ver `band` en render/shopKit.ts). */
const BAND = { size: 0, item: 1, shape: 2, paint: 3, accent: 4, back: 5, edge: 6, place: 7, mean: 8, run: 9 } as const;

interface Tools {
  /** La textura de render/shopKit.ts y los tubos del techo (cada cuánto, ancho). */
  kit: Node;
  tubes: Node;
  sideFace: Node;
  floorFace: Node;
  ceilingFace: Node;
  gyeFacHash: Node;
  gyeSpan: Node;
  gyeStripes: Node;
  gyeRoom: Node;
}

/**
 * Un local por dentro: el cuarto y, adelante, los planos de su tipo (muebles, colgantes, gente), que
 * se corren con la mirada. Todo sale de la misma cuenta, una cuadrícula de siluetas: las franjas de las
 * paredes son la última. Lo que no alcanza a verse se promedia (sin centelleo).
 */
export function shopInterior({ kit, tubes, sideFace, floorFace, ceilingFace, gyeFacHash, gyeSpan, gyeStripes, gyeRoom }: Tools) {
  /** Ancho de un píxel después de `t` metros de rayo, si a `camDist` metros es `pixel`. */
  const wider = (pixel: Node, camDist: Node, t: Node): Node => pixel.mul(t.div(max(camDist, 1)).add(1));
  const texel = (at: Node): Node => {
    const i = uint(at).toVar();
    return kit.load(ivec2(uvec2(i.bitAnd(uint(SHOP_KIT.width - 1)), i.shiftRight(uint(Math.log2(SHOP_KIT.width))))));
  };

  /** Texel `n` de los datos generales de un tipo. */
  const shopHead = (kind: Node, n: number): Node => texel(int(kind).mul(SHOP_KIND_TEXELS).add(n));

  // Desde (p, frente) hacia d, un local de ancho y alto `size`: su luz. `aa` = ancho del píxel en el frente.
  const gyeShopInside = Fn(([kind, front, d, size, rnd, pixel, camDist]: Node[]) => {
    // Calculados aquí: adentro de un `If` quedarían en cero para la otra rama.
    const p = front.toVar();
    const aa = pixel.toVar();
    const head = int(kind).mul(SHOP_KIND_TEXELS).toVar();
    const wallA = texel(head).toVar();
    const wallB = texel(head.add(1)).toVar();
    const ground = texel(head.add(2)).toVar();
    const plan = texel(head.add(3)).toVar();
    const room = vec3(size, plan.z.mul(rnd.y.mul(0.3).add(0.85))).toVar();
    const hit = property('vec3');
    const face = property('float');
    // Asignado, no solo llamado: si nadie usa su resultado, la llamada se pierde.
    const box = vec4(0).toVar();
    box.assign(gyeRoom(p, d, room, rnd, hit, face));
    const reach = length(hit.sub(vec3(p, 0))).toVar();
    const wide = (t: Node): Node => wider(aa, camDist, t);
    const own = fract(rnd.mul(vec3(5.3, 9.1, 13.7)).add(0.19)).toVar();
    const flip = own.x.greaterThan(0.5).toVar();

    // El cuarto: paredes del tipo, piso y cielo raso con sus tubos.
    const c = mix(wallA.rgb, wallB.rgb, rnd.z).toVar();
    const onWall = float(1).toVar();
    If(face.equal(ceilingFace), () => {
      onWall.assign(0);
      c.assign(mix(c.mul(0.8), vec3(1.5), gyeStripes(hit.x.add(rnd.x), tubes.x, tubes.y, wide(reach)).mul(wallA.w)));
    }).ElseIf(face.equal(floorFace), () => {
      onWall.assign(0);
      c.assign(ground.rgb.mul(sub(1, box.w.mul(0.35))));
    }).ElseIf(face.equal(sideFace), () => {
      c.mulAssign(0.84);
    });

    const res = vec3(0).toVar();
    const left = float(1).toVar();
    const planes = int(wallB.w).toVar();
    // Funciones del shader con lo que se repite: escrito una vez y llamado por cada plano. Se arman con cada programa, y no
    // una vez para todos, porque leen la textura del suyo.
    /**
     * Una franja (cuadrícula de siluetas) en el punto `q` de su plano: color ya multiplicado por lo que tapa y, en el alfa, cuánto
     * tapa. `at` es su primer texel; `span`, desde dónde y de qué ancho; `px`, el ancho del píxel ahí; `shown`, si está; `onTop`,
     * si se ve su cara de arriba; `away`, a qué parte del fondo queda; `turn`, el azar de su pared.
     */
    const strip = Fn(([at, q, span, px, shown, onTop, away, rnd, turn, favorite]: Node[]) => {
      const out = vec4(0).toVar();
      const area = texel(at).toVar();
      const x = q.x.sub(span.x).toVar();
      const cover = gyeSpan(x, float(0), span.y, px).mul(gyeSpan(q.y, area.x, area.y, px)).mul(shown).toVar();
      If(cover.greaterThan(0), () => {
        // Celdas enteras a lo ancho: ninguna queda cortada.
        const cw = span.y.div(max(floor(span.y.div(area.z).add(0.5)), 1)).toVar();
        const blur = smoothstep(0.35, 0.85, px.div(min(cw, area.w))).toVar();
        const mean = texel(at.add(BAND.mean)).toVar();
        const rgb = mean.rgb.toVar();
        const alpha = mean.w.toVar();
        // Las siluetas, solo si se distinguen.
        If(blur.lessThan(1), () => {
          const item = texel(at.add(BAND.item)).toVar();
          const shape = texel(at.add(BAND.shape)).toVar();
          const paint = texel(at.add(BAND.paint)).toVar();
          const accent = texel(at.add(BAND.accent)).toVar();
          const back = texel(at.add(BAND.back)).toVar();
          const edge = texel(at.add(BAND.edge)).toVar();
          const run = texel(at.add(BAND.run)).toVar();
          const grid = vec2(x.div(cw), q.y.sub(area.x).div(area.w)).toVar();
          const cell = floor(grid).toVar();
          const f = grid.sub(cell).toVar();
          const salt = vec2(rnd.y.mul(71).add(turn), rnd.z.mul(53).add(float(at).mul(1.7))).toVar();
          const h = gyeFacHash(cell.add(salt)).toVar();
          const lot = gyeFacHash(vec2(floor(cell.x.div(run.x)), cell.y).add(salt.yx)).toVar();
          const iw = cw.mul(0.5).mul(item.x.sub(item.y.mul(h.x))).toVar();
          const ih = area.w.mul(item.z.sub(item.w.mul(h.y))).toVar();
          const cx = abs(f.x.sub(0.5)).mul(cw).toVar();
          const cy = f.y.mul(area.w).toVar();
          const hang = shape.w.greaterThan(0.5).toVar();
          const foot = select(hang, area.w.sub(ih).sub(accent.w), accent.w).toVar();
          // Medio ancho de la silueta a esta altura: cuerpo, hueco, y lo de otro color con el suyo.
          const row = clamp(cy.sub(foot).div(max(ih, 1e-3)), 0, 1).mul(SHOP_KIT.rows - 1).toVar();
          const first = int(shape.x).add(int(min(lot.y.mul(shape.y), shape.y.sub(1))).mul(SHOP_KIT.rows)).add(int(min(row, SHOP_KIT.rows - 2))).toVar();
          const sides = mix(texel(first), texel(first.add(1)), min(row.sub(floor(min(row, SHOP_KIT.rows - 2))), 1)).mul(iw).toVar();
          const inked = clamp(vec2(sides.x, sides.z).sub(cx).div(px).add(0.5), 0, 1).mul(clamp(cx.sub(vec2(sides.y, sides.w)).div(px).add(0.5), 0, 1)).toVar();
          inked.mulAssign(gyeSpan(cy, foot, foot.add(ih), px).mul(step(fract(h.x.mul(7.31).add(h.z)), shape.z)));
          const color = int(min(select(lot.z.lessThan(paint.w), favorite, lot.x).mul(paint.y), paint.y.sub(1))).toVar();
          const tone = texel(int(paint.x).add(color)).rgb.mul(h.z.mul(0.34).add(0.83)).mul(paint.z).toVar();
          rgb.assign(back.rgb);
          alpha.assign(back.w);
          rgb.assign(mix(rgb, tone, inked.x.div(max(inked.x.add(alpha.mul(sub(1, inked.x))), 1e-3))));
          alpha.assign(max(alpha, inked.x));
          rgb.assign(mix(rgb, accent.rgb, inked.y));
          alpha.assign(max(alpha, inked.y));
          rgb.mulAssign(sub(1, smoothstep(0.4, 1, f.y).mul(run.z)));
          const rail = select(hang, gyeSpan(cy, area.w.sub(accent.w), area.w, px), gyeSpan(cy, float(0), accent.w, px)).toVar();
          rail.assign(max(rail, gyeStripes(x, cw.mul(run.y), float(0.05), px).mul(step(run.y, 999))));
          rgb.assign(mix(rgb, edge.rgb, max(rail, onTop)));
          alpha.assign(max(alpha, rail));
          rgb.assign(mix(rgb, mean.rgb, blur));
          alpha.assign(mix(alpha, mean.w, blur));
        });
        alpha.mulAssign(cover);
        out.assign(vec4(rgb.mul(alpha).mul(sub(1, away.mul(0.3))), alpha));
      });
      return out;
    }, { at: 'int', q: 'vec2', span: 'vec2', px: 'float', shown: 'float', onTop: 'float', away: 'float', rnd: 'vec3', turn: 'float', favorite: 'float', return: 'vec4' });
    /** El plano `at` del local (muebles, colgantes, gente) por el rayo `d` que entra en `p`; `turn` cambia su azar y `flip` lo da vuelta. */
    const plane = Fn(([at, p, d, room, rnd, turn, pixel, camDist, flip, favorite]: Node[]) => {
      const place = texel(at.add(BAND.place)).toVar();
      const extent = texel(at).toVar();
      const luck = gyeFacHash(vec2(rnd.x.mul(83).add(turn), rnd.y.mul(47))).toVar();
      const z = min(place.x.mul(luck.y.mul(0.3).add(0.85)), room.z.sub(0.05)).toVar();
      const t = z.div(d.z).toVar();
      const q = p.add(d.xy.mul(t)).toVar();
      const onTop = float(0).toVar();
      // Por encima del borde se puede ver la cara de arriba (mostrador, mesa, góndola).
      const thick = texel(at.add(BAND.edge)).w.toVar();
      If(thick.greaterThan(0).and(q.y.greaterThan(extent.y)).and(d.y.lessThan(0)), () => {
        const down = p.y.sub(extent.y).div(d.y.negate()).toVar();
        If(down.mul(d.z).lessThan(z.add(thick)), () => {
          t.assign(down);
          q.assign(vec2(p.x.add(d.x.mul(down)), extent.y.sub(0.002)));
          onTop.assign(1);
        });
      });
      If(flip.greaterThan(0.5), () => {
        q.x.assign(room.x.sub(q.x));
      });
      const w = select(place.w.lessThan(0), place.w.negate(), place.w.mul(room.x)).toVar();
      const x0 = place.z.mul(select(place.w.lessThan(0), max(room.x.sub(w), 0), room.x)).toVar();
      return strip(at, q, vec2(x0, w), wider(pixel, camDist, t), step(luck.x, place.y), onTop, t.mul(d.z).div(room.z), rnd, float(0), favorite);
    }, { at: 'int', p: 'vec2', d: 'vec3', room: 'vec3', rnd: 'vec3', turn: 'float', pixel: 'float', camDist: 'float', flip: 'float', favorite: 'float', return: 'vec4' });
    /** Pinta detrás de lo que ya hay, si algo se alcanza a ver. */
    const behind = (seen: () => Node): void => {
      If(left.greaterThanEqual(0.01), () => {
        const s = seen().toVar();
        res.addAssign(s.rgb.mul(left));
        left.mulAssign(sub(1, s.a));
      });
    };
    // De adelante hacia atrás, hasta que nada de lo que sigue se ve; al fondo, las paredes.
    repeatUpTo(SHOP_KIT.layers, planes, (k) => {
      behind(() => plane(head.add(SHOP_KIT.head + (k + SHOP_KIT.walls) * SHOP_KIT.band), p, d, room, rnd, float(k * 7), aa, camDist, flip.toFloat(), own.y));
    });
    behind(() => {
      const at = head.add(SHOP_KIT.head).add(int(step(plan.x, hit.y).add(step(plan.y, hit.y))).mul(SHOP_KIT.band)).toVar();
      const side = face.equal(sideFace).toVar();
      const shown = onWall.toVar();
      If(side, () => {
        shown.mulAssign(texel(at.add(BAND.place)).x);
      });
      // De refilón, las paredes de los costados se comprimen a lo largo.
      const px = wide(reach).mul(select(side, max(abs(d.z).div(max(abs(d.x), 0.05)), 1), 1));
      return strip(at, vec2(select(side, hit.z, hit.x), hit.y), vec2(0, select(side, room.z, room.x)), px, shown, float(0), reach.mul(d.z).div(room.z), rnd, face.mul(29), own.y);
    });
    res.addAssign(c.mul(left).mul(sub(1, box.w.mul(0.3))));
    return res.mul(ground.w);
  });

  /** Color `n` de una lista que empieza en el texel `first`. */
  const kitColor = (first: number, n: Node): Node => texel(int(n).add(first)).rgb;

  return { gyeShopInside, shopHead, kitColor };
}
