import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { fogLight } from './fog';
import { nightLight } from './nightLight';
import { decodeLight, directShare, encodeLight, luminance, mirrorShare, packShare, screenColor, unpackShare } from './output';
import { worldScale } from './screen';
import { drawInBackground } from './three/shortcuts';
import { type Node, shared, sharedTexture, tsl } from './tsl';
import { enlargeEdges, sharpen } from './upscale';

const {
  Fn, If, Loop, abs, acos, clamp, cos, cross, dot, exp2, float, floor, fract, int, ivec2, length, max, min, mix, mrt, normalize,
  pow, screenCoordinate, screenSize, select, sin, smoothstep, vec2, vec3, vec4,
} = tsl;

type PostConfig = GameConfig['render']['post'];
export type PostLevel = keyof PostConfig['levels'];
type Level = PostConfig['levels'][PostLevel];

const passOf = (level: Level): string => `${level.slices}x${level.samples}`;
const HALF_PI = Math.PI / 2;
const LINEAR = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
const NEAREST = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };

/** Una imagen intermedia sin profundidad. */
function buffer(name: string, options: THREE.RenderTargetOptions): THREE.RenderTarget {
  const target = new THREE.RenderTarget(1, 1, { depthBuffer: false, generateMipmaps: false, ...options });
  target.texture.name = name;
  return target;
}

/** Un pase de pantalla completa. */
function pass(name: string, fragment: Node, add = false): THREE.QuadMesh {
  const material = new THREE.NodeMaterial();
  material.name = name;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  material.blending = add ? THREE.AdditiveBlending : THREE.NoBlending;
  material.transparent = add;
  material.fragmentNode = fragment;
  const quad = new THREE.QuadMesh(material);
  quad.name = name;
  return quad;
}

/** Orden de un mosaico de 4 × 4 píxeles (0…1): el desenfoque de 4 × 4 lo promedia entero. */
const tileNoise = (pixel: Node): { turn: Node; step: Node } => {
  const x = pixel.x.bitAnd(3);
  const y = pixel.y.bitAnd(3);
  return {
    turn: float(x.add(y).bitAnd(3).mul(4).add(x)).div(16),
    step: float(y.sub(x).bitAnd(3)).div(4),
  };
};

/**
 * El mundo se dibuja en una imagen propia y de ahí a la pantalla, con lo que solo se puede saber
 * mirando la imagen entera:
 * - Oclusión de ambiente (GTAO, Jimenez 2016) a media resolución: rincones, bajo los aleros y donde
 *   algo toca el suelo. Oscurece solo la luz indirecta: cada material deja anotado cuánto de su
 *   color no lo es (`directShare`), así una pared al sol no se ensucia y no hace falta dibujar la
 *   ciudad dos veces.
 * - Sombra de contacto: un rayo corto hacia el sol en la misma pasada, para lo que el mapa de sombras
 *   no alcanza a separar (llantas, zapatos, macetas).
 * - Resplandor de lámparas y letreros de noche, exposición, tono y ajuste de color.
 */
export class Post {
  /** La imagen del mundo: color comprimido (ver `encodeLight`) y parte de luz directa. */
  private readonly world: THREE.RenderTarget;
  private readonly linear = buffer('post-depth', { ...NEAREST, format: THREE.RedFormat, type: THREE.FloatType });
  private readonly occlusion = buffer('post-occlusion', { ...NEAREST, type: THREE.HalfFloatType });
  private readonly softened = buffer('post-softened', { ...NEAREST, type: THREE.HalfFloatType });
  /** El cuadro terminado, cuando el mundo se dibuja con menos píxeles que la pantalla. */
  private readonly image = buffer('post-image', LINEAR);
  /** Agrandado, antes de afilarlo. */
  private readonly large = buffer('post-large', { ...LINEAR, type: THREE.HalfFloatType });
  /** Con qué se agranda (`upscale.mode`; se cambia solo para comparar). */
  mode: string;
  private readonly glow: THREE.RenderTarget[];
  private readonly passes: { depth: THREE.QuadMesh; occlusion: Record<string, THREE.QuadMesh>; soften: THREE.QuadMesh; down: THREE.QuadMesh[]; up: THREE.QuadMesh[]; final: THREE.QuadMesh; plain: THREE.QuadMesh; edges: THREE.QuadMesh; sharpen: THREE.QuadMesh };
  private level: Level;
  /** Los pases de todos los niveles ya se compilaron: cambiar de nivel no traba la imagen. */
  private warm = false;
  private ready = false;
  /** Cuánto se ven la oclusión y el resplandor (0…1). */
  private presence = 1;
  private glowing = 1;
  private readonly size = new THREE.Vector2();

  private readonly uClip = shared(new THREE.Vector2(0.1, 1000));
  /** Tangente de medio ángulo de la vista (ancho, alto) y píxeles por metro a 1 m. */
  private readonly uView = shared(new THREE.Vector3(1, 1, 1));
  private readonly uSun = shared(new THREE.Vector3(0, 1, 0));
  /** Hacia arriba, en la vista. */
  private readonly uUp = shared(new THREE.Vector3(0, 1, 0));
  private readonly uAmbient = shared(1);
  private readonly uNight = shared(0);
  private readonly uContact = shared(0);
  private readonly uGlow = shared(0);
  /** Con WebGL2 las imágenes van de abajo hacia arriba: el píxel que se dibuja y hacia dónde crece `y`. */
  private readonly pixel: Node;
  private readonly up: number;
  /** Una sola imagen del mundo, con la parte de luz directa en la transparencia (WebGL2); sin reflejos en los charcos. */
  private readonly packed: boolean;
  /** Para revisar (solo en desarrollo): 1 oclusión, 2 parte de luz directa, 3 sombra de contacto. */
  readonly show = shared(0);
  /** 1 mientras se dibuja la cabina: ahí no hay oclusión que valga (la de la imagen es la del mundo). */
  private readonly uCockpit = shared(0);

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly cfg: PostConfig,
    grading: GameConfig['render']['grading'],
  ) {
    this.level = cfg.levels.high;
    this.mode = cfg.upscale.mode;
    const { isWebGLBackend } = renderer.backend as { isWebGLBackend?: boolean };
    this.up = isWebGLBackend ? 1 : -1;
    this.pixel = isWebGLBackend ? vec2(screenCoordinate.x, screenSize.y.sub(screenCoordinate.y)) : screenCoordinate.xy;
    this.packed = !!isWebGLBackend;
    this.world = new THREE.RenderTarget(1, 1, { count: this.packed ? 1 : 2, samples: cfg.samples, type: THREE.HalfFloatType, generateMipmaps: false, ...NEAREST });
    const [color, share] = this.world.textures;
    color.name = 'output';
    if (share) {
      share.name = 'share';
      share.type = THREE.UnsignedByteType;
    }
    this.world.depthTexture = new THREE.DepthTexture(1, 1);
    this.world.depthTexture.name = 'world-depth';
    this.glow = Array.from({ length: cfg.bloom.levels }, (_, k) => buffer(`post-glow-${k}`, { ...LINEAR, type: THREE.HalfFloatType }));

    const light = encodeLight(tsl.output.rgb);
    const direct = directShare(cfg.ambientEmissive);
    const outputs = this.packed
      ? mrt({ output: vec4(light, packShare(direct, this.uCockpit)) })
      : mrt({
          output: vec4(light, tsl.output.a),
          share: vec4(mix(vec3(direct, mirrorShare(cfg.puddles)), vec3(1, 0, 1), this.uCockpit), tsl.output.a),
        });
    if (share) {
      outputs.setBlendMode('share', new THREE.BlendMode(THREE.MaterialBlending));
      outputs.setClearColor('share', 0xffffff, 1);
    }
    // Los materiales se compilan de a poco entre cuadros y preguntan entonces a dónde dibujan: la imagen
    // del mundo queda puesta siempre, y sus salidas valen solo para ella.
    Object.defineProperty(renderer, '_mrt', { get: () => (renderer.getRenderTarget() === this.world ? outputs : null), set: () => {} });
    renderer.setRenderTarget(this.world);

    this.passes = {
      depth: pass('post-depth', this.linearDepth()),
      occlusion: Object.fromEntries(
        Object.values(cfg.levels)
          .filter((l) => l.samples > 0)
          .map((l) => [passOf(l), pass(`post-occlusion-${passOf(l)}`, this.occlude(l.slices, l.samples))]),
      ),
      soften: pass('post-soften', this.soften()),
      down: this.glow.map((_, k) => pass(`post-glow-down-${k}`, this.shrink(k))),
      up: this.glow.slice(1).map((_, k) => pass(`post-glow-up-${k}`, this.spread(k + 1), true)),
      final: pass('post-final', this.compose(screenColor(grading))),
      plain: pass('post-plain', sharedTexture(this.image.texture).sample(this.pixel.div(screenSize))),
      edges: pass('post-edges', enlargeEdges(this.image.texture, this.pixel, screenSize)),
      sharpen: pass('post-sharpen', sharpen(this.large.texture, this.pixel, cfg.upscale.sharpness)),
    };
  }

  /** Pasa a otro nivel de calidad (solo cambia qué pases se dibujan: nada del mundo se recompila). */
  setLevel(name: PostLevel): void {
    this.level = this.cfg.levels[name];
  }

  /**
   * Dibuja el cuadro: el mundo, la cabina encima y el resultado en la pantalla. Lo del mundo que todavía
   * se compila aparece después; los pases de aquí se esperan (son chicos): sin ellos no hay imagen.
   */
  render(camera: THREE.PerspectiveCamera, drawWorld: () => void, drawCockpit: () => void): void {
    const { renderer, cfg, level, passes } = this;
    this.fit(camera);
    renderer.setRenderTarget(this.world);
    drawInBackground(drawWorld);
    // Al cambiar de nivel los efectos aparecen o se van de a poco.
    this.presence = level.samples > 0 ? Math.min(1, this.presence + cfg.fadePerFrame) : Math.max(0, this.presence - cfg.fadePerFrame);
    const shaded = this.presence > 0;
    this.uAmbient.value = this.presence * cfg.occlusion.strength;
    this.uNight.value = cfg.occlusion.night * nightLight.uLightsOn.value;
    const sunny = nightLight.uLightsOn.value < 1 && fogLight.sunColor.value.g > 0;
    this.uContact.value = shaded && sunny ? this.presence * cfg.contact.strength * (1 - nightLight.uLightsOn.value) : 0;
    if (shaded) {
      this.uSun.value.copy(fogLight.sunDirection.value).transformDirection(camera.matrixWorldInverse);
      this.uUp.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      this.draw(passes.depth, this.linear);
      if (!this.warm) for (const other of Object.values(passes.occlusion)) this.draw(other, this.occlusion);
      this.warm = true;
      this.draw(passes.occlusion[passOf(level.samples > 0 ? level : cfg.levels.medium)], this.occlusion);
      this.draw(passes.soften, this.softened);
    }
    renderer.setRenderTarget(this.world);
    this.uCockpit.value = 1;
    drawInBackground(drawCockpit);
    this.uCockpit.value = 0;
    this.glowing = level.bloom ? Math.min(1, this.glowing + cfg.fadePerFrame) : Math.max(0, this.glowing - cfg.fadePerFrame);
    const glow = this.glowing * THREE.MathUtils.lerp(cfg.bloom.day, cfg.bloom.night, nightLight.uLightsOn.value);
    this.uGlow.value = glow;
    if (glow > 0) {
      passes.down.forEach((quad, k) => this.draw(quad, this.glow[k]));
      for (let k = passes.up.length - 1; k >= 0; k--) this.draw(passes.up[k], this.glow[k], false);
    }
    this.present();
    renderer.setRenderTarget(this.world);
  }

  /** El cuadro a la pantalla, agrandado si el mundo se dibujó con menos píxeles. */
  private present(): void {
    const { passes } = this;
    if (worldScale.value >= 1 && this.ready) return this.draw(passes.final, null);
    // El primer cuadro pasa por aquí siempre: así quedan compilados y achicar el mundo no traba la imagen.
    this.ready = true;
    this.draw(passes.final, this.image);
    if (this.mode === 'plain') return this.draw(passes.plain, null);
    this.draw(passes.edges, this.large);
    this.draw(passes.sharpen, null);
  }

  private draw(quad: THREE.QuadMesh, target: THREE.RenderTarget | null, clear = true): void {
    const { renderer } = this;
    renderer.setRenderTarget(target);
    renderer.autoClear = clear;
    quad.render(renderer);
    renderer.autoClear = true;
  }

  private fit(camera: THREE.PerspectiveCamera): void {
    const { width, height } = this.renderer.getDrawingBufferSize(this.size).multiplyScalar(worldScale.value).round();
    if (this.world.width !== width || this.world.height !== height) {
      this.world.setSize(width, height);
      this.linear.setSize(width, height);
      this.image.setSize(width, height);
      const full = this.renderer.getDrawingBufferSize(this.size);
      this.large.setSize(full.x, full.y);
      const half = (n: number, k: number): number => Math.max(1, Math.ceil(n / 2 ** k));
      this.occlusion.setSize(half(width, 1), half(height, 1));
      this.softened.setSize(half(width, 1), half(height, 1));
      this.glow.forEach((t, k) => t.setSize(half(width, k + 1), half(height, k + 1)));
    }
    this.uClip.value.set(camera.near, camera.far);
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;
    this.uView.value.set(tan * camera.aspect, tan, height / (2 * tan));
  }

  /** Distancia a lo largo de la vista (m) de cada píxel. */
  private linearDepth(): Node {
    const { x: near, y: far } = this.uClip;
    return Fn(() => {
      const d = sharedTexture(this.world.depthTexture!).load(ivec2(this.pixel)).x;
      return vec4(near.mul(far).div(far.sub(d.mul(far.sub(near)))), 0, 0, 1);
    })();
  }

  /** Punto de la vista (x derecha, y arriba, z hacia la cámara) de un píxel a `depth` metros. */
  private at(pixel: Node, size: Node, depth: Node): Node {
    const ndc = pixel.div(size).mul(2).sub(1);
    return vec3(ndc.x.mul(this.uView.x), ndc.y.mul(this.uView.y).mul(this.up), -1).mul(depth);
  }

  private occlude(slices: number, steps: number): Node {
    const { occlusion: o, contact: s } = this.cfg;
    const depths = sharedTexture(this.linear.texture);
    return Fn(() => {
      const size = vec2(depths.size(int(0))).toVar();
      const last = ivec2(size).sub(1).toVar();
      const read = (p: Node): Node => depths.load(clamp(ivec2(p), ivec2(0), last)).x;
      const tile = ivec2(this.pixel).toVar();
      const texel = min(tile.mul(2), last).toVar();
      const pixel = vec2(texel).add(0.5).toVar();
      const z = read(texel).toVar();
      const result = vec4(1, 1, z, 1).toVar();
      If(z.lessThan(o.far), () => {
        const p = this.at(pixel, size, z).toVar();
        // Normal desde la profundidad: de cada lado, el vecino más parecido (los bordes no se redondean).
        const side = (dx: number, dy: number): Node => {
          const q = texel.add(ivec2(dx, dy));
          return this.at(pixel.add(vec2(dx, dy)), size, read(q)).toVar();
        };
        const [left, right, up, down] = [side(-1, 0), side(1, 0), side(0, this.up), side(0, -this.up)];
        const across = select(abs(right.z.sub(p.z)).lessThan(abs(left.z.sub(p.z))), right.sub(p), p.sub(left));
        const rise = select(abs(up.z.sub(p.z)).lessThan(abs(down.z.sub(p.z))), up.sub(p), p.sub(down));
        const normal = normalize(cross(across, rise)).toVar();
        const eye = normalize(p.negate()).toVar();
        // Fuera de la superficie: si no, la propia pared se tapa a sí misma en ángulo rasante.
        const origin = p.add(normal.mul(z.mul(o.bias))).toVar();
        const noise = tileNoise(tile);

        const reach = min(this.uView.z.mul(o.radius).div(z), size.y.mul(o.maxScreen)).toVar();
        const open = float(0).toVar();
        Loop({ start: int(0), end: int(slices), type: 'int', condition: '<', name: 'slice' }, ({ slice }: Record<string, Node>) => {
          const angle = float(slice).add(noise.turn).mul(Math.PI / slices).toVar();
          const way = vec2(cos(angle), sin(angle)).toVar();
          const along = vec3(way, 0).toVar();
          const flat = along.sub(eye.mul(dot(along, eye))).toVar();
          const axis = normalize(cross(flat, eye)).toVar();
          const projected = normal.sub(axis.mul(dot(normal, axis))).toVar();
          const weight = max(length(projected), 1e-4).toVar();
          const cosine = clamp(dot(projected, eye).div(weight), 0, 1).toVar();
          const tilt = select(dot(flat, projected).lessThan(0), -1, 1).mul(acos(cosine)).toVar();
          // Lo más bajo que llega la vista de cada lado, sobre la propia superficie.
          const lowest = vec2(cos(tilt.add(HALF_PI)), cos(tilt.sub(HALF_PI))).toVar();
          const horizon = lowest.toVar();
          Loop({ start: int(0), end: int(steps), type: 'int', condition: '<', name: 'hop' }, ({ hop }: Record<string, Node>) => {
            const t = float(hop).add(noise.step).add(0.25).div(steps).toVar();
            const offset = way.mul(t.mul(t).mul(reach).add(o.firstPixel)).mul(vec2(1, this.up)).toVar();
            const look = (q: Node, floorCos: Node): Node => {
              const cell = floor(q).add(0.5);
              const delta = this.at(cell, size, read(cell)).sub(origin).toVar();
              const far = length(delta).toVar();
              const fade = clamp(far.div(o.radius), 0, 1);
              return mix(dot(delta, eye).div(max(far, 1e-4)), floorCos, fade.mul(fade));
            };
            horizon.x.assign(max(horizon.x, look(pixel.add(offset), lowest.x)));
            horizon.y.assign(max(horizon.y, look(pixel.sub(offset), lowest.y)));
          });
          const h0 = acos(clamp(horizon.y, -1, 1)).negate().toVar();
          const h1 = acos(clamp(horizon.x, -1, 1)).toVar();
          const arc = (h: Node): Node => cosine.add(h.mul(2).mul(sin(tilt))).sub(cos(h.mul(2).sub(tilt))).mul(0.25);
          open.addAssign(weight.mul(arc(h0).add(arc(h1))));
        });
        const fade = smoothstep(o.fade, o.far, z);
        result.x.assign(mix(pow(clamp(open.div(slices), 0.02, 1), o.power), 1, fade));

        // Sombra de contacto: unos pasos hacia el sol contra lo que se ve.
        If(z.lessThan(s.far).and(this.uContact.greaterThan(0)).and(dot(normal, this.uSun).greaterThan(0)), () => {
          const span = float(s.length).mul(z.div(s.grow).add(1)).toVar();
          const start = p.add(normal.mul(z.mul(s.bias))).toVar();
          const hidden = float(0).toVar();
          Loop({ start: int(0), end: int(s.steps), type: 'int', condition: '<', name: 'hop' }, ({ hop }: Record<string, Node>) => {
            const t = float(hop).add(fract(noise.turn.add(noise.step))).add(0.3).div(s.steps).toVar();
            const q = start.add(this.uSun.mul(span.mul(t))).toVar();
            const ndc = q.xy.div(q.z.negate()).div(this.uView.xy).mul(vec2(0.5, 0.5 * this.up)).add(0.5);
            const gap = q.z.negate().sub(read(ndc.mul(size))).toVar();
            hidden.assign(max(hidden, select(gap.greaterThan(z.mul(s.bias)).and(gap.lessThan(s.thickness)), t.oneMinus().mul(0.5).add(0.5), 0)));
          });
          result.y.assign(hidden.mul(smoothstep(s.fade, s.far, z).oneMinus()).oneMinus());
        });
      });
      return result;
    })();
  }

  /** Promedia el mosaico de 4 × 4 sin cruzar de una superficie a otra. */
  private soften(): Node {
    const raw = sharedTexture(this.occlusion.texture);
    const sharp = this.cfg.occlusion.edge;
    return Fn(() => {
      const last = ivec2(raw.size(int(0))).sub(1).toVar();
      const texel = ivec2(this.pixel).toVar();
      const read = (dx: number, dy: number): Node => raw.load(clamp(texel.add(ivec2(dx, dy)), ivec2(0), last)).toVar();
      const center = read(0, 0);
      // Cuánto cambia la profundidad por píxel: un suelo en fuga no es un borde.
      const near = (a: Node, b: Node): Node => {
        const [p, q] = [a.z.sub(center.z), center.z.sub(b.z)];
        return select(abs(p).lessThan(abs(q)), p, q);
      };
      const slope = vec2(near(read(1, 0), read(-1, 0)), near(read(0, 1), read(0, -1))).toVar();
      const sum = vec3(0).toVar();
      for (let y = -2; y < 2; y++) {
        for (let x = -2; x < 2; x++) {
          const s = x || y ? read(x, y) : center;
          const gap = abs(s.z.sub(center.z).sub(slope.x.mul(x)).sub(slope.y.mul(y)));
          const w = exp2(gap.div(center.z).mul(-sharp)).toVar();
          sum.addAssign(vec3(s.xy, 1).mul(w));
        }
      }
      return vec4(sum.xy.div(max(sum.z, 1e-4)), center.z, 1);
    })();
  }

  /** La oclusión a resolución completa: de los cuatro vecinos, los que están a la misma distancia. */
  private occlusionAt(pixel: Node, depth: Node): Node {
    const map = sharedTexture(this.softened.texture);
    const last = ivec2(map.size(int(0))).sub(1);
    const q = pixel.sub(0.5).div(2).toVar();
    const base = floor(q).toVar();
    const f = q.sub(base).toVar();
    const sum = vec3(0).toVar();
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const s = map.load(clamp(ivec2(base).add(ivec2(x, y)), ivec2(0), last)).toVar();
      const area = mix(f.x.oneMinus(), f.x, x).mul(mix(f.y.oneMinus(), f.y, y)).add(0.02);
      const w = area.div(abs(s.z.sub(depth)).div(depth).mul(this.cfg.occlusion.edge).add(0.02));
      sum.addAssign(vec3(s.xy, 1).mul(w));
    }
    return sum.xy.div(sum.z);
  }

  /** Un escalón del resplandor hacia abajo: 13 lecturas (Jimenez 2014); el primero deja solo lo muy claro. */
  private shrink(k: number): Node {
    const from = k ? this.glow[k - 1].texture : this.world.texture;
    const source = sharedTexture(from);
    const { threshold, knee } = this.cfg.bloom;
    return Fn(() => {
      const texel = vec2(1).div(vec2(source.size(int(0)))).toVar();
      const uv = this.pixel.mul(2).mul(texel).toVar();
      const read = (x: number, y: number): Node => {
        const c = source.sample(uv.add(texel.mul(vec2(x, y)))).rgb;
        if (k) return c;
        const light = decodeLight(c).toVar();
        const l = luminance(light).toVar();
        // Cada muestra pesa menos cuanto más brilla: un punto solo no parpadea.
        return light.mul(smoothstep(threshold, threshold + knee, l)).div(l.mul(0.25).add(1));
      };
      const inner = read(-1, -1).add(read(1, -1)).add(read(-1, 1)).add(read(1, 1)).mul(0.125);
      const corners = read(-2, -2).add(read(2, -2)).add(read(-2, 2)).add(read(2, 2)).mul(0.03125);
      const edges = read(0, -2).add(read(-2, 0)).add(read(2, 0)).add(read(0, 2)).mul(0.0625);
      return vec4(inner.add(corners).add(edges).add(read(0, 0).mul(0.125)), 1);
    })();
  }

  /** Un escalón hacia arriba: se suma al de más detalle. */
  private spread(k: number): Node {
    const source = sharedTexture(this.glow[k].texture);
    return Fn(() => {
      const texel = vec2(1).div(vec2(source.size(int(0)))).toVar();
      const uv = this.pixel.mul(0.5).mul(texel).toVar();
      const sum = vec3(0).toVar();
      for (const [x, y, w] of [[-1, -1, 1], [0, -1, 2], [1, -1, 1], [-1, 0, 2], [0, 0, 4], [1, 0, 2], [-1, 1, 1], [0, 1, 2], [1, 1, 1]]) {
        sum.addAssign(source.sample(uv.add(texel.mul(vec2(x, y)))).rgb.mul(w / 16));
      }
      return vec4(sum.mul(this.cfg.bloom.spread), 1);
    })();
  }

  /**
   * El reflejo de un charco: se sigue el rayo sobre lo que ya está dibujado; si no choca con nada, lo que
   * se ve en esa dirección (el cielo con sus nubes, los halos de los postes). Fuera de la pantalla queda el
   * cielo que ya puso el material. Devuelve el color y cuánto se encontró.
   */
  private mirror(texel: Node, color: Node, depths: Node, light: Node, wet: Node): void {
    const { steps, first, reach, thickness } = this.cfg.puddles;
    const growth = (reach / first) ** (1 / steps);
    const size = vec2(depths.size(int(0))).toVar();
    const p = this.at(vec2(texel).add(0.5), size, depths.load(texel).x).toVar();
    const eye = normalize(p).toVar();
    const ray = tsl.reflect(eye, this.uUp).toVar();
    const seen = (q: Node): Node => q.xy.div(q.z.negate()).div(this.uView.xy).mul(vec2(0.5, 0.5 * this.up)).add(0.5);
    const t = float(first).toVar();
    const found = float(0).toVar();
    const where = seen(ray).toVar();
    Loop({ start: int(0), end: int(steps), type: 'int', condition: '<', name: 'hop' }, () => {
      const q = p.add(ray.mul(t)).toVar();
      const uv = seen(q).toVar();
      If(q.z.greaterThan(-0.1).or(uv.x.sub(0.5).abs().max(uv.y.sub(0.5).abs()).greaterThan(0.5)), () => {
        found.assign(-1);
        tsl.Break();
      });
      const gap = q.z.negate().sub(depths.load(ivec2(uv.mul(size))).x).toVar();
      If(gap.greaterThan(0).and(gap.lessThan(t.mul(growth - 1).add(thickness))), () => {
        found.assign(1);
        // Entre este paso y el anterior, dónde choca de verdad.
        const near = t.div(growth).toVar();
        const far = t.toVar();
        for (let k = 0; k < 4; k++) {
          const middle = near.add(far).mul(0.5).toVar();
          const m = p.add(ray.mul(middle)).toVar();
          const behind = m.z.negate().greaterThan(depths.load(ivec2(seen(m).mul(size))).x).toVar();
          far.assign(select(behind, middle, far));
          near.assign(select(behind, near, middle));
        }
        where.assign(seen(p.add(ray.mul(far))));
        tsl.Break();
      });
      t.mulAssign(growth);
    });
    const edge = where.sub(0.5).abs().toVar();
    const inside = max(edge.x, edge.y).smoothstep(0.42, 0.5).oneMinus().mul(select(ray.z.lessThan(-0.05), 1, 0)).mul(select(found.lessThan(0), 0, 1));
    const cosine = clamp(dot(eye, this.uUp).negate(), 0, 1);
    const fresnel = pow(cosine.oneMinus(), 5).mul(0.98).add(0.02);
    const amount = wet.x.mul(inside).toVar();
    const image = decodeLight(color.load(ivec2(clamp(where, 0, 0.999).mul(size))).rgb);
    light.assign(mix(light, light.mul(wet.y.oneMinus()).add(image.mul(fresnel)), amount));
  }

  private compose(toScreen: (color: Node) => Node): Node {
    const color = sharedTexture(this.world.textures[0]);
    const share = this.packed ? null : sharedTexture(this.world.textures[1]);
    /** Parte de luz directa, espejo, reflejo del cielo (1 = cabina). */
    const partsAt = (texel: Node): Node => {
      if (share) return share.load(texel).xyz;
      const { direct, untouched } = unpackShare(color.load(texel).a.toVar());
      return vec3(direct, 0, untouched.mul(0.1).add(0.9));
    };
    const depths = sharedTexture(this.linear.texture);
    const glow = sharedTexture(this.glow[0].texture);
    const { bounce } = this.cfg.occlusion;
    return Fn(() => {
      const texel = ivec2(this.pixel).toVar();
      const light = decodeLight(color.load(texel).rgb).toVar();
      If(this.uAmbient.greaterThan(0), () => {
        const parts = partsAt(texel).toVar();
        const direct = parts.x;
        // La cabina se dibuja encima: la oclusión de ese píxel es la de la calle que tapa.
        const street = parts.z.smoothstep(0.9, 1).oneMinus().toVar();
        const depth = depths.load(texel).x.toVar();
        const o = this.occlusionAt(this.pixel, depth).toVar();
        const open = mix(1, o.x, this.uAmbient).toVar();
        // La luz que rebota en el rincón se tiñe de su color y lo aclara (Jimenez 2016): el blanco no se ensucia.
        const albedo = clamp(light.mul(bounce), 0, 0.9).toVar();
        const a = albedo.mul(2.0404).sub(0.3324);
        const b = albedo.mul(-4.7951).add(0.6417);
        const c = albedo.mul(2.7552).add(0.6903);
        const lit = max(vec3(open), a.mul(open).add(b).mul(open).add(c).mul(open));
        const contact = o.y.oneMinus().mul(this.uContact).mul(direct).mul(street).oneMinus();
        // De noche casi toda la luz es de postes y locales, que también se pierde en los rincones.
        const kept = mix(1, direct.mul(this.uNight.oneMinus()), street);
        light.mulAssign(mix(lit, vec3(1), kept).mul(contact));
        const wet = parts.yz.toVar();
        if (share) If(wet.x.greaterThan(0.02), () => this.mirror(texel, color, depths, light, wet));
      });
      If(this.uGlow.greaterThan(0), () => {
        light.addAssign(glow.sample(this.pixel.div(vec2(color.size(int(0))))).rgb.mul(this.uGlow));
      });
      // Medio escalón de ruido: un cielo liso no se ve en franjas.
      const grain = fract(sin(dot(this.pixel, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).div(255);
      const image = vec4(toScreen(light).add(grain), 1);
      if (!import.meta.env.DEV) return image;
      const o = this.occlusionAt(this.pixel, depths.load(texel).x);
      const parts = select(this.show.equal(1), o.x, select(this.show.equal(2), partsAt(texel).x, o.y));
      return select(this.show.greaterThan(0), vec4(vec3(parts), 1), image);
    })();
  }
}
