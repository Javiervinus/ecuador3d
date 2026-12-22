import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type Node, tsl } from './tsl';

const { Fn, clamp, context, dot, float, mat3, max, min, mix, neutralToneMapping, property, renderGroup, rendererReference, sRGBTransferOETF, sqrt, vec3, vec4 } = tsl;

const exposure = rendererReference('toneMappingExposure', 'float').setGroup(renderGroup);
const LUMINANCE = [0.2126, 0.7152, 0.0722];
export const luminance = (c: Node): Node => dot(c, vec3(...LUMINANCE));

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
    const c = sRGBTransferOETF(clamp(neutralToneMapping(color, float(1)), 0, 1)).toVar();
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

/** Anota en el shader cuánta de su luz es indirecta (ver `directShare`). */
function noteIndirectLight(): void {
  const prototype = THREE.PhysicalLightingModel.prototype as Node;
  const { finish } = prototype;
  prototype.finish = function (builder: Node) {
    finish.call(this, builder);
    const { indirectDiffuse, indirectSpecular } = builder.context.reflectedLight;
    indirectLight.assign(luminance(indirectDiffuse.add(indirectSpecular)));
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
