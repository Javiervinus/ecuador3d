import * as THREE from 'three/webgpu';
import { atOnce } from '../core/pace';
import type { GameConfig } from '../core/types';
import { nightLight } from '../render/nightLight';
import { fitScreen, pixelsPerMeter } from '../render/screen';
import { glintMaterial } from '../render/shading/waterGlints';
import type { Heightmap } from './heightmap';
import type { LampData } from './streetLamps';

type GlintConfig = GameConfig['water']['glints'];
type LightsConfig = GameConfig['render']['lighting']['streetLights'];

/** Margen (rad) para que la tangente del doble del borde no se dispare en π/2. */
const EDGE_EPSILON = 1e-3;

/** Luminarias que se miran antes de soltar el cuadro (ver prepare). */
const LAMPS_PER_STEP = 64;

/** Luminarias con reflejo de una celda: centro, índices y altura máxima de la luminaria sobre el agua. */
interface Cell {
  x: number;
  z: number;
  lamps: Uint32Array;
  top: number;
}

/**
 * Reflejos de los postes en el agua de noche: la columna de luz que cada luminaria de la orilla
 * (o de un puente) deja sobre el río, estirada hacia quien mira por las olas.
 *
 * Por poste cerca del agua, una tira sobre la superficie en la línea que va del pie de la
 * luminaria al de la cámara. Con el agua quieta el reflejo sería un punto (donde la vista y la
 * luz forman el mismo ángulo con el agua); con olas lo reflejan también las caras inclinadas.
 * Brillo de cada punto como el destello del sol en el mar (Cox y Munk):
 *   L = F(θi) · I / d² · p(pendiente) / (4 · cos θv),
 * con p normal de desviación `slope` (rad) a lo largo y a lo ancho, F de Fresnel con el ángulo
 * de incidencia sobre la ola, I la intensidad del poste (la misma con la que alumbra la calle,
 * por `gain`), d la distancia a la luminaria y θv el ángulo de la vista con la vertical. Con
 * tope en F · el brillo del halo (por `mirror`): el reflejo en agua quieta, que es lo más que
 * puede brillar (junto al pie de los postes cercanos la fórmula se pasa).
 *
 * La tira va de `sigmas` desviaciones del lado del poste hasta `sigmas` del lado de la cámara o
 * hasta donde el brillo baja de `cutoff` (el vertex shader busca los extremos por bisección), y
 * a lo ancho solo hasta donde el brillo baja de `cutoff` (hacia la cámara, donde se enciman las
 * estelas de todos los postes, se afina hasta terminar en punta). Ese mínimo se le resta al
 * brillo, que así llega a 0 justo en el borde de lo dibujado: sin cortes. El ancho sigue la
 * pendiente de costado que hace falta y de lejos no baja de `minPixels` (con la luz repartida en
 * ese ancho, como los halos). La luz se rompe en las mismas olas que se ven en el agua. La tierra y los puentes la tapan por profundidad: va sobre el plano del agua.
 *
 * Además de los postes, luces que se mueven (los LED de La Perla, que giran y cambian de color):
 * hasta `moving`, reescritas cada cuadro (ver movingBuffers y commitMoving).
 */
export class WaterGlints {
  readonly group = new THREE.Group();
  private readonly cfg: GlintConfig;
  private readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  /** Las luces que se mueven: su malla y sus datos (luminaria, color e intensidad). */
  private readonly movingMesh: THREE.Mesh;
  private readonly movingGeometry: THREE.InstancedBufferGeometry;
  readonly movingBuffers: { head: Float32Array; tint: Float32Array; power: Float32Array };
  private readonly time: { value: number };
  /** Costados de la vista (normal hacia adentro y constante), para descartar tiras enteras. */
  private readonly planes = Array.from({ length: 4 }, () => new THREE.Vector4());
  /** Todas las luminarias con reflejo: luminaria (x, y, z), color e intensidad. */
  private head = new Float32Array();
  private tint = new Float32Array();
  private power = new Float32Array();
  private ready = false;
  /**
   * Las mismas por celda de `cell` m (centro, lista y altura máxima de sus luminarias sobre el
   * agua), para mandar a la GPU solo las que pueden verse.
   */
  private readonly cells: Cell[] = [];
  /**
   * Celdas al alcance (se eligen al alejarse `recenter` m de `center`), las que están en la GPU
   * y las que se ven en este cuadro (se reusan: nada nuevo por cuadro).
   */
  private near: Cell[] = [];
  private shown: Cell[] = [];
  private seen: Cell[] = [];
  private readonly center = new THREE.Vector2(Infinity, Infinity);
  private readonly waterY: number;
  /** Tangente del doble de la inclinación del borde de la tira. */
  private readonly edgeTan: number;

  constructor(
    private readonly lamps: LampData,
    private readonly heightmap: Heightmap,
    waterY: number,
    water: { cfg: GameConfig['water']; maps: Record<string, unknown> },
    private readonly lights: LightsConfig,
    fog: GameConfig['render']['fog'],
    moving: number,
  ) {
    const cfg = water.cfg.glints;
    this.cfg = cfg;
    // Una tira de `segments` tramos: a lo largo 0 = lado del poste … 1 = lado de la cámara; a lo ancho ±1.
    const corners: number[] = [];
    const index: number[] = [];
    for (let s = 0; s <= cfg.segments; s++) {
      corners.push(s / cfg.segments, -1, 0, s / cfg.segments, 1, 0);
      if (s < cfg.segments) {
        const a = s * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    this.waterY = waterY;
    this.edgeTan = Math.tan(Math.min(2 * cfg.slope * cfg.sigmas, Math.PI / 2 - EDGE_EPSILON));
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
    geometry.setIndex(index);
    geometry.instanceCount = 0;
    this.geometry = geometry;
    // Las que se mueven: la misma tira, sus propios datos.
    this.movingBuffers = { head: new Float32Array(moving * 3), tint: new Float32Array(moving * 3), power: new Float32Array(moving) };
    const movingGeometry = new THREE.InstancedBufferGeometry();
    movingGeometry.setAttribute('position', geometry.getAttribute('position'));
    movingGeometry.setIndex(geometry.getIndex());
    movingGeometry.setAttribute('aHead', new THREE.InstancedBufferAttribute(this.movingBuffers.head, 3));
    movingGeometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(this.movingBuffers.tint, 3));
    movingGeometry.setAttribute('aPower', new THREE.InstancedBufferAttribute(this.movingBuffers.power, 1));
    movingGeometry.instanceCount = 0;
    this.movingGeometry = movingGeometry;

    const { material, time } = glintMaterial(water.cfg, lights.halo, fog, waterY, this.planes, this.edgeTan);
    this.time = time;
    Object.assign(material.userData, water.maps);
    this.mesh = new THREE.Mesh(geometry, material);
    this.movingMesh = new THREE.Mesh(movingGeometry, material);
    this.mesh.name = 'water-glints';
    this.movingMesh.name = 'water-glints-moving';
    for (const mesh of [this.mesh, this.movingMesh]) {
      mesh.frustumCulled = false;
      mesh.visible = false;
      // Después del agua (que es opaca): se suma encima.
      mesh.renderOrder = 1;
    }
    this.group.name = 'water-glints';
    this.group.add(this.mesh, this.movingMesh);
    // De día no se ven: se buscan ya jugando.
    if (nightLight.uLightsOn.value > 0) atOnce(this.prepare());
  }

  /** Busca las luminarias de las orillas, si todavía no se buscaron, de a pedazos. */
  *prepare(): Generator<void, void> {
    const { cfg, geometry, heightmap, lamps, lights, waterY } = this;
    // Luminarias encendidas con agua a menos de `shoreDistance` de su pie (el agua está hundida
    // en el relieve: ver el paso `terrain` del pipeline).
    const heads: number[] = [];
    const tints: number[] = [];
    const powers: number[] = [];
    for (let k = 0; k < lamps.count; k++) {
      if (k % LAMPS_PER_STEP === 0) yield;
      if (lamps.tint[k * 3] + lamps.tint[k * 3 + 1] + lamps.tint[k * 3 + 2] <= 0) continue;
      // La mayoría está lejos del agua: basta ver que no hay nada tan bajo por ahí.
      if (heightmap.floorAround(lamps.x[k], lamps.z[k], cfg.shoreDistance) > waterY - cfg.wetDepth + 1e-3) continue;
      let wet = false;
      for (let i = 1; i <= cfg.shoreRings && !wet; i++) {
        const r = (cfg.shoreDistance * i) / cfg.shoreRings;
        for (let a = 0; a < cfg.shoreAngles && !wet; a++) {
          const t = (a / cfg.shoreAngles) * Math.PI * 2;
          wet = heightmap.sample(lamps.x[k] + Math.cos(t) * r, lamps.z[k] + Math.sin(t) * r) < waterY - cfg.wetDepth;
        }
      }
      if (!wet) continue;
      const reach = lights.armShare * lamps.h[k];
      heads.push(lamps.x[k] + Math.cos(lamps.arm[k]) * reach, lamps.y[k] + lamps.h[k] - lights.halo.drop, lamps.z[k] + Math.sin(lamps.arm[k]) * reach);
      tints.push(lamps.tint[k * 3], lamps.tint[k * 3 + 1], lamps.tint[k * 3 + 2]);
      // Intensidad como la del mapa de luz del suelo (luz bajo la lámpara · h²).
      powers.push(lights.underLamp * lamps.h[k] * lamps.h[k]);
    }
    // Anocheció mientras tanto.
    if (this.ready) return;
    this.ready = true;
    this.head = new Float32Array(heads);
    this.tint = new Float32Array(tints);
    this.power = new Float32Array(powers);
    const byCell = new Map<string, number[]>();
    for (let k = 0; k < this.power.length; k++) {
      const key = `${Math.floor(this.head[k * 3] / cfg.cell)},${Math.floor(this.head[k * 3 + 2] / cfg.cell)}`;
      const list = byCell.get(key);
      if (list) list.push(k);
      else byCell.set(key, [k]);
    }
    for (const [key, list] of byCell) {
      const [i, j] = key.split(',').map(Number);
      let top = 0;
      for (const k of list) top = Math.max(top, this.head[k * 3 + 1] - waterY);
      this.cells.push({ x: (i + 0.5) * cfg.cell, z: (j + 0.5) * cfg.cell, lamps: Uint32Array.from(list), top });
    }

    // Cada luminaria dibujada cuesta sus vértices aunque su tira no se vea: la GPU recibe solo las
    // que pueden verse (ver update), en atributos que se reescriben cuando eso cambia.
    const dynamic = (array: Float32Array, size: number): THREE.InstancedBufferAttribute =>
      new THREE.InstancedBufferAttribute(new Float32Array(array.length), size);
    geometry.setAttribute('aHead', dynamic(this.head, 3));
    geometry.setAttribute('aTint', dynamic(this.tint, 3));
    geometry.setAttribute('aPower', dynamic(this.power, 1));
  }

  /** Las luces que se mueven ya escritas en movingBuffers: las primeras `count` se dibujan. */
  commitMoving(count: number): void {
    const g = this.movingGeometry;
    g.instanceCount = count;
    for (const name of ['aHead', 'aTint', 'aPower']) {
      const attribute = g.getAttribute(name) as THREE.InstancedBufferAttribute;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  /** Postes con reflejo (en todo el mundo). */
  get count(): number {
    return this.power.length;
  }

  /** Los que están en la GPU ahora (los que quedan al alcance de la cámara). */
  get drawn(): number {
    return this.geometry.instanceCount;
  }

  /**
   * Solo de noche. Manda a la GPU las luminarias de las celdas que pueden verse: al alejarse
   * `recenter` m elige las que quedan a menos de `maxDistance` (más ese margen) y en cada cuadro,
   * de esas, las que caen en la vista (ver inView). El ancho mínimo en pantalla y los costados de
   * la vista dependen de la cámara.
   */
  update(time: number, camera: THREE.PerspectiveCamera, renderer: THREE.WebGPURenderer): void {
    const on = nightLight.uLightsOn.value > 0;
    this.mesh.visible = on && this.count > 0;
    this.movingMesh.visible = on && this.movingGeometry.instanceCount > 0;
    if (!on) return;
    if (!this.ready) atOnce(this.prepare());
    this.time.value = time;
    fitScreen(camera, renderer);
    camera.updateMatrixWorld();
    _frustum.setFromProjectionMatrix(_matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Los cuatro primeros planos de three.js son los costados (derecha, izquierda, abajo, arriba).
    for (let i = 0; i < this.planes.length; i++) {
      const plane = _frustum.planes[i];
      this.planes[i].set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    }
    const eye = camera.position;
    if (Math.hypot(eye.x - this.center.x, eye.z - this.center.y) > this.cfg.recenter) {
      this.center.set(eye.x, eye.z);
      const reach = this.cfg.maxDistance + this.cfg.recenter + this.cfg.cell * Math.SQRT1_2;
      this.near = this.cells.filter((c) => Math.hypot(c.x - eye.x, c.z - eye.z) <= reach);
    }
    const seen = this.seen;
    seen.length = 0;
    for (const cell of this.near) if (this.inView(cell, eye)) seen.push(cell);
    let same = seen.length === this.shown.length;
    for (let i = 0; same && i < seen.length; i++) same = seen[i] === this.shown[i];
    if (!same) {
      // Se intercambian: la lista vieja se reusa en el próximo cuadro.
      this.seen = this.shown;
      this.shown = seen;
      this.upload(seen);
    }
    this.mesh.visible = this.drawn > 0;
  }

  /**
   * Si alguna tira de la celda puede verse (la misma prueba que hace la GPU con cada una, para
   * toda la celda): van del disco de la celda hacia el pie de la cámara sin acercarse a él más que
   * `nearest` (ver render/shading/waterGlints.ts) con la luminaria más alta y la distancia más
   * corta; esos extremos caen en el triángulo que envuelve el arco a esa distancia. Fuera de un
   * costado de la vista todo eso, con margen para el ancho de la tira, la celda no se manda. El
   * ancho cambia parejo a lo largo de la tira (sigue a la altura de la luminaria cerca de ella y a
   * la de la cámara cerca de esta, y el mínimo en píxeles crece con la distancia): cada extremo
   * lleva su propio margen.
   */
  private inView(cell: Cell, eye: THREE.Vector3): boolean {
    const hc = eye.y - this.waterY;
    if (hc <= 0) return false;
    const radius = this.cfg.cell * Math.SQRT1_2;
    const dx = cell.x - eye.x;
    const dz = cell.z - eye.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= radius) return true;
    const x = (cell.top + hc) / (dist - radius);
    const below = 1 - this.edgeTan * x;
    const nearest = below > 0 ? (hc * below) / (this.edgeTan + x) : 0;
    const spread = Math.asin(radius / dist);
    const heading = Math.atan2(dz, dx);
    const tip = nearest / Math.cos(spread);
    _points[0].set(eye.x + Math.cos(heading - spread) * nearest, this.waterY, eye.z + Math.sin(heading - spread) * nearest);
    _points[1].set(eye.x + Math.cos(heading + spread) * nearest, this.waterY, eye.z + Math.sin(heading + spread) * nearest);
    _points[2].set(eye.x + Math.cos(heading) * tip, this.waterY, eye.z + Math.sin(heading) * tip);
    _center.set(cell.x, this.waterY, cell.z);
    const halfWidth = this.cfg.sigmas * this.cfg.slope;
    const minHalf = (0.5 * this.cfg.minPixels) / pixelsPerMeter.value;
    const far = halfWidth * Math.max(cell.top, hc) + minHalf * (dist + radius);
    // Junto a la cámara: promedio de las alturas pesado por la distancia a la otra punta.
    const toEye = Math.hypot(tip, hc);
    const toLamp = Math.max(dist - radius - tip, 0);
    const near = (halfWidth * (cell.top * toEye + hc * toLamp)) / Math.max(toEye + toLamp, 1e-3) + minHalf * toEye;
    for (let i = 0; i < this.planes.length; i++) {
      const plane = _frustum.planes[i];
      if (plane.distanceToPoint(_center) >= -(radius + far)) continue;
      let outside = true;
      for (const point of _points) outside &&= plane.distanceToPoint(point) < -near;
      if (outside) return false;
    }
    return true;
  }

  /** Copia a la GPU las luminarias de esas celdas. */
  private upload(cells: Cell[]): void {
    const head = this.geometry.getAttribute('aHead') as THREE.InstancedBufferAttribute;
    const tint = this.geometry.getAttribute('aTint') as THREE.InstancedBufferAttribute;
    const power = this.geometry.getAttribute('aPower') as THREE.InstancedBufferAttribute;
    const h = head.array as Float32Array;
    const t = tint.array as Float32Array;
    const p = power.array as Float32Array;
    let n = 0;
    for (const cell of cells) {
      for (const k of cell.lamps) {
        h.set(this.head.subarray(k * 3, k * 3 + 3), n * 3);
        t.set(this.tint.subarray(k * 3, k * 3 + 3), n * 3);
        p[n] = this.power[k];
        n++;
      }
    }
    for (const attribute of [head, tint, power]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    this.geometry.instanceCount = n;
  }
}

const _frustum = new THREE.Frustum();
const _matrix = new THREE.Matrix4();
const _center = new THREE.Vector3();
const _points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
