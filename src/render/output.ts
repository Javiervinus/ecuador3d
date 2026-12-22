import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type Node, tsl } from './tsl';

const { Fn, clamp, context, dot, float, mat3, max, min, mix, property, renderGroup, rendererReference, select, sRGBTransferOETF, sqrt, vec2, vec3, vec4 } = tsl;

const exposure = rendererReference('toneMappingExposure', 'float').setGroup(renderGroup);
const LUMINANCE = [0.2126, 0.7152, 0.0722];
export const luminance = (c: Node): Node => dot(c, vec3(...LUMINANCE));

/**
 * El tone mapping Neutral de Khronos (three.js, `neutralToneMapping`), que conserva el tono de cada
 * color y dobla solo lo muy claro. El original resta además un pie fijo a los tres canales: el asfalto
 * a la sombra quedaba negro y lo que alumbra un poste, naranja puro. Aquí `toe` dice cuánto se resta.
 */
const toneCurve = (light: Node, toe: number): Node => {
  const start = 0.8 - 0.04;
  const room = 1 - start;
  const x = min(light.r, min(light.g, light.b)).toVar();
  const c = light.sub(select(x.lessThan(0.08), x.sub(x.mul(x).mul(6.25)), 0.04).mul(toe)).toVar();
  const peak = max(c.r, max(c.g, c.b)).toVar();
  const bent = float(1).sub(float(room * room).div(peak.add(room - start))).toVar();
  const fade = float(1).div(peak.sub(bent).mul(0.15).add(1));
  return select(peak.lessThan(start), c, mix(vec3(bent), c.mul(bent.div(max(peak, 1e-4))), fade));
};

/**
 * De luz ya expuesta al color de la pantalla (sRGB): tone mapping Neutral y el ajuste de color final
 * (saturación, contraste y brillo), con las mismas fórmulas que los filtros CSS saturate(),
 * contrast() y brightness() (Filter Effects, en sRGB). El contraste gira alrededor de `pivot`: por
 * debajo oscurece las sombras, sin tocar el blanco ni el negro.
 */
export function screenColor(cfg: GameConfig['render']['grading']): (color: Node) => Node {
  const s = cfg.saturate;
  // Matriz de feColorMatrix type="saturate" (filas: R, G y B que salen).
  const saturate = mat3(
    new THREE.Matrix3(
      ...[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
      ...[0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
      ...[0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
    ),
  );
  return Fn(([color]: Node[]) => {
    const c = sRGBTransferOETF(clamp(toneCurve(color.toVar(), cfg.toe), 0, 1)).toVar();
    c.assign(clamp(saturate.mul(c), 0, 1));
    // Curva en S: x^k hasta el pivote y su simétrica después (0, el pivote y 1 quedan en su lugar).
    const p = cfg.pivot;
    const low = c.div(p).pow(cfg.contrast).mul(p);
    const high = c.oneMinus().div(1 - p).pow(cfg.contrast).mul(1 - p).oneMinus();
    c.assign(mix(low, high, c.greaterThan(p).select(vec3(1), vec3(0))));
    return clamp(c.mul(cfg.brightness), 0, 1);
  });
}

/**
 * La imagen del mundo se guarda expuesta y comprimida (√(x / (1 + x))): los bordes suavizados y las
 * transparencias se mezclan casi como los ve el ojo, y un cielo muy brillante no se come los cables.
 */
export const encodeLight = (light: Node): Node => {
  const x = max(light, 0).mul(exposure);
  return sqrt(x.div(x.add(1)));
};

export const decodeLight = (stored: Node): Node => {
  const t = min(stored.mul(stored), 0.985);
  return t.div(t.oneMinus());
};

/** Luz que no viene de una fuente (la del cielo, los reflejos): la única que oscurece un rincón. */
const indirectLight = property('float', 'gyeIndirect');
/** La parte de ella que es reflejo. */
const reflectedSky = property('float', 'gyeReflected');

/** Anota en el shader cuánta de su luz es indirecta (ver `directShare`). */
function noteIndirectLight(): void {
  const prototype = THREE.PhysicalLightingModel.prototype as Node;
  const { finish } = prototype;
  prototype.finish = function (builder: Node) {
    finish.call(this, builder);
    const { indirectDiffuse, indirectSpecular } = builder.context.reflectedLight;
    indirectLight.assign(luminance(indirectDiffuse.add(indirectSpecular)));
    reflectedSky.assign(luminance(indirectSpecular));
    builder.notesIndirect = true;
  };
}

/** Parte del color que no es luz indirecta (1 = toda): lo que la oclusión no toca. */
export function directShare(ambientEmissive: Record<string, number>): Node {
  return Fn((_: Node, builder: Node) => {
    if (!builder.notesIndirect) return float(1);
    // La foto del suelo trae su propia luz: parte es la del cielo de ese día.
    const own = ambientEmissive[builder.material.type] ?? 0;
    const indirect = own ? indirectLight.add(luminance(tsl.emissive).mul(own)) : indirectLight;
    return clamp(indirect.div(max(luminance(tsl.output.rgb), 1e-5)), 0, 1).oneMinus();
  })();
}

/**
 * Lo que hace falta para que un charco refleje la calle (ver `mirror` en render/post.ts): cuánto espejo
 * es este punto y qué parte de su color es el reflejo del cielo, que se cambia por lo que haya delante.
 */
export function mirrorShare(cfg: { materials: string[]; roughness: number[] }): Node {
  return Fn((_: Node, builder: Node) => {
    if (!builder.notesIndirect || !cfg.materials.includes(builder.material.type)) return vec2(0);
    const [smooth, rough] = cfg.roughness;
    const flat = tsl.normalWorldGeometry.y.smoothstep(0.9, 0.98);
    return vec2(
      tsl.roughness.smoothstep(smooth, rough).oneMinus().mul(flat),
      // Cerca de 1 marca la cabina (render/post.ts).
      clamp(reflectedSky.div(max(luminance(tsl.output.rgb), 1e-5)), 0, 0.85),
    );
  })();
}

/**
 * Con WebGL2, una segunda imagen de salida obliga a compilar cada programa dos veces (varios segundos al
 * abrir), así que la parte de luz directa viaja en la transparencia de la primera: los opacos la llevan
 * entre `SHARE[0]` y `SHARE[1]` (la cobertura de una reja sigue siendo «todo el píxel») y 1 es lo que no se
 * toca: la cabina y los vidrios enteros. Por debajo hay un borde recortado: cuenta como directa.
 */
const SHARE = [0.94, 0.99];

export function packShare(share: Node, cockpit: Node): Node {
  return Fn((_: Node, builder: Node) => {
    const alpha = tsl.output.a;
    const { transparent, alphaToCoverage } = builder.material as THREE.Material;
    if (transparent) return alpha;
    const packed = mix(mix(float(SHARE[0]), SHARE[1], share), 1, cockpit);
    return alphaToCoverage ? select(alpha.lessThan(0.99), alpha, packed) : packed;
  })();
}

/** Parte de luz directa y si es algo que no se toca (0…1). */
export const unpackShare = (alpha: Node): { direct: Node; untouched: Node } => ({
  direct: select(alpha.lessThan(SHARE[0] - 0.01), 1, clamp(alpha.sub(SHARE[0]).div(SHARE[1] - SHARE[0]), 0, 1)),
  untouched: clamp(alpha.sub(SHARE[1]).div(1 - SHARE[1]), 0, 1),
});

/**
 * Sin post-proceso (el nivel más liviano), cada material va directo a la pantalla: el tone mapping, el
 * ajuste de color y la conversión a sRGB van al final de su propio shader. Con post-proceso
 * (render/post.ts) los materiales dibujan en la imagen del mundo y eso se hace una vez por píxel.
 * No usa `renderOutput` de three.js porque multiplica por la opacidad, y el renderer lo hace otra vez
 * al mezclar: los vidrios casi desaparecían. Llamar antes de compilar cualquier material.
 */
export function installOutput(renderer: THREE.WebGPURenderer, cfg: GameConfig['render']['grading']): void {
  const toScreen = screenColor(cfg);
  noteIndirectLight();
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.contextNode = context({
    getOutput: (color: Node, builder: Node) =>
      builder.renderer.isOutputTarget ? vec4(toScreen(max(color.rgb, 0).mul(exposure)), color.a) : color,
  });
}
