import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type Node, tsl } from './tsl';

const { Fn, clamp, context, mat3, neutralToneMapping, renderGroup, rendererReference, sRGBTransferOETF, vec4 } = tsl;

const exposure = rendererReference('toneMappingExposure', 'float').setGroup(renderGroup);

/**
 * De luz lineal al color de la pantalla (sRGB): tone mapping Neutral y el ajuste de color final
 * (saturación, contraste y brillo), con las mismas fórmulas que los filtros CSS saturate(),
 * contrast() y brightness() (Filter Effects, en sRGB): cuesta unas pocas operaciones por píxel,
 * sin una pasada extra de pantalla completa.
 */
function screenColor(cfg: GameConfig['render']['grading']): Node {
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
    const c = sRGBTransferOETF(clamp(neutralToneMapping(color.rgb, exposure), 0, 1)).toVar();
    c.assign(clamp(saturate.mul(c), 0, 1));
    c.assign(clamp(c.sub(0.5).mul(cfg.contrast).add(0.5), 0, 1));
    return vec4(clamp(c.mul(cfg.brightness), 0, 1), color.a);
  });
}

/**
 * Lleva cada material directo a la pantalla: el tone mapping, el ajuste de color y la conversión a
 * sRGB van al final de su propio shader. El renderer por defecto dibuja en una imagen intermedia
 * de más memoria y la copia después: un gasto de pantalla completa en cada cuadro, y las
 * transparencias se mezclarían en otra escala. Lo que se dibuja fuera de la pantalla (reflejos del
 * cielo, sombras) queda en luz lineal. No usa `renderOutput` de three.js porque multiplica por la
 * opacidad, y el renderer lo hace otra vez al mezclar: los vidrios casi desaparecían. Llamar antes
 * de compilar cualquier material.
 */
export function installOutput(renderer: THREE.WebGPURenderer, cfg: GameConfig['render']['grading']): void {
  const toScreen = screenColor(cfg);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.contextNode = context({
    getOutput: (color: Node, builder: Node) => (builder.renderer.isOutputTarget ? toScreen(color) : color),
  });
}
