import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Halos } from '../render/halos';
import { InstancedMesh } from '../render/three/instancing';
import { type Leds, ledColor } from '../render/monumentMaterial';
import { shared, tsl } from '../render/tsl';
import { type Glow, NO_GLOW, Parts, colorsOf, glowOf, place, strut } from './monumentParts';
import { type PlaceKit, type PlaceType, complete, needIn } from './placeKit';
import type { FootingSamples } from './places/footing';
import type { Reflections } from './places/live';

const TAU = Math.PI * 2;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * La Perla, la noria de 57 m del Malecón 2000 (config/sites/la-perla.json), sobre su plataforma en el río: una vuelta
 * cada unos 12 minutos con sus 36 cabinas siempre derechas, y de noche ondas de colores en sus LED. En m.
 */
export interface FerrisWheelFile {
  /** Altura del eje y radio de los aros sobre la plataforma (m). */
  hub: number;
  radius: number;
  /** Distancia entre los dos aros. */
  width: number;
  rim: { tube: number; inner: number; innerTube: number };
  truss: { count: number; radius: number };
  hubDisc: { radius: number; thickness: number };
  axle: { radius: number; overhang: number };
  spokes: { count: number; radius: number; twistDeg: number; hubOffset: number };
  crossbar: number;
  legs: { spread: number; depth: number; radius: number; brace: { at: number; radius: number } };
  /** `step`: cuánto sobresale del muelle que la sostiene. */
  deck: { length: number; width: number; thickness: number; step: number; freeboard: number };
  rpm: number;
  cabins: { count: number; size: number[]; corner: number; glass: number[]; lip: number; hanger: number[] };
  colors: { structure: string; cabin: string; glass: string; deck: string; hub: string };
  lights: {
    rim: number;
    spoke: number;
    radial: number;
    size: number;
    minPixels: number;
    maxPixels: number;
    farFalloff: number;
    core: number;
    glow: number;
    depthPull: number;
    intensity: number;
    speed: number;
    waves: number;
    palette: string[];
    /** Cuánto tiñen los LED de noche los aros y rayos donde van montados. */
    spill: number;
    cabinGlow: Glow;
    /**
     * LED del aro que se reflejan en el agua (una muestra pareja, ver `reflect`) y su
     * intensidad, en las mismas unidades que la de un poste de alumbrado.
     */
    reflect: { count: number; power: number };
  };
  ground: FootingSamples;
  /** Lados de lo redondo, de lo delgado, del tubo y de la vuelta de los aros, y tramos de las esquinas de una cabina. */
  detail: { sides: number; thin: number; rimSides: number; rimSegments: number; rounded: number };
}

class FerrisWheelBuilder {
  private readonly col: ReturnType<typeof colorsOf<keyof FerrisWheelFile['colors']>>;
  /** Altura de la plataforma en el mundo. */
  private readonly base: number;
  private readonly bottom: number;
  /** Radio del aro interior, y del borde donde van los LED. */
  private readonly inner: number;
  private readonly edge: number;
  /** El reloj de los LED (s). */
  private readonly time = shared(0);
  private readonly leds: Leds;
  /** Lo que gira: de noche se tiñe del color de sus LED. */
  private readonly rotor = new THREE.Group();

  constructor(
    private readonly w: FerrisWheelFile,
    private readonly kit: PlaceKit,
  ) {
    this.col = colorsOf(w.colors);
    this.inner = w.radius * w.rim.inner;
    this.edge = w.radius + w.rim.tube;
    // La plataforma, sobre el muelle: apenas más alta que su piso y nunca bajo el agua.
    const { top, bottom } = kit.footing(Math.hypot(w.deck.length, w.deck.width) / 2, w.ground);
    this.base = Math.max(top + w.deck.step, kit.live.waterLevel + w.deck.freeboard);
    this.bottom = bottom;
    kit.root.position.y = this.base;
    const L = w.lights;
    this.leds = {
      colors: L.palette.length,
      palette: tsl.uniformArray(
        L.palette.map((c) => new THREE.Color(c)),
        'color',
      ).setGroup(tsl.renderGroup),
      chase: new THREE.Vector4(L.waves, L.speed, L.radial, L.spill),
      time: this.time,
      hub: new THREE.Vector2(w.hubDisc.radius, this.inner),
    };
  }

  build(): void {
    const { w, kit, rotor, time } = this;
    this.stand();
    rotor.position.set(0, w.hub, 0);
    kit.root.add(rotor);
    this.rims();
    const points = this.lights();
    rotor.add(points);
    const hang = this.cabins();
    const speed = (w.rpm * TAU) / 60;
    kit.live.each([rotor], (seconds, lit) => {
      const angle = (speed * seconds) % TAU;
      time.value = seconds;
      rotor.rotation.z = angle;
      hang(angle);
      points.visible = lit;
    });
    this.reflect();
  }

  private parts(): Parts {
    return new Parts(this.kit.flood, this.base, this.w.hub + this.w.radius);
  }

  private add(parts: Parts, parent: THREE.Object3D, material: THREE.Material): void {
    const mesh = new THREE.Mesh(parts.merge(), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }

  /** Lo quieto: la plataforma y las patas en A a cada lado, del piso a las puntas del eje, abiertas hacia afuera. */
  private stand(): void {
    const { w, col, kit, base } = this;
    const { deck, legs } = w;
    const { sides } = w.detail;
    const parts = this.parts();
    const depth = Math.max(base - this.bottom, deck.thickness);
    parts.add(new THREE.BoxGeometry(deck.length, depth, deck.width), col.deck, place(0, -depth / 2, 0));
    kit.box(0, 0, deck.length / 2, deck.width / 2, 0, base, true, -Infinity);

    const axleEnd = w.width / 2 + w.spokes.hubOffset + w.axle.overhang;
    for (const side of [-1, 1]) {
      const head = new THREE.Vector3(0, w.hub, side * axleEnd);
      const feet = [-1, 1].map((along) => new THREE.Vector3((along * legs.spread) / 2, 0, side * (axleEnd + legs.depth)));
      for (const foot of feet) {
        const leg = strut(foot, head, legs.radius, sides);
        parts.add(leg.geometry, col.structure, leg.matrix);
        kit.circle(foot.x, foot.z, legs.radius, base + w.hub, false, -Infinity);
      }
      const [a, b] = feet.map((f) => f.clone().lerp(head, legs.brace.at));
      const brace = strut(a, b, legs.brace.radius, sides);
      parts.add(brace.geometry, col.structure, brace.matrix);
    }
    parts.add(new THREE.CylinderGeometry(w.axle.radius, w.axle.radius, axleEnd * 2, sides), col.hub, place(0, w.hub, 0, Math.PI / 2));
    this.add(parts, kit.root, kit.materials.stone);
  }

  /** Aros con su celosía, cubos, rayos tensados y los travesaños de las cabinas. */
  private rims(): void {
    const { w, col, rotor, inner, kit } = this;
    const { radius: R, hubDisc, detail: D } = w;
    const half = w.width / 2;
    const parts = this.parts();
    for (const side of [-1, 1]) {
      const z = side * half;
      parts.add(new THREE.TorusGeometry(R, w.rim.tube, D.rimSides, D.rimSegments), col.structure, place(0, 0, z), NO_GLOW, 1);
      parts.add(new THREE.TorusGeometry(inner, w.rim.innerTube, D.rimSides, D.rimSegments), col.structure, place(0, 0, z), NO_GLOW, 1);
      this.truss(parts, z);
      const hz = side * (half + w.spokes.hubOffset);
      parts.add(new THREE.CylinderGeometry(hubDisc.radius, hubDisc.radius, hubDisc.thickness, D.sides), col.hub, place(0, 0, hz, Math.PI / 2));
      this.spokes(parts, z, hz);
    }
    for (let k = 0; k < w.cabins.count; k++) {
      const a = (k / w.cabins.count) * TAU;
      const s = strut(new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, -half), new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, half), w.crossbar, D.thin);
      parts.add(s.geometry, col.structure, s.matrix);
    }
    this.add(parts, rotor, kit.live.ledMaterial(this.leds));
  }

  /** La celosía entre los dos aros de un lado. */
  private truss(parts: Parts, z: number): void {
    const { w, col, inner } = this;
    const { radius: R } = w;
    const step = TAU / w.truss.count;
    for (let k = 0; k < w.truss.count; k++) {
      const a = k * step;
      const o0 = new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R, z);
      const i0 = new THREE.Vector3(Math.cos(a + step / 2) * inner, Math.sin(a + step / 2) * inner, z);
      const o1 = new THREE.Vector3(Math.cos(a + step) * R, Math.sin(a + step) * R, z);
      for (const [p, q] of [
        [o0, i0],
        [i0, o1],
      ]) {
        const s = strut(p, q, w.truss.radius, w.detail.thin);
        parts.add(s.geometry, col.structure, s.matrix);
      }
    }
  }

  /** Rayos tangentes, alternados: se cruzan como en una rueda de bicicleta. */
  private spokes(parts: Parts, z: number, hz: number): void {
    const { w, col, inner } = this;
    const { hubDisc } = w;
    const twist = THREE.MathUtils.degToRad(w.spokes.twistDeg);
    for (let k = 0; k < w.spokes.count; k++) {
      const a = (k / w.spokes.count) * TAU;
      const t = a + (k % 2 === 0 ? twist : -twist);
      const s = strut(
        new THREE.Vector3(Math.cos(a) * hubDisc.radius, Math.sin(a) * hubDisc.radius, hz),
        new THREE.Vector3(Math.cos(t) * inner, Math.sin(t) * inner, z),
        w.spokes.radius,
        w.detail.thin,
      );
      parts.add(s.geometry, col.structure, s.matrix, NO_GLOW, 1);
    }
  }

  /** Las cabinas, que cuelgan derechas de su travesaño. Devuelve cómo ponerlas en su lugar según el giro. */
  private cabins(): (angle: number) => void {
    const { w, col, kit } = this;
    const { count, corner, glass, lip: border, hanger: pole } = w.cabins;
    const [cw, ch, cd] = w.cabins.size;
    const [g0, g1] = glass;
    const [hangerRadius, hangerLength] = pole;
    const band = (g1 - g0) * ch;
    const lip = border * 2;
    const cabin = this.parts();
    cabin.add(new RoundedBoxGeometry(cw, ch, cd, w.detail.rounded, corner), col.cabin, new THREE.Matrix4());
    cabin.add(
      new RoundedBoxGeometry(cw + lip, band, cd + lip, w.detail.rounded, Math.min(corner, band / 2)),
      col.glass,
      place(0, -ch / 2 + ((g0 + g1) / 2) * ch, 0),
      glowOf(w.lights.cabinGlow),
    );
    const hanger = strut(new THREE.Vector3(0, ch / 2, 0), new THREE.Vector3(0, ch / 2 + hangerLength, 0), hangerRadius, w.detail.thin);
    cabin.add(hanger.geometry, col.structure, hanger.matrix);
    const cabins = new InstancedMesh(cabin.merge(), kit.materials.stone, count);
    cabins.castShadow = true;
    cabins.receiveShadow = true;
    kit.root.add(cabins);
    const drop = hangerLength + ch / 2;
    const hang = (angle: number): void => {
      for (let k = 0; k < count; k++) {
        const a = angle + (k / count) * TAU;
        cabins.setMatrixAt(k, _m.makeTranslation(Math.cos(a) * w.radius, w.hub + Math.sin(a) * w.radius - drop, 0));
      }
      cabins.instanceMatrix.needsUpdate = true;
    };
    hang(0);
    // Las cabinas recorren la rueda entera: la esfera de todas las posiciones vale para siempre.
    cabins.computeBoundingSphere();
    return hang;
  }

  /**
   * Las luces LED (más de 1400 en la real): en el borde de los aros y a lo largo de los rayos. Puntos que de cerca miden
   * lo que un LED y de lejos no bajan de un mínimo en pantalla (entonces se atenúan): la rueda se ve como un anillo de
   * luz desde toda la ciudad.
   */
  private lights(): Halos {
    const { w, inner, edge, leds } = this;
    const L = w.lights;
    const half = w.width / 2;
    const positions: number[] = [];
    const phases: number[] = [];
    // Fase = vuelta (0…1) + adelanto por la distancia al cubo: la misma que tiñe la estructura.
    for (const side of [-1, 1]) {
      const z = side * half;
      for (let k = 0; k < L.rim; k++) {
        const a = (k / L.rim) * TAU;
        positions.push(Math.cos(a) * edge, Math.sin(a) * edge, z);
        phases.push(k / L.rim + L.radial);
      }
      const hz = side * (half + w.spokes.hubOffset);
      for (let k = 0; k < w.spokes.count; k++) {
        const a = (k / w.spokes.count) * TAU;
        for (let i = 1; i <= L.spoke; i++) {
          const t = i / (L.spoke + 1);
          const r = w.hubDisc.radius + (inner - w.hubDisc.radius) * t;
          positions.push(Math.cos(a) * r, Math.sin(a) * r, hz + (z - hz) * t);
          phases.push(k / w.spokes.count + L.radial * t);
        }
      }
    }
    const phase = new THREE.InstancedBufferAttribute(new Float32Array(phases), 1);
    const points = new Halos(
      {
        center: new THREE.InstancedBufferAttribute(new Float32Array(positions), 3),
        tint: (geometry) => {
          geometry.setAttribute('aPhase', phase);
          return ledColor(leds)(tsl.attribute('aPhase', 'float'));
        },
      },
      { ...L, brightness: L.intensity, maxDistance: Infinity },
      this.kit.live.fog,
    );
    points.name = 'wheel-lights';
    points.visible = false;
    return points;
  }

  /** Los LED del aro que se reflejan en el río, repartidos en su plano medio: con el giro y el color de ahora (el mismo cálculo que `ledColor`). */
  private reflect(): void {
    const { w, rotor, edge, time } = this;
    const L = w.lights;
    const palette = L.palette.map((c) => new THREE.Color(c));
    const write = (from: number, { positions, colors, powers }: Reflections): void => {
      rotor.updateWorldMatrix(true, false);
      for (let k = 0; k < L.reflect.count; k++) {
        const n = from + k;
        const a = (k / L.reflect.count) * TAU;
        _v.set(Math.cos(a) * edge, Math.sin(a) * edge, 0).applyMatrix4(rotor.matrixWorld);
        _v.toArray(positions, n * 3);
        // La fase de los LED del aro (ver `lights`) y el color de la persecución.
        const phase = k / L.reflect.count + L.radial;
        const t = phase * L.waves - time.value * L.speed;
        const at = (t - Math.floor(t)) * palette.length;
        const i = Math.floor(at);
        _c.copy(palette[i]).lerp(palette[(i + 1) % palette.length], THREE.MathUtils.smoothstep(at - i, 0, 1));
        _c.toArray(colors, n * 3);
        powers[n] = L.reflect.power;
      }
    };
    this.kit.live.reflect(L.reflect.count, write);
  }
}

/** Todo lo que trae el archivo. */
const PARTS = ['hub', 'radius', 'width', 'rim', 'truss', 'hubDisc', 'axle', 'spokes', 'crossbar', 'legs', 'deck', 'rpm', 'cabins', 'colors', 'lights', 'ground', 'detail'] as const;

function check(f: FerrisWheelFile, where: string): void {
  complete(f, PARTS, where);
  const need = needIn(where);
  need(f.hub > f.radius, 'la rueda no puede tocar su plataforma: "hub" es mayor que "radius"');
  need(f.rim.inner > 0 && f.rim.inner < 1, '"rim.inner" es una parte del radio (0 a 1)');
  need(f.cabins.count > 0 && f.spokes.count > 0 && f.truss.count > 0, 'necesita cabinas, rayos y celosía');
  need(f.lights.palette.length > 0, 'los LED necesitan colores ("lights.palette")');
}

export const FERRIS_WHEEL: PlaceType<FerrisWheelFile> = {
  check,
  signs: () => [],
  lights: () => [],
  clear: () => [],
  landmark: true,
  *build(f, kit) {
    new FerrisWheelBuilder(f, kit).build();
    yield;
  },
};
