import config from '../../../config/pavement.json';
import { lighting } from '../lightingUniforms';
import { lampsAt, nightLight } from '../nightLight';
import { type Node, tsl } from '../tsl';

const { Fn, If, cameraPosition, clamp, dot, float, max, mix, normalize, normalWorldGeometry, positionWorld, reflect, smoothstep, vec3 } = tsl;
export const { film } = config.rain;
const { puddle, lamps } = config.rain;
const { focus } = lamps;

/** El agua llena los poros: el suelo se ve más oscuro y más liso. */
export const soakShade = (wet: Node, pool: Node): Node => mix(mix(1, film.shade, wet), puddle.shade, pool);
export const soakRoughness = (dry: Node, wet: Node, pool: Node): Node => mix(mix(dry, film.roughness, wet), puddle.roughness, pool);

/** Cuánta agua lleva lo que mira al cielo; `open` = 0 bajo techo. */
const rained = (share: number, open: Node | number = 1): Node => normalWorldGeometry.y.smoothstep(0.7, 0.95).mul(lighting.uWet).mul(share).mul(open);

/** Moja un piso que no lleva charcos (adoquín, tableros de puente, veredas con baldosa). */
export const soak = (color: Node, roughness: Node, share: number, open?: Node): { color: Node; roughness: Node } => {
  const wet = rained(share, open).toVar();
  return { color: color.mul(soakShade(wet, 0)), roughness: soakRoughness(roughness, wet, 0) };
};

/** Cuánto refleja el agua según lo rasante de la mirada (`down`: 0 = al ras, 1 = desde arriba). */
const mirrored = (down: Node): Node => down.oneMinus().pow(5).mul(0.98).add(0.02).mul(lamps.gain);

/** El reflejo de una luz se estira hacia quien mira: la misma, vista por el agua más y menos inclinada, y cuánto pesa cada una. */
const TILTS = [0.5, 0.63, 0.79, 1, 1.26, 1.59, 2];
const WEIGHTS = [0.07, 0.13, 0.19, 0.22, 0.19, 0.13, 0.07];

/**
 * Los postes reflejados en el suelo mojado, sin dibujar nada otra vez: se sigue el reflejo de la vista hasta la
 * altura de las luminarias y se mira cuánta luz dejan en el suelo justo ahí debajo (el mapa de luz de los
 * postes). Donde es mucha hay una luminaria encima, y es la que se refleja. Se suma a los reflejos del
 * cielo: en un charco, el post-proceso cambia los dos por la imagen de verdad (render/post.ts).
 */
export const lampReflection = (normal: Node, wet: Node, pool: Node): Node =>
  Fn(() => {
    const out = vec3(0).toVar();
    const water = max(wet.mul(film.shine), pool).mul(nightLight.uLightsOn).toVar();
    If(water.greaterThan(0.01), () => {
      const eye = normalize(positionWorld.sub(cameraPosition)).toVar();
      const ray = reflect(eye, normalize(mix(normal, vec3(0, 1, 0), lamps.calm))).toVar();
      TILTS.forEach((tilt, k) => {
        const away = float(lamps.height).div(max(ray.y.mul(tilt), lamps.lowest)).toVar();
        const light = lampsAt(positionWorld.xz.add(ray.xz.mul(away))).toVar();
        // Bajo una luminaria hay `under`; a unos metros, mucho menos: con la potencia queda solo la luz de encima.
        // Lejos, menos potencia: si no, entre una inclinación y la siguiente quedan huecos.
        const strength = dot(light, vec3(0.2126, 0.7152, 0.0722)).div(lamps.under).toVar();
        const over = clamp(strength, 0, 1).pow(mix(focus.near, focus.far, away.smoothstep(focus.from, focus.to)));
        // Las luminarias fuertes de una avenida brillan como las demás: el agua no blanquea la calle.
        out.addAssign(light.div(max(strength, 1)).mul(over).mul(mix(WEIGHTS[k], tilt === 1 ? 1 : 0, pool)).mul(smoothstep(lamps.far, lamps.near, away)));
      });
      out.mulAssign(mirrored(clamp(eye.y.negate(), 0, 1)).mul(water));
    });
    return out;
  })();

/**
 * El brillo de los postes en un tablero mojado. La luz de esos postes va por vértice y no en el mapa del
 * suelo, así que no se puede buscar cuál se refleja; al ras, donde el agua brilla, los reflejos de una
 * fila de postes se juntan y basta la luz del lugar.
 */
export const lampSheen = (light: Node, share: number): Node => light.mul(mirrored(clamp(normalize(cameraPosition.sub(positionWorld)).y, 0, 1))).mul(rained(share)).mul(film.shine);
