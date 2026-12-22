import * as THREE from 'three/webgpu';

/**
 * Modelo del cielo despejado en la CPU: el mismo que dibuja el shader (ver skyDome.ts), evaluado en
 * JavaScript. Sirve para lo que tiene que coincidir con el cielo que se ve sin leer nada de la GPU:
 * el color del horizonte (la bruma lejana se funde con él), la luz que el cielo manda al suelo (el
 * rebote del suelo en los reflejos) y la del sol que atraviesa la atmósfera (dorado al amanecer y al
 * atardecer).
 *
 * El aire es una capa plana con moléculas (azules) y bruma (blanca). Cada dirección suma la luz del sol
 * dispersada una vez a lo largo de la vista, con lo que se pierde en los dos caminos, y un resplandor
 * parejo por la que rebota varias veces, que en el aire húmedo llena de luz el cenit. Unidades:
 * relativas a la luz del sol en el cenit (`Environment` las lleva a las del juego).
 */

export interface SkyParams {
  /** Espesor óptico del aire (R, G, B) y de la bruma: los mismos que atraviesa la luz del sol. */
  rayleighDepth: readonly number[];
  aerosolDepth: number;
  /** El ozono, que deja azul el cenit del atardecer. */
  ozoneDepth: readonly number[];
  mieAlbedo: number;
  mieDirectionalG: number;
  mieBackward: number;
  /** Luz de varios rebotes por canal (más azul que la de uno solo). */
  multiple: readonly number[];
  /** Con el sol en el horizonte el aire de arriba sigue iluminado: lo que queda de esa luz. */
  multipleFloor: number;
  /** Cuánto se apaga el cielo por grado con el sol bajo el horizonte. */
  twilightFade: number;
}

/**
 * Lo que el shader del cielo le hace al modelo (ver skyDome.ts), en el mismo orden: escala a las
 * unidades del juego, bruma húmeda hacia el horizonte (misma luminancia, color de la bruma) y
 * saturación general.
 */
export interface SkyLook {
  scale: number;
  hazeAmount: number;
  hazeFalloff: number;
  hazeColor: THREE.Color;
  saturation: number;
}

const lum = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const _haze = new THREE.Color();

/** Aplica el aspecto del cielo del shader a un color del modelo, visto con altura `dirY` (seno). */
export function applyLook(c: THREE.Color, dirY: number, look: SkyLook): THREE.Color {
  c.multiplyScalar(look.scale);
  const mix = look.hazeAmount * Math.exp(-Math.max(dirY, 0) * look.hazeFalloff);
  _haze.copy(look.hazeColor).multiplyScalar(lum(c) / Math.max(lum(look.hazeColor), 1e-4));
  c.lerp(_haze, mix);
  const l = lum(c);
  const s = (v: number): number => Math.max(l + (v - l) * look.saturation, 0);
  return c.setRGB(s(c.r), s(c.g), s(c.b));
}

const OZONE_MAX_MASS = 14;
/** La luz que rebota viene de arriba, donde el sol bajo atraviesa menos aire. */
const GLOW_MAX_MASS = 10;
const BACKWARD_G = -0.3;

/** Masa de aire que atraviesa la vista a esa altura (Kasten y Young; 1 = hacia el cenit). */
function airMass(altitudeDeg: number): number {
  const alt = Math.max(altitudeDeg, 0);
  return 1 / (Math.sin(THREE.MathUtils.degToRad(alt)) + 0.50572 * Math.pow(alt + 6.07995, -1.6364));
}

/** Lo que es igual en todo el cielo: depende solo del sol y de los parámetros. */
export interface AirLight {
  /** Espesor óptico total por canal. */
  depth: THREE.Vector3;
  sunMass: number;
  /** Luz del sol que se dispersa una vez y la que rebota varias. */
  sun: THREE.Color;
  glow: THREE.Color;
}

export function airLight(sun: THREE.Vector3, p: SkyParams): AirLight {
  const altitude = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(sun.y, -1, 1)));
  const sunMass = airMass(altitude);
  const fade = Math.exp(Math.min(altitude, 0) * p.twilightFade);
  const depth = p.rayleighDepth.map((r) => r + p.aerosolDepth);
  // El sol llega al suelo con luz 1 en el cenit: arriba del aire trae lo que el aire le quita.
  const top = p.ozoneDepth.map((o) => (fade * Math.exp(-o * Math.min(sunMass, OZONE_MAX_MASS))) / (4 * Math.PI));
  const height = Math.hypot(Math.max(sun.y, 0), p.multipleFloor);
  const glow = p.rayleighDepth.map((r, c) => top[c] * p.multiple[c] * height * Math.exp(-0.25 * (r + 0.3 * p.aerosolDepth) * Math.min(sunMass, GLOW_MAX_MASS)));
  const once = top.map((t, c) => t * Math.exp(depth[c]));
  return {
    depth: new THREE.Vector3(depth[0], depth[1], depth[2]),
    sunMass,
    sun: new THREE.Color().setRGB(once[0], once[1], once[2], THREE.LinearSRGBColorSpace),
    glow: new THREE.Color().setRGB(glow[0], glow[1], glow[2], THREE.LinearSRGBColorSpace),
  };
}

/** Fase de Henyey-Greenstein (media 1). */
const lobe = (g: number, cos: number): number => (1 - g * g) / Math.pow(1 + g * g - 2 * g * cos, 1.5);

/** Radiancia del cielo en la dirección `dir` (unitaria), sin disco solar ni nubes. */
export function skyRadiance(dir: THREE.Vector3, sun: THREE.Vector3, p: SkyParams, out: THREE.Color, k = airLight(sun, p)): THREE.Color {
  const mass = airMass(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(dir.y, 0, 1))));
  const cos = dir.dot(sun);
  const rayleigh = 0.75 * (1 + cos * cos);
  const mie = p.mieAlbedo * p.aerosolDepth * THREE.MathUtils.lerp(lobe(p.mieDirectionalG, cos), lobe(BACKWARD_G, cos), p.mieBackward);
  const difference = k.sunMass - mass;
  const gap = difference < 0 ? Math.min(difference, -0.02) : Math.max(difference, 0.02);
  const channel = (depth: number, r: number, light: number, glow: number): number => {
    const through = Math.exp(-depth * mass);
    return light * (r * rayleigh + mie) * mass * ((through * (1 - Math.exp(-depth * gap))) / (depth * gap)) + glow * (1 - through);
  };
  const [r, g, b] = p.rayleighDepth;
  return out.setRGB(
    channel(k.depth.x, r, k.sun.r, k.glow.r),
    channel(k.depth.y, g, k.sun.g, k.glow.g),
    channel(k.depth.z, b, k.sun.b, k.glow.b),
    THREE.LinearSRGBColorSpace,
  );
}

const _dir = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Irradiancia del cielo sobre una superficie horizontal dividida por π (= radiancia media
 * ponderada por el coseno): lo que ilumina el suelo aparte del sol directo.
 */
export function skyAmbient(sun: THREE.Vector3, p: SkyParams, look: SkyLook, out: THREE.Color, rings = 8, sectors = 24): THREE.Color {
  const k = airLight(sun, p);
  let r = 0;
  let g = 0;
  let b = 0;
  let weight = 0;
  for (let i = 0; i < rings; i++) {
    // Anillos de igual área proyectada: sin² de la altura uniforme.
    const sinAlt = Math.sqrt((i + 0.5) / rings);
    const cosAlt = Math.sqrt(1 - sinAlt * sinAlt);
    for (let j = 0; j < sectors; j++) {
      const az = ((j + 0.5) / sectors) * Math.PI * 2;
      _dir.set(cosAlt * Math.sin(az), sinAlt, cosAlt * Math.cos(az));
      applyLook(skyRadiance(_dir, sun, p, _c, k), _dir.y, look);
      r += _c.r;
      g += _c.g;
      b += _c.b;
      weight++;
    }
  }
  return out.setRGB(r / weight, g / weight, b / weight, THREE.LinearSRGBColorSpace);
}

/** Color del cielo (con su aspecto) cerca del horizonte, visto con acimut `azimuth` (rad, 0 = +z). */
export function horizonRadiance(
  azimuth: number,
  elevation: number,
  sun: THREE.Vector3,
  p: SkyParams,
  look: SkyLook,
  out: THREE.Color,
): THREE.Color {
  const ce = Math.cos(elevation);
  _dir.set(ce * Math.sin(azimuth), Math.sin(elevation), ce * Math.cos(azimuth));
  return applyLook(skyRadiance(_dir, sun, p, out), _dir.y, look);
}

/**
 * Color relativo de la luz del sol después de atravesar la atmósfera (1 = sol en el cenit
 * con el aire de referencia): Rayleigh por longitud de onda más aerosoles (bruma), con la
 * masa de aire de Kasten y Young. Con el sol bajo pasa a dorado y naranja; bajo el horizonte, 0.
 */
export function sunTransmittance(
  altitudeDeg: number,
  rayleighDepth: readonly number[],
  aerosolDepth: number,
  out: THREE.Color,
): THREE.Color {
  if (altitudeDeg <= -0.5) return out.setRGB(0, 0, 0);
  const mass = airMass(altitudeDeg);
  const t = (c: number): number => Math.exp(-(rayleighDepth[c] + aerosolDepth) * (mass - 1));
  // Se apaga suave en el último medio grado (el disco se hunde en el horizonte).
  const sink = THREE.MathUtils.smoothstep(altitudeDeg, -0.5, 0.5);
  return out.setRGB(t(0) * sink, t(1) * sink, t(2) * sink, THREE.LinearSRGBColorSpace);
}
