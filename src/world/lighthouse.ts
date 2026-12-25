import * as THREE from 'three/webgpu';
import { type BeamConfig, beamGeometry, beamMaterial } from '../render/beamMaterial';
import { type Glow, Parts, colorsOf, glowOf, place, strut } from './monumentParts';
import { type PlaceKit, type PlaceType, complete, needIn } from './placeKit';
import { type FootingSamples, footing } from './places/footing';

const TAU = Math.PI * 2;
/** Sin giro ni desplazamiento. */
const HERE = new THREE.Matrix4();

/** El faro del cerro Santa Ana (config/sites/faro.json): franjas en espiral, balcón, linterna y los haces que giran de noche. En m. */
export interface LighthouseFile {
  height: number;
  /** Abajo y arriba. */
  radius: number[];
  /** Cuántas franjas, cuántas vueltas dan y en cuántos tramos se dibuja cada una. */
  stripes: { count: number; turns: number; across: number; along: number };
  door: { size: number[]; inset: number };
  gallery: { radius: number; height: number; rail: number[]; posts: number };
  lantern: { radius: number; height: number; mullions: number; frame: number };
  cap: { height: number; overhang: number; ball: number };
  colors: { a: string; b: string; gallery: string; lantern: string; cap: string; door: string };
  beam: BeamConfig;
  lanternGlow: Glow;
  ground: FootingSamples;
  /** Lados de lo redondo, de lo delgado y del arco de la puerta. */
  detail: { sides: number; thin: number; arch: number };
}

/**
 * Arco de herradura (morisco) de ancho w y alto total h en el plano x-y, con la base en y = 0:
 * con `bulge` > 1 el arco pasa de la media circunferencia y se cierra antes de las jambas.
 */
function horseshoe(w: number, h: number, bulge: number, segments: number): THREE.ShapeGeometry {
  const R = (w / 2) * bulge;
  const drop = Math.sqrt(R * R - (w * w) / 4);
  const center = h - R;
  const beta = Math.atan2(drop, w / 2);
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(-w / 2, center - drop);
  shape.absarc(0, center, R, Math.PI + beta, -beta, true);
  shape.lineTo(w / 2, 0);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, segments);
}

/**
 * Una de las `count` franjas en espiral (la `k`) sobre un tronco de cono (radio r0 abajo, r1
 * arriba, alto h) que dan `turns` vueltas: cada franja es su propia malla (bordes exactos).
 */
function helixStripe([r0, r1]: number[], h: number, { count, turns, across, along }: LighthouseFile['stripes'], k: number): THREE.BufferGeometry {
  const width = TAU / count;
  const slope = (r0 - r1) / h;
  const len = Math.hypot(1, slope);
  const positions: number[] = [];
  const normals: number[] = [];
  for (let j = 0; j <= along; j++) {
    const v = j / along;
    const r = r0 + (r1 - r0) * v;
    for (let i = 0; i <= across; i++) {
      const theta = (k + i / across) * width + TAU * turns * v;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      positions.push(r * c, v * h, r * s);
      normals.push(c / len, slope / len, s / len);
    }
  }
  const index: number[] = [];
  const row = across + 1;
  for (let j = 0; j < along; j++) {
    for (let i = 0; i < across; i++) {
      const a = j * row + i;
      const c = a + row;
      // Hacia afuera: (a, c, b) y (b, c, d).
      index.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setIndex(index);
  return g;
}

class LighthouseBuilder {
  private readonly col: ReturnType<typeof colorsOf<keyof LighthouseFile['colors']>>;
  /** Lados de lo grande y redondo. */
  private readonly segments: number;
  /** Piso del balcón, sobre el pie. */
  private readonly floor: number;
  private readonly parts: Parts;
  private readonly sink: number;

  constructor(
    private readonly f: LighthouseFile,
    private readonly kit: PlaceKit,
  ) {
    this.col = colorsOf(f.colors);
    this.segments = f.detail.sides * 2;
    this.floor = f.height + f.gallery.height;
    const [r0] = f.radius;
    const { top: base, bottom } = footing(kit, r0, f.ground);
    kit.root.position.y = base;
    this.sink = base - bottom;
    const top = f.height + f.gallery.height + f.lantern.height + f.cap.height;
    this.parts = new Parts(kit.flood, base, top);
    kit.circle(0, 0, r0, base + top, false, -Infinity);
  }

  build(): void {
    this.tower();
    this.balcony();
    this.lantern();
    const mesh = new THREE.Mesh(this.parts.merge(), this.kit.materials.stone);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.kit.root.add(mesh);
    this.beams();
  }

  /** Pie enterrado (el cerro no es plano), las franjas en espiral, celeste y blanco, y la puerta. */
  private tower(): void {
    const { f, col, parts, sink } = this;
    const [r0, r1] = f.radius;
    if (sink > 0) parts.add(new THREE.CylinderGeometry(r0, r0, sink, this.segments), col.a, place(0, -sink / 2, 0));
    for (let k = 0; k < f.stripes.count; k++) {
      parts.add(helixStripe(f.radius, f.height, f.stripes, k), k % 2 === 0 ? col.a : col.b, HERE);
    }
    // Puerta en la base, inclinada como el muro.
    const [dw, dh] = f.door.size;
    const lean = Math.atan2(r0 - r1, f.height);
    parts.add(
      horseshoe(dw, dh, 1, f.detail.arch),
      col.door,
      place(r0 + f.door.inset, 0, 0).multiply(new THREE.Matrix4().makeRotationZ(lean)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)),
    );
  }

  private balcony(): void {
    const { f, col, parts, floor, segments } = this;
    const { thin } = f.detail;
    const G = f.gallery;
    parts.add(new THREE.CylinderGeometry(G.radius, G.radius, G.height, segments), col.gallery, place(0, f.height + G.height / 2, 0));
    const [railHeight, railRadius] = G.rail;
    const railY = floor + railHeight;
    const railR = G.radius - railRadius;
    parts.add(new THREE.TorusGeometry(railR, railRadius, thin, segments), col.gallery, place(0, railY, 0, Math.PI / 2));
    for (let k = 0; k < G.posts; k++) {
      const a = (k / G.posts) * TAU;
      const post = strut(new THREE.Vector3(Math.cos(a) * railR, floor, Math.sin(a) * railR), new THREE.Vector3(Math.cos(a) * railR, railY, Math.sin(a) * railR), railRadius, thin);
      parts.add(post.geometry, col.gallery, post.matrix);
    }
  }

  /** La linterna de vidrio (brilla de noche) y su techo. */
  private lantern(): void {
    const { f, col, parts, floor, segments } = this;
    const { thin } = f.detail;
    const Ln = f.lantern;
    parts.add(new THREE.CylinderGeometry(Ln.radius, Ln.radius, Ln.height, segments), col.lantern, place(0, floor + Ln.height / 2, 0), glowOf(f.lanternGlow));
    for (let k = 0; k < Ln.mullions; k++) {
      const a = (k / Ln.mullions) * TAU;
      parts.add(new THREE.BoxGeometry(Ln.frame, Ln.height, Ln.frame), col.gallery, place(Math.cos(a) * Ln.radius, floor + Ln.height / 2, Math.sin(a) * Ln.radius, 0, -a));
    }
    const roof = floor + Ln.height;
    parts.add(new THREE.ConeGeometry(Ln.radius * f.cap.overhang, f.cap.height, segments), col.cap, place(0, roof + f.cap.height / 2, 0));
    parts.add(new THREE.SphereGeometry(f.cap.ball, thin * 2, thin), col.cap, place(0, roof + f.cap.height, 0));
  }

  /** Los haces: giran de noche (aditivos, sin sombra), todos en un solo dibujo. */
  private beams(): void {
    const { beam, lantern } = this.f;
    const { live, root } = this.kit;
    const beams = new THREE.Mesh(beamGeometry(beam), beamMaterial(beam, live.fog));
    beams.name = 'lighthouse-beams';
    beams.position.set(0, this.floor + lantern.height / 2, 0);
    beams.visible = false;
    root.add(beams);
    const speed = (beam.rpm * TAU) / 60;
    live.each([beams], (seconds, lit) => {
      beams.visible = lit;
      beams.rotation.y = speed * seconds;
    });
  }
}

/** Todo lo que trae el archivo. */
const PARTS = ['height', 'radius', 'stripes', 'door', 'gallery', 'lantern', 'cap', 'colors', 'beam', 'lanternGlow', 'ground', 'detail'] as const;

function check(f: LighthouseFile, where: string): void {
  complete(f, PARTS, where);
  const need = needIn(where);
  need(f.height > 0 && f.radius.length === 2 && f.radius.every((r) => r > 0), 'necesita alto y dos radios (abajo y arriba)');
  need(f.stripes.count > 0 && f.stripes.along > 0 && f.stripes.across > 0, '"stripes" necesita franjas y tramos');
  need(f.gallery.rail.length === 2 && f.door.size.length === 2, '"gallery.rail" es [alto, radio] y "door.size", [ancho, alto]');
}

export const LIGHTHOUSE: PlaceType<LighthouseFile> = {
  check,
  signs: () => [],
  lights: () => [],
  clear: () => [],
  landmark: true,
  *build(f, kit) {
    new LighthouseBuilder(f, kit).build();
    yield;
  },
};
