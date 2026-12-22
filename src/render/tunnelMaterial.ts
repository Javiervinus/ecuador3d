import * as THREE from 'three/webgpu';
import cfg from '../../config/tunnels.json';
import { nightLight } from './nightLight';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { type Node, once, tsl } from './tsl';

const { Fn, If, abs, attribute, exp, float, floor, fract, fwidth, max, min, mix, select, smoothstep, sin, vec3, varying } = tsl;

/** Qué dibujo lleva cada cara. */
export const LOOK = { plain: 0, road: 1, wall: 2, glow: 3 } as const;

/** Lugar en el túnel: metros desde la boca de entrada, a la derecha del eje y sobre el piso, y el dibujo. */
const at = varying(attribute('aTube', 'vec4'));
/** Normal en el marco del túnel (a lo largo, al costado, arriba) y largo del túnel. */
const facing = varying(attribute('aFacing', 'vec4'));
const paint = varying(attribute('aPaint', 'vec3'));

const color = (hex: string): Node => {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
};
const L = cfg.light;
const S = cfg.section;

/** 1 al aire libre; adentro cae con los metros hasta la boca más cercana. */
const daylight = (): Node => {
  const inside = min(at.x, facing.w.sub(at.x));
  return select(inside.lessThan(0), float(1), exp(inside.div(-L.day)));
};

/** Luz de las dos filas de luminarias en este punto (relativa). */
const lamps = once((_: object) =>
  Fn(() => {
    const n = facing.xyz.normalize().toVar();
    const inside = min(at.x, facing.w.sub(at.x)).toVar();
    const near = floor(at.x.div(L.every)).add(0.5).mul(L.every).toVar();
    const sum = float(L.bounce).toVar();
    for (const k of [-1, 0, 1]) {
      const along = near.add(k * L.every).sub(at.x);
      for (const side of [-L.side, L.side]) {
        const to = vec3(along, float(side).sub(at.y), float(L.height).sub(at.z)).toVar();
        const d2 = max(to.dot(to), 0.3).toVar();
        const d = d2.sqrt();
        // Alumbran hacia abajo y concentrado: manchas en la calzada y las paredes, y el techo casi negro.
        const beam = max(to.z, 0).div(d).pow(L.focus);
        sum.addAssign(max(n.dot(to), 0).div(d).mul(beam).div(d2).mul(L.power));
      }
    }
    sum.mulAssign(mix(1, 1 + L.entrance.gain, smoothstep(L.entrance.metres + 8, L.entrance.metres - 8, inside)));
    return sum.mul(smoothstep(-1, 3, inside));
  })(),
);

/** Por dentro y por fuera de los túneles: hormigón, calzada, paredes pintadas y luminarias. */
class TunnelMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'TunnelMaterial';
  }

  constructor() {
    super({ roughness: 0.9, metalness: 0 });
  }

  protected surface(): Surface {
    const tone = paint.toVar();
    const wide = fwidth(at.xyz).toVar();
    const grain = (k: number): Node => sin(at.x.mul(k).add(sin(at.z.mul(k * 1.7)).mul(1.3))).mul(sin(at.y.mul(k * 1.3).add(at.z.mul(k * 0.7)))).mul(0.5);
    const line = (off: Node, half: Node, soft: Node): Node => smoothstep(half.add(soft), half.sub(soft).max(0), abs(off));
    const look = at.w.add(0.5).floor().toVar();
    const rough = float(0.9).toVar();
    If(look.equal(LOOK.road), () => {
      const lane = at.y.add((S.lanes * S.lane) / 2).div(S.lane).toVar();
      const inLane = abs(fract(lane).sub(0.5)).toVar();
      // Huellas de llanta a cada lado del centro del carril, y juntas de las losas.
      tone.mulAssign(mix(1, 0.72, smoothstep(0.13, 0.02, abs(inLane.sub(0.26)))));
      tone.mulAssign(grain(0.31).mul(0.1).add(1));
      tone.mulAssign(line(fract(at.x.div(4.5)).sub(0.5).mul(4.5), float(0.012), wide.x.mul(0.7).add(0.004)).mul(0.3).oneMinus());
      const edge = float((S.lanes * S.lane) / 2);
      const soft = wide.y.mul(0.7).add(0.004).toVar();
      const between = line(fract(lane.add(0.5)).sub(0.5).mul(S.lane), float(0.06), soft).mul(abs(at.y).lessThan(edge.sub(1)).select(1, 0));
      const dash = smoothstep(0.02, 0.05, abs(fract(at.x.div(9)).sub(0.5)).sub(0.2)).oneMinus();
      const border = line(abs(at.y).sub(edge), float(0.06), soft);
      tone.assign(mix(tone, vec3(0.62), max(between.mul(dash), border).mul(0.85)));
    });
    If(look.equal(LOOK.wall), () => {
      const high = at.z.toVar();
      const top = smoothstep(cfg.wall.painted - 0.03, cfg.wall.painted + 0.03, high);
      const dirt = smoothstep(1.7, 0.1, high.add(grain(0.23).mul(0.9)).add(grain(1.9).mul(0.2)));
      tone.mulAssign(grain(0.17).mul(0.14).add(1));
      tone.assign(mix(tone, color(cfg.colors.dirt), dirt.mul(0.75)));
      const joint = line(fract(at.x.div(cfg.wall.joint)).sub(0.5).mul(cfg.wall.joint), float(0.02), wide.x.mul(0.7).add(0.004));
      tone.mulAssign(joint.mul(0.55).oneMinus());
      tone.assign(mix(tone, color(cfg.colors.ceiling), top));
    });
    const glow = look.equal(LOOK.glow);
    const open = daylight().toVar();
    const light = lamps(cfg).mul(color(L.color));
    // De noche la imagen se abre más: la misma luz se vería el doble de fuerte.
    const lit = tone.mul(light).mul(0.32).mul(mix(1, L.night, nightLight.uLightsOn));
    return {
      color: select(glow, vec3(0), tone),
      roughness: rough,
      emissive: select(glow, paint.mul(L.glow), lit),
      // Adentro no llega la luz de los postes del cerro de encima.
      above: max(at.z, 0).add(select(facing.w.greaterThan(0), max(min(at.x, facing.w.sub(at.x)), 0).mul(1.5), float(0))),
      sunlit: () => select(min(at.x, facing.w.sub(at.x)).greaterThan(0).and(facing.w.greaterThan(0)), open.mul(0.25), float(1)),
      ambient: ({ indirectDiffuse, indirectSpecular }: { indirectDiffuse: Node; indirectSpecular: Node }) => {
        indirectDiffuse.mulAssign(open);
        indirectSpecular.mulAssign(open);
      },
    };
  }
}

export const tunnelMaterial = once((_: object): TunnelMaterial => new TunnelMaterial());
