import * as THREE from 'three/webgpu';
import file from '../../config/grounds/surfaces.json';
import { materialLayer, sampleMaterial } from './materialArray';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import plants from '../../config/plants.json';
import type { PlantsConfig } from '../world/grounds/plants/format';
import { bounce } from './shading/grove';
import { film, lampSheen, soak } from './shading/rain';
import { type Node, once, tsl } from './tsl';

const { If, abs, atan, attribute, cameraViewMatrix, clamp, dFdx, dFdy, float, floor, fract, hash, int, max, mix, normalWorldGeometry, positionView, positionWorld, select, smoothstep, uv, varying, vec2, vec3, vec4 } = tsl;

interface Paving {
  layer: string;
  color: string;
  tint: number;
  bump: number;
  roughness: number;
  scale?: number;
  /** Franjas de otro color cada `every` m, de `width` m; `along`: a lo largo del paseo; `both`: en cuadrícula; `rays`: anillos cada `every` m y tantos rayos alrededor del `center` del nivel; `flags`: lajas irregulares de unos `every` m, y la franja es su junta. */
  bands?: { every: number; width: number; along: boolean; both?: boolean; rays?: number; flags?: boolean; color: string };
  /** Manchas de humedad y musgo, de unos `metres` m: se ven también de lejos. */
  stains?: { metres: number; amount: number; color: string };
}

const LIST = Object.values(file.list) as Paving[];
/** Cuántos vec4 ocupa cada superficie en la lista del shader. */
const STRIDE = 4;

/** Todo lo de cada superficie en una sola lista (cada una gasta un búfer del material). */
const table = once((_: object) =>
  tsl.uniformArray(
    LIST.flatMap((s) => {
      const c = new THREE.Color(s.color);
      // Una superficie lleva franjas o manchas: comparten su segundo color.
      const b = new THREE.Color(s.stains?.color ?? s.bands?.color ?? s.color);
      return [
        new THREE.Vector4(c.r, c.g, c.b, materialLayer(s.layer as never)),
        new THREE.Vector4(s.tint, s.bump, s.roughness, 1 / (s.scale ?? 1)),
        new THREE.Vector4(b.r, b.g, b.b, s.bands ? s.bands.width / 2 : 0),
        new THREE.Vector4(s.stains?.metres ?? s.bands?.every ?? 1, s.bands?.flags ? 3 : s.bands?.rays ? 2 : s.bands?.along ? 1 : 0, s.bands?.rays ?? (s.bands?.both ? 1 : 0), s.stains?.amount ?? 0),
      ];
    }),
    'vec4',
  ),
);

/** Azar 0…1 de una casilla (`salt` da valores distintos). */
const hash2 = (cell: Node, salt: number): Node => {
  const c = cell.sub(floor(cell.div(1024)).mul(1024));
  return hash(c.x.mul(1024).add(c.y).add(salt * 1048576));
};

const GROVE = (plants as unknown as PlantsConfig).look.grove;

/** Lista compartida por todos los pisos. */
const SHARED = {};

/**
 * Pisos, muros y bordes de los suelos propios (world/grounds/): adoquín, piedra, ladrillo, césped… de los
 * materiales con relieve, cada vértice con su superficie. `uv` = metros sobre la cara (en los pisos, x a lo
 * largo del paseo).
 */
class PavingMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PavingMaterial';
  }

  constructor() {
    super({ roughness: 1, metalness: 0 });
  }

  protected surface(): Surface {
    const info = table(SHARED);
    const row = int(varying(attribute('aSurface', 'float')).add(0.5)).mul(STRIDE).toVar();
    const base = info.element(row).toVar();
    const look = info.element(row.add(1)).toVar();
    const band = info.element(row.add(2)).toVar();
    const every = info.element(row.add(3)).toVar();
    const at = uv().toVar();
    const [dx, dy] = [dFdx(at).toVar(), dFdy(at).toVar()];
    const dist = positionView.z.negate().toVar();
    const color = base.rgb.toVar();
    // Franja: su borde se funde con el tamaño del píxel, para que de lejos no titile.
    const stripe = (metres: Node): Node => {
      const t = metres.div(every.x).toVar();
      const wide = abs(dFdx(metres)).add(abs(dFdy(metres))).mul(0.5).max(0.004).toVar();
      const off = abs(fract(t).sub(0.5)).mul(every.x);
      return smoothstep(band.w.sub(wide), band.w.add(wide), off).oneMinus();
    };
    const [across, along2] = [stripe(at.x).toVar(), stripe(at.y).toVar()];
    const striped = select(every.z.greaterThan(0.5), max(across, along2), select(every.y.greaterThan(0.5), along2, across)).toVar();
    // Rayos y anillos: `uv` cuenta desde el centro.
    If(every.y.greaterThan(1.5).and(every.y.lessThan(2.5)), () => {
      const away = at.length().toVar();
      const wide = dx.length().max(dy.length()).mul(0.7).max(0.004).toVar();
      const line = (off: Node): Node => smoothstep(band.w.sub(wide), band.w.add(wide), off).oneMinus();
      const step = float(Math.PI * 2).div(every.z).toVar();
      const ray = abs(fract(atan(at.y, at.x).div(step)).sub(0.5)).mul(step).mul(away);
      striped.assign(max(line(abs(fract(away.div(every.x)).sub(0.5)).mul(every.x)), line(ray).mul(tsl.step(every.x.mul(0.5), away))));
    });
    // Lajas: cada una es lo más cercano a un punto movido de su casilla; la junta, lo que queda a medias entre dos.
    If(every.y.greaterThan(2.5), () => {
      const p = at.div(every.x).toVar();
      const home = floor(p).toVar();
      const point = (cell: Node): Node => cell.add(vec2(hash2(cell, 0), hash2(cell, 1)).mul(0.76).add(0.12));
      const nearest = float(9).toVar();
      const to = vec2(0).toVar();
      const stone = vec2(0).toVar();
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const cell = home.add(vec2(i, j)).toVar();
          const away = point(cell).sub(p).toVar();
          const d = away.dot(away).toVar();
          If(d.lessThan(nearest), () => {
            nearest.assign(d);
            to.assign(away);
            stone.assign(cell);
          });
        }
      }
      const edge = float(9).toVar();
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          if (!i && !j) continue;
          const across2 = point(stone.add(vec2(i, j))).sub(p).sub(to).toVar();
          edge.assign(edge.min(to.add(across2.mul(0.5)).dot(across2.div(across2.length()))));
        }
      }
      const wide = dx.length().max(dy.length()).mul(0.7).max(0.008).toVar();
      striped.assign(smoothstep(band.w.sub(wide), band.w.add(wide), edge.mul(every.x)).oneMinus().mul(clamp(band.w.mul(4).div(wide), 0, 1)));
      color.mulAssign(hash2(stone, 2).mul(0.5).add(0.72));
      color.mulAssign(mix(vec3(1.06, 1, 0.9), vec3(1, 1, 0.98), hash2(stone, 3)));
    });
    color.assign(mix(color, band.rgb, striped.mul(tsl.step(1e-4, band.w))));
    // El mismo dibujo, enorme y estirado hacia abajo como lo que escurre, dice dónde está más oscuro o con musgo.
    If(every.w.greaterThan(0), () => {
      const wide = vec2(at.x.div(every.x), at.y.div(every.x.mul(2.2))).toVar();
      const grain = (k: number): Node => sampleMaterial(int(base.w.add(0.5)), wide.mul(k), { dx: dFdx(wide).mul(k), dy: dFdy(wide).mul(k) }).tint.g;
      const [large, small] = [grain(1).toVar(), grain(3.7).toVar()];
      color.mulAssign(mix(1, large.mul(0.6).add(small.mul(0.4)).clamp(0.35, 1.7), every.w));
      color.assign(mix(color, band.rgb, smoothstep(0.95, 0.45, large.mul(0.7).add(small.mul(0.3))).mul(every.w)));
    });
    const normal = normalWorldGeometry.toVar();
    const rough = look.z.toVar();
    const occlusion = float(1).toVar();
    // Ejes del dibujo sobre la cara, de cómo cambian la posición y los metros entre píxeles vecinos.
    const [px, py] = [dFdx(positionWorld).toVar(), dFdy(positionWorld).toVar()];
    const det = dx.x.mul(dy.y).sub(dy.x.mul(dx.y)).toVar();
    const along = px.mul(dy.y).sub(py.mul(dx.y)).mul(tsl.sign(det)).toVar();
    const up = py.mul(dx.x).sub(px.mul(dy.x)).mul(tsl.sign(det)).toVar();
    If(dist.lessThan(FAR), () => {
      const m = sampleMaterial(int(base.w.add(0.5)), at.mul(look.w), { dx: dx.mul(look.w), dy: dy.mul(look.w) });
      const fade = smoothstep(FAR / 2, FAR, dist).oneMinus().toVar();
      color.mulAssign(mix(vec3(1), m.tint, look.x.mul(fade)).max(0.05));
      const slope = m.slope.mul(look.y).mul(fade).toVar();
      normal.assign(normal.add(along.div(max(along.length(), 1e-6)).mul(slope.x)).add(up.div(max(up.length(), 1e-6)).mul(slope.y)).normalize());
      rough.assign(rough.mul(mix(1, m.roughness.mul(0.35).add(0.72), fade)).clamp(0.45, 1));
      occlusion.assign(mix(1, m.occlusion, fade));
    });
    return {
      ...soak(color, rough, film.on.paving),
      emissive: lampSheen(film.on.paving),
      normal: cameraViewMatrix.mul(vec4(normal, 0)).xyz.normalize(),
      ambient: ({ indirectDiffuse, indirectSpecular }: { indirectDiffuse: Node; indirectSpecular: Node }) => {
        indirectDiffuse.addAssign(bounce(GROVE).mul(tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution })));
        indirectDiffuse.mulAssign(occlusion);
        indirectSpecular.mulAssign(occlusion);
      },
    };
  }
}

/** Desde aquí (m) el piso es de un solo color: el dibujo ya no se distingue. */
const FAR = 90;

let shared: PavingMaterial | null = null;
/** El material de todos los suelos propios (uno solo). */
export const pavingMaterial = (): THREE.Material => (shared ??= new PavingMaterial()) as unknown as THREE.Material;

/** Índice de una superficie en el atributo `aSurface`. */
export const pavingIndex = (name: string): number => {
  const k = Object.keys(file.list).indexOf(name);
  if (k < 0) throw new Error(`config/grounds/surfaces.json no tiene la superficie "${name}"`);
  return k;
};
