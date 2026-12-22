import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { fogTransmittance } from '../fog';
import { nightLight } from '../nightLight';
import { pixelsPerMeter } from '../screen';
import { type Node, shared, tsl } from '../tsl';
import { WATER_MAPS, waveSlope } from './water';

const { Fn, If, Loop, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, distance, dot, exp, float, length, log, max, min, mix, positionGeometry, select, smoothstep, sqrt, varyingProperty, vec2, vec3, vec4 } = tsl;

/** Pasos de las bisecciones que buscan los extremos de cada tira (precisión 1/2^pasos del tramo). */
const BISECTION_STEPS = 10;

// Inclinación de la ola a lo largo de la tira para que el punto a s del pie de la luminaria
// (hacia la cámara, cuyo pie está a D) la refleje: la mitad de la diferencia de las elevaciones,
// atan(a) - atan(b) con a y b sus tangentes. tiltTan da (a - b, 1 + ab): esa diferencia es
// atan((a - b) / (1 + ab)) (a y b no son negativas), y se puede comparar sin arcotangente.
const tiltTan = Fn(([s, D, hl, hc]: Node[]) => {
  const a = hc.div(max(D.sub(s), 1e-3)).toVar();
  const b = hl.div(max(s, 1e-3)).toVar();
  return vec2(a.sub(b), a.mul(b).add(1));
}, { s: 'float', D: 'float', hl: 'float', hc: 'float', return: 'vec2' });

const tilt = Fn(([s, D, hl, hc]: Node[]) => {
  const q = tiltTan(s, D, hl, hc).toVar();
  return atan(q.x, q.y).mul(0.5);
}, { s: 'float', D: 'float', hl: 'float', hc: 'float', return: 'float' });

// Destello en ese punto sin la luz del poste ni la pendiente: x = Fresnel con el ángulo de
// incidencia sobre la ola (la mitad del que forman las direcciones a la luz y a la cámara);
// y = la distancia a la luz y la vista (1 / (d² · cos θv)).
const glintAt = Fn(([s, D, hl, hc]: Node[]) => {
  const toCam = D.sub(s).toVar();
  const dl2 = s.mul(s).add(hl.mul(hl)).toVar();
  const dc = sqrt(toCam.mul(toCam).add(hc.mul(hc))).toVar();
  const cosI = sqrt(clamp(hl.mul(hc).sub(s.mul(toCam)).mul(0.5).div(sqrt(dl2).mul(dc)).add(0.5), 0, 1));
  const f = cosI.oneMinus().toVar();
  return vec2(f.mul(f).mul(f).mul(f).mul(f).mul(0.98).add(0.02), dc.div(dl2.mul(hc)));
}, { s: 'float', D: 'float', hl: 'float', hc: 'float', return: 'vec2' });

/**
 * Dibujo de las estelas de luz en el agua (la fórmula está en world/waterGlints.ts). Atributos:
 * position = (a lo largo: 0 = lado del poste … 1 = lado de la cámara, a lo ancho: ±1, 0) y, por
 * luminaria, aHead (dónde está), aTint (color) y aPower (intensidad). `planes`: los costados de la
 * vista; `edgeTan`: tangente del doble de la inclinación del borde de la tira.
 */
export function glintMaterial(
  water: GameConfig['water'],
  halo: GameConfig['render']['lighting']['streetLights']['halo'],
  fog: GameConfig['render']['fog'],
  waterY: number,
  planes: THREE.Vector4[],
  edgeTan: number,
): { material: THREE.NodeMaterial; time: { value: number } } {
  const cfg = water.glints;
  const { slope: deviation, sigmas, minPixels, cutoff } = cfg;
  /** Escala del brillo: la normalización de p y el 1/4 de la fórmula. */
  const scale = cfg.gain / (8 * Math.PI * deviation * deviation);
  /** Tope del reflejo en espejo. */
  const mirror = cfg.mirror * halo.brightness;
  /** Valor de la pendiente normal en el borde de la tira. */
  const edge = Math.exp(-0.5 * sigmas * sigmas);
  /** Cuánto sube la luz en la ola que la devuelve entera. */
  const highest = cfg.peak;
  const time = shared(0);
  const sides = tsl.uniformArray(planes, 'vec4').setGroup(tsl.renderGroup);

  // Pendiente normal con t2 = suma de los cuadrados de las inclinaciones (en desviaciones),
  // rebajada para que llegue a 0 justo en el borde de la tira: sin corte.
  const slopeLight = (t2: Node): Node => max(exp(t2.mul(-0.5)).sub(edge), 0).div(1 - edge);
  // Brillo (sin el color): el destello con tope en el del reflejo en un espejo (la luminaria
  // vista en el agua quieta no puede brillar más que ella misma por Fresnel).
  const glintLight = (glint: Node, slope: Node, power: Node): Node => glint.x.mul(min(power.mul(glint.y).mul(slope), mirror));

  // Por tira: color de la luz, cuánto queda de ella (encendido, bruma y lo que se reparte de
  // lejos), su intensidad con la escala del brillo, y alturas de la luminaria y de la cámara
  // sobre el agua y la distancia entre sus pies (m).
  const vTint = varyingProperty('vec3', 'vGlintTint');
  const vKeep = varyingProperty('float', 'vGlintKeep');
  const vPower = varyingProperty('float', 'vGlintPower');
  const vGeom = varyingProperty('vec3', 'vGlintGeom');
  // Distancia al pie de la luminaria a lo largo de la tira, y posición a lo ancho en desviaciones.
  const vS = varyingProperty('float', 'vGlintS');
  const vAcross = varyingProperty('float', 'vGlintAcross');
  /** Punto del agua (xz) y rumbo de la tira hacia la cámara. */
  const vSpot = varyingProperty('vec4', 'vGlintSpot');

  const material = new THREE.NodeMaterial();
  material.name = 'water-glints';
  material.userData = { ...WATER_MAPS };
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -4;

  material.vertexNode = Fn(() => {
    // Lo que no se ve queda fuera de la pantalla.
    const clip = vec4(2, 2, 2, 1).toVar();
    const head = attribute('aHead', 'vec3');
    const hl = head.y.sub(waterY).toVar();
    const eye = cameraPosition.toVar();
    const hc = eye.y.sub(waterY).toVar();
    const toCam = eye.xz.sub(head.xz).toVar();
    const D = length(toCam).toVar();
    const near = nightLight.uLightsOn.greaterThan(0).and(hl.greaterThan(0)).and(hc.greaterThan(0));
    If(near.and(D.greaterThanEqual(1)).and(D.lessThanEqual(cfg.maxDistance)), () => {
      const u = toCam.div(D).toVar();
      // Lo más cerca del pie de la cámara que llega la tira: más allá del punto de espejo (s0) la
      // elevación de la luminaria vista desde el agua no pasa de atan((hl + hc) / D), así que la de
      // la cámara no pasa de esa más el doble del borde (tangente edgeTan): tan de la suma sin
      // trigonometría.
      const x = hl.add(hc).div(D).toVar();
      const nearest = max(x.mul(edgeTan).oneMinus(), 0).mul(hc).div(x.add(edgeTan)).toVar();
      // La tira queda entre el pie de la luminaria y ese punto, sobre el agua: si el tramo cae
      // entero fuera de un costado de la vista (con margen para su ancho en cada punta: cambia
      // parejo a lo largo), no hay nada que dibujar.
      const pa = vec3(head.x, waterY, head.z).toVar();
      const tip = eye.xz.sub(u.mul(nearest)).toVar();
      const pb = vec3(tip.x, waterY, tip.y).toVar();
      const halfWidth = sigmas * deviation;
      const minHalf = float(0.5 * minPixels).div(pixelsPerMeter).toVar();
      const toEye = length(vec2(nearest, hc)).toVar();
      const toLamp = D.sub(nearest).toVar();
      const marginA = max(hl, hc).mul(halfWidth).add(minHalf.mul(D)).toVar();
      const marginB = hl.mul(toEye).add(hc.mul(toLamp)).mul(halfWidth).div(max(toEye.add(toLamp), 1e-3)).add(minHalf.mul(toEye)).toVar();
      const outside = planes
        .map((_, i) => {
          const plane = sides.element(i);
          return dot(plane.xyz, pa).add(plane.w).lessThan(marginA.negate()).and(dot(plane.xyz, pb).add(plane.w).lessThan(marginB.negate()));
        })
        .reduce((a, b) => a.or(b));
      If(outside.not(), () => {
        const power = attribute('aPower', 'float').mul(scale).toVar();
        // Extremos. Del lado del poste, donde la inclinación llega a -sigmas desviaciones; del lado
        // de la cámara, donde llega a +sigmas o antes, donde ni la cresta más alta se ve (de ahí en
        // adelante el brillo solo baja: más inclinación, más lejos de la luz y la vista más empinada).
        const s0 = D.mul(hl).div(hl.add(hc)).toVar();
        const a = float(0).toVar();
        const b = s0.toVar();
        Loop(BISECTION_STEPS, () => {
          const m = a.add(b).mul(0.5).toVar();
          const q = tiltTan(m, D, hl, hc).toVar();
          If(q.x.lessThan(q.y.mul(-edgeTan)), () => {
            a.assign(m);
          }).Else(() => {
            b.assign(m);
          });
        });
        const sFar = a.toVar();
        a.assign(s0);
        b.assign(D);
        Loop(BISECTION_STEPS, () => {
          const m = a.add(b).mul(0.5).toVar();
          const t = tilt(m, D, hl, hc).div(deviation).toVar();
          const light = glintLight(glintAt(m, D, hl, hc).toVar(), slopeLight(t.mul(t)), power);
          If(t.lessThan(sigmas).and(light.mul(highest).greaterThan(cutoff)), () => {
            a.assign(m);
          }).Else(() => {
            b.assign(m);
          });
        });
        const s = mix(sFar, b, positionGeometry.x).toVar();
        const t = tilt(s, D, hl, hc).div(deviation).toVar();
        const glint = glintAt(s, D, hl, hc).toVar();
        // Hasta dónde a lo ancho (en desviaciones) la cresta más alta supera el mínimo visible:
        // exp(-(t² + a²) / 2) > edge + (1 - edge) · mínimo / brillo sin la pendiente.
        const k = float((1 - edge) * cutoff).div(max(glint.x.mul(power).mul(glint.y).mul(highest), 1e-12)).add(edge).toVar();
        const reach = select(k.lessThan(1), clamp(sqrt(max(log(k).mul(-2).sub(t.mul(t)), 0)), 0, sigmas), 0).toVar();
        // Ancho: a y metros del eje, la ola debe inclinarse de costado y·(1/dl + 1/dc) / (suma de los
        // senos de las dos elevaciones); una desviación de pendiente corresponde a este ancho (m).
        const dl = length(vec2(s, hl)).toVar();
        const dc = length(vec2(D.sub(s), hc)).toVar();
        const sigmaW = hl.div(dl).add(hc.div(dc)).mul(deviation).div(dl.reciprocal().add(dc.reciprocal())).toVar();
        const xz = head.xz.add(u.mul(s)).toVar();
        // De lejos, la tira entera al menos minPixels de ancho, con la misma luz total (repartida en
        // más ancho).
        const perMeter = pixelsPerMeter.div(max(distance(vec3(xz.x, waterY, xz.y), eye), 1e-3));
        const drawn = max(sigmaW, float((0.5 * minPixels) / sigmas).div(perMeter)).toVar();
        const across = positionGeometry.y.mul(reach).toVar();
        xz.addAssign(vec2(u.y.negate(), u.x).mul(across.mul(drawn)));
        const world = vec3(xz.x, waterY, xz.y).toVar();
        vTint.assign(attribute('aTint', 'vec3'));
        vKeep.assign(nightLight.uLightsOn.mul(sigmaW).div(drawn).mul(fogTransmittance(fog)(world)));
        vPower.assign(power);
        vGeom.assign(vec3(hl, hc, D));
        vS.assign(s);
        vAcross.assign(across);
        vSpot.assign(vec4(xz, u));
        clip.assign(cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1)));
      });
    });
    return clip;
  })();

  material.colorNode = Fn(() => {
    const t = tilt(vS, vGeom.z, vGeom.x, vGeom.y).div(deviation).toVar();
    const glint = glintAt(vS, vGeom.z, vGeom.x, vGeom.y).toVar();
    // Las mismas olas que se ven en el agua: brilla la que ya tiene la inclinación que hace falta, y
    // alrededor queda la rugosidad de las que no caben en el píxel. De lejos queda la columna pareja.
    const wave = waveSlope(water, vSpot.xy, time).toVar();
    const lean = vec2(dot(wave.xy, vSpot.zw), dot(wave.xy, vec2(vSpot.w.negate(), vSpot.z))).div(deviation);
    const spread = clamp(wave.z.div(2 * deviation * deviation).add(cfg.gloss * cfg.gloss), 0, 1).toVar();
    const miss = vec2(t, vAcross).sub(lean.mul(sqrt(spread.oneMinus()))).toVar();
    const broken = min(exp(dot(miss, miss).div(spread).mul(-0.5)).div(spread), cfg.peak);
    // Hacia el borde de la tira, a cero.
    const rim = smoothstep(1, 0.6, t.mul(t).add(vAcross.mul(vAcross)).div(sigmas * sigmas));
    const light = glintLight(glint, broken.mul(rim), vPower).mul(vKeep);
    // Sin el mínimo visible: llega a 0 justo en el borde de lo dibujado.
    return vec4(vTint.mul(max(light.sub(cutoff), 0)), 1);
  })();
  return { material, time };
}
