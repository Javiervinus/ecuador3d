import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';

type TreesConfig = GameConfig['trees'];
type Random = () => number;

/** Azar estable: la misma semilla da siempre el mismo árbol. */
function randomFrom(seed: number): Random {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Dirección `k` de `count` repartidas parejo por la esfera (espiral de Fibonacci), con algo de azar. */
function spread(k: number, count: number, random: Random, jitter: number): THREE.Vector3 {
  const y = 1 - (2 * (k + 0.5)) / count;
  const ring = Math.sqrt(1 - y * y);
  const turn = GOLDEN * k + (random() - 0.5) * jitter;
  return new THREE.Vector3(Math.cos(turn) * ring, y, Math.sin(turn) * ring).normalize();
}

/** Dirección al azar en toda la esfera. */
function anyDirection(random: Random): THREE.Vector3 {
  const y = random() * 2 - 1;
  const ring = Math.sqrt(1 - y * y);
  const turn = random() * Math.PI * 2;
  return new THREE.Vector3(Math.cos(turn) * ring, y, Math.sin(turn) * ring);
}

/** Lleva una dirección al contorno de la copa: más lleno que una elipse y con la base más plana. */
function toOutline(v: THREE.Vector3, shape: TreesConfig['canopyShape']): THREE.Vector3 {
  const across = Math.hypot(v.x, v.z);
  const full = Math.pow(Math.pow(across, shape.fullness) + Math.pow(Math.abs(v.y), shape.fullness), -1 / shape.fullness);
  v.multiplyScalar(full);
  if (v.y < 0) v.y *= shape.bottom;
  return v;
}

/**
 * Tronco lejano, en unidades de su radio (a lo ancho) y del alto hasta el centro de la copa (a lo
 * alto), como lo escala cada instancia: un cilindro de radio 1 en la base que se afina a `trunkTaper`.
 */
export function trunkGeometry(cfg: TreesConfig): THREE.BufferGeometry {
  const plain = new THREE.CylinderGeometry(cfg.trunkTaper, 1, 1, 5, 1, true);
  plain.translate(0, 0.5, 0);
  return plain;
}

/** Números por vértice de una copa: posición, normal, uv, aCenter (4) y aLeaf (4). */
const CROWN_STRIDE = 16;

/** Una masa de hojas (coordenadas de la copa: radio 1). */
interface Cluster {
  center: THREE.Vector3;
  radius: number;
}

/** Va juntando los vértices de un árbol en un solo búfer. */
class CrownBuilder {
  readonly data: number[] = [];
  readonly index: number[] = [];

  vertex(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, center: THREE.Vector3, cluster: number, leaf: number[]): number {
    this.data.push(p.x, p.y, p.z, n.x, n.y, n.z, u, v, center.x, center.y, center.z, cluster, ...leaf);
    return this.data.length / CROWN_STRIDE - 1;
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    // Un solo búfer: WebGPU acepta ocho por dibujo y las instancias ya usan varios.
    const buffer = new THREE.InterleavedBuffer(new Float32Array(this.data), CROWN_STRIDE);
    const fields: [string, number][] = [['position', 3], ['normal', 3], ['uv', 2], ['aCenter', 4], ['aLeaf', 4]];
    let offset = 0;
    for (const [name, size] of fields) {
      geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
      offset += size;
    }
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Cuánta luz del cielo llega a un punto de la copa, según las masas de hojas que tiene alrededor. */
function openness(p: THREE.Vector3, clusters: Cluster[], rays: THREE.Vector3[], density: number): number {
  const to = new THREE.Vector3();
  let light = 0;
  let total = 0;
  for (const ray of rays) {
    let leaves = 0;
    for (const { center, radius } of clusters) {
      to.subVectors(center, p);
      const along = to.dot(ray);
      const half2 = radius * radius - (to.lengthSq() - along * along);
      if (half2 <= 0) continue;
      const half = Math.sqrt(half2);
      leaves += Math.max(along + half, 0) - Math.max(along - half, 0);
    }
    // El cielo de arriba alumbra más que el del horizonte.
    const weight = 0.6 + 0.4 * ray.y;
    light += weight * Math.exp(-density * leaves);
    total += weight;
  }
  return light / total;
}

/** Las masas de hojas de la copa: las mismas de cerca y de lejos, para pasar de una a otra sin salto. */
function clustersOf(cfg: TreesConfig): { clusters: Cluster[]; rays: THREE.Vector3[] } {
  const shape = cfg.canopyShape;
  const random = randomFrom(shape.seed);
  const between = ([a, b]: number[]): number => THREE.MathUtils.lerp(a, b, random());
  const clusters = Array.from({ length: shape.clusters }, (_, k) => ({
    center: toOutline(spread(k, shape.clusters, random, 0.6), shape).multiplyScalar(between(shape.place)),
    radius: between(shape.radius),
  }));
  // La del medio: sin ella, desde arriba se ve el suelo a través de la copa.
  clusters.push({ center: new THREE.Vector3(0, shape.core.height, 0), radius: shape.core.radius });
  return { clusters, rays: Array.from({ length: shape.lightRays }, (_, k) => spread(k, shape.lightRays, random, 0)) };
}

/** Tarjetas con ramas pintadas (`cells`: qué dibujos de la textura usan), repartidas alrededor de las masas. */
function addLeaves(out: CrownBuilder, cfg: TreesConfig, look: TreesConfig['crown']['near'], cells: number[], clusters: Cluster[], rays: THREE.Vector3[]): void {
  const random = randomFrom(look.seed);
  const between = ([a, b]: number[]): number => THREE.MathUtils.lerp(a, b, random());
  const across = cfg.leafTexture.cells;
  const corner = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const side = new THREE.Vector3();
  const top = new THREE.Vector3();
  const face = new THREE.Vector3();
  for (let k = 0; k < look.cards; k++) {
    const c = k % clusters.length;
    const { center, radius } = clusters[c];
    // Hacia afuera de su masa, y más de esas hacia afuera de la copa: es lo que se ve.
    const dir = anyDirection(random).addScaledVector(center, look.outward / center.length()).normalize();
    const at = dir.clone().multiplyScalar(radius * between(look.place)).add(center);
    face.copy(dir).addScaledVector(anyDirection(random), look.tumble).normalize();
    side.crossVectors(face, anyDirection(random)).normalize();
    top.crossVectors(face, side);
    const half = between(look.size) / 2;
    const turn = random();
    const cell = cells[Math.floor(random() * cells.length)];
    const base = out.data.length / CROWN_STRIDE;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      corner.copy(at).addScaledVector(side, (u * 2 - 1) * half).addScaledVector(top, (v * 2 - 1) * half);
      // La normal es la de la masa, no la de la tarjeta: se iluminan juntas, como un bulto.
      normal.subVectors(corner, center).divideScalar(radius).multiplyScalar(1 - look.wholeNormal);
      normal.addScaledVector(corner, look.wholeNormal / Math.max(corner.length(), 0.3)).normalize();
      const light = openness(corner, clusters, rays, cfg.canopyShape.density);
      out.vertex(corner, normal, ((cell % across) + u) / across, (Math.floor(cell / across) + v) / across, at, c, [light, turn, 0, 1]);
    }
    out.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * Copa cercana, en coordenadas de la copa (radio 1, centro en el origen): tarjetas con ramas de hojas
 * pintadas (`leafTexture`) y el tronco abierto en ramas que llegan hasta las masas de hojas.
 *
 * aCenter: centro de la tarjeta (de ahí nace y ahí se encoge) o del tubo, y su masa. aLeaf, en las
 * hojas: luz que recibe (0…1), turno en que se encoge al alejarse (0…1), 0, 1. En la madera: luz, −1,
 * su altura en el tronco (0 = suelo, 1 = centro de la copa) y cuánto sigue a la copa en vez de al
 * tronco: el alto del tronco cambia con cada árbol.
 */
export function crownGeometry(cfg: TreesConfig): THREE.BufferGeometry {
  const { clusters, rays } = clustersOf(cfg);
  const out = new CrownBuilder();
  const { cells, clumps } = cfg.leafTexture;
  addWood(out, cfg, clusters, rays);
  addLeaves(out, cfg, cfg.crown.near, Array.from({ length: cells * cells - clumps }, (_, k) => k), clusters, rays);
  return out.build();
}

/** Copa lejana: pocas tarjetas grandes con los dibujos más tupidos, alrededor de las mismas masas. */
export function canopyGeometry(cfg: TreesConfig): THREE.BufferGeometry {
  const { clusters, rays } = clustersOf(cfg);
  const out = new CrownBuilder();
  const { cells, clumps } = cfg.leafTexture;
  addLeaves(out, cfg, cfg.crown.far, Array.from({ length: clumps }, (_, k) => cells * cells - 1 - k), clusters, rays);
  return out.build();
}

/** Tronco y ramas: tubos que se afinan, con una curva suave, del suelo a las masas de hojas. */
function addWood(out: CrownBuilder, cfg: TreesConfig, clusters: Cluster[], rays: THREE.Vector3[]): void {
  const wc = cfg.wood;
  const random = randomFrom(wc.seed);
  const width = cfg.trunkRadius;
  const up = new THREE.Vector3(0, 1, 0);
  interface Stop {
    /** Punto en la copa (x y z sirven siempre; y, según `free`). */
    at: THREE.Vector3;
    radius: number;
    height: number;
    free: number;
  }
  // El tronco mide lo que mida cada árbol: aquí, para las normales y la luz, uno típico.
  const typical = (s: Stop): THREE.Vector3 => new THREE.Vector3(s.at.x, THREE.MathUtils.lerp((s.height - 1) * wc.typicalRatio, s.at.y, s.free), s.at.z);
  const tube = (stops: Stop[], sides: number, cluster: number): void => {
    const start = out.data.length / CROWN_STRIDE;
    const points = stops.map(typical);
    stops.forEach((stop, i) => {
      const axis = new THREE.Vector3().subVectors(points[Math.min(i + 1, stops.length - 1)], points[Math.max(i - 1, 0)]).normalize();
      const a = new THREE.Vector3().crossVectors(axis, Math.abs(axis.x) > 0.9 ? up : new THREE.Vector3(1, 0, 0)).normalize();
      const b = new THREE.Vector3().crossVectors(axis, a);
      const light = openness(points[i], clusters, rays, cfg.canopyShape.density);
      for (let s = 0; s <= sides; s++) {
        const turn = (s / sides) * Math.PI * 2;
        const n = a.clone().multiplyScalar(Math.cos(turn)).addScaledVector(b, Math.sin(turn));
        const p = stop.at.clone().addScaledVector(n, stop.radius);
        out.vertex(p, n, s / sides, stop.height, stop.at, cluster, [light, -1, stop.height, stop.free]);
        if (i === 0 || s === sides) continue;
        const v = start + i * (sides + 1) + s;
        const below = v - sides - 1;
        out.index.push(below, below + 1, v, below + 1, v + 1, v);
      }
    });
  };
  const lean = anyDirection(random).setY(0).multiplyScalar(wc.lean);
  const onTrunk = (height: number): THREE.Vector3 => lean.clone().multiplyScalar(height * height);
  const thick = (height: number): number => width * THREE.MathUtils.lerp(1, cfg.trunkTaper, height);
  tube(
    [
      { at: onTrunk(0), radius: width * wc.flare, height: 0, free: 0 },
      { at: onTrunk(wc.flareHeight), radius: thick(wc.flareHeight), height: wc.flareHeight, free: 0 },
      { at: onTrunk(wc.fork * 0.6), radius: thick(wc.fork * 0.6), height: wc.fork * 0.6, free: 0 },
      { at: onTrunk(wc.fork), radius: thick(wc.fork), height: wc.fork, free: 0 },
    ],
    wc.trunkSides,
    0,
  );
  // Primero las masas de abajo y los costados: son las ramas que se ven desde la calle.
  const reached = [...clusters].sort((a, b) => a.center.y - b.center.y).slice(0, wc.branches);
  for (const cluster of reached) {
    const { center, radius } = cluster;
    const from = wc.fork * THREE.MathUtils.lerp(0.85, 1, random());
    const start = onTrunk(from);
    // Sale empinada y se abre hacia afuera.
    const bend = start.clone().lerp(center, 0.5).setY(THREE.MathUtils.lerp(-0.55, center.y, 0.6));
    bend.x *= 0.8;
    bend.z *= 0.8;
    const thin = width * wc.branchRadius;
    tube(
      [
        { at: start, radius: thin, height: from, free: 0 },
        { at: bend, radius: thin * 0.7, height: (from + 1) / 2, free: 0.6 },
        { at: center, radius: thin * 0.35, height: 1, free: 1 },
      ],
      wc.branchSides,
      clusters.indexOf(cluster),
    );
    for (let k = 0; k < wc.twigs; k++) {
      const tip = anyDirection(random).multiplyScalar(radius * 0.9).add(center);
      const root = bend.clone().lerp(center, 0.55 + 0.4 * random());
      tube(
        [
          { at: root, radius: thin * 0.3, height: 1, free: 1 },
          { at: tip, radius: thin * 0.1, height: 1, free: 1 },
        ],
        3,
        clusters.indexOf(cluster),
      );
    }
  }
}
