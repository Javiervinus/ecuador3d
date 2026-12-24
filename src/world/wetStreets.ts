import * as THREE from 'three/webgpu';
import config from '../../config/pavement.json';
import type { GameConfig } from '../core/types';
import { lighting } from '../render/lightingUniforms';
import { nightLight } from '../render/nightLight';
import { wetLight } from '../render/wetLight';
import type { BuildingIndex } from './buildings';
import type { StreetLamps } from './streetLamps';
import type { Trees } from './trees';

type LightsConfig = GameConfig['render']['lighting']['streetLights'];

const { lamps: LAMPS, horizon: HORIZON } = config.rain;
/** Margen (rad) a los costados de la vista: el reflejo tiene ancho. */
const ASIDE = 0.12;
/** A menos de esto (m) un farol se refleja aunque quede fuera de la vista. */
const BESIDE = 12;
/** Altura de los ojos (m): el suelo bajo la cámara, para medir qué tan alto se ve lo de alrededor. */
const EYES = 1.7;

/** Un farol al alcance: dónde está su luz, su intensidad y color, si algo lo tapa y cuánto de él se refleja ya. */
interface Lamp {
  id: number;
  x: number;
  y: number;
  z: number;
  power: number;
  clear: boolean;
  seen: number;
  away: number;
}

/**
 * Lo que hay alrededor de la calle mojada para que el suelo lo refleje sin dibujarlo otra vez
 * (render/shading/rain.ts): los faroles que se ven desde la cámara, que un edificio no tape, y la fachada
 * o la copa que más cielo tapa en cada rumbo. El pie del reflejo, el farol y quien mira quedan en una misma línea
 * en planta: por eso basta mirar desde la cámara. Con las calles secas no hace nada.
 */
export class WetStreets {
  private lamps: Lamp[] = [];
  private readonly chosen: Lamp[] = [];
  /** Desde dónde se eligieron los faroles y desde dónde se miró el último rumbo. */
  private readonly gathered = new THREE.Vector2(Infinity, Infinity);
  private readonly looked = new THREE.Vector2(Infinity, Infinity);
  private check = 0;
  private bearing = 0;
  /** Por rumbo, la copa que más alto se ve (altura y a cuántos metros), y desde dónde se miraron. */
  private readonly crowns = new Float32Array(HORIZON.bearings * 2);
  private readonly shaded = new THREE.Vector2(Infinity, Infinity);

  constructor(
    private readonly posts: StreetLamps | null,
    private readonly buildings: BuildingIndex,
    private readonly trees: Trees,
    private readonly cfg: LightsConfig,
  ) {}

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    const eye = camera.position;
    if (!(lighting.uWet.value > 0)) {
      this.gathered.set(Infinity, Infinity);
      this.looked.set(Infinity, Infinity);
      this.shaded.set(Infinity, Infinity);
      return;
    }
    // Recién encendido o después de un viaje, todo de una vez; caminando, unos pocos rumbos por cuadro.
    const jumped = Math.hypot(eye.x - this.looked.x, eye.z - this.looked.y) > LAMPS.recenter;
    this.looked.set(eye.x, eye.z);
    if (Math.hypot(eye.x - this.shaded.x, eye.z - this.shaded.y) > HORIZON.trees.recenter) this.lookUp(eye);
    this.lookAround(eye, jumped ? HORIZON.bearings : HORIZON.sweep);
    if (!this.posts || !(nightLight.uLightsOn.value > 0)) {
      this.gathered.set(Infinity, Infinity);
      wetLight.uLamps.value = 0;
      return;
    }
    const moved = Math.hypot(eye.x - this.gathered.x, eye.z - this.gathered.y);
    if (moved > LAMPS.recenter) this.gather(eye, this.posts);
    const fresh = moved > LAMPS.reach;
    for (let n = fresh ? this.lamps.length : Math.min(LAMPS.checks, this.lamps.length); n > 0; n--) {
      const lamp = this.lamps[(this.check = (this.check + 1) % this.lamps.length)];
      lamp.clear = this.clear(eye, lamp);
    }
    this.choose(fresh || !(dt > 0) ? 1 : dt * LAMPS.fade, camera);
  }

  /** Los faroles encendidos a menos de `reach` m; los que ya estaban siguen como iban. */
  private gather(eye: THREE.Vector3, posts: StreetLamps): void {
    this.gathered.set(eye.x, eye.z);
    const known = new Map(this.lamps.map((lamp) => [lamp.id, lamp]));
    const { data } = posts;
    this.lamps = posts
      .around(eye.x, eye.z, LAMPS.reach + LAMPS.recenter)
      .filter((k) => data.halo[k] && data.tint[k * 3] + data.tint[k * 3 + 1] + data.tint[k * 3 + 2] > 0)
      .map(
        (k) =>
          known.get(k) ?? {
            id: k,
            x: data.x[k] + Math.cos(data.arm[k]) * data.reach[k],
            y: data.y[k] + data.h[k] - this.cfg.halo.drop,
            z: data.z[k] + Math.sin(data.arm[k]) * data.reach[k],
            power: this.cfg.underLamp * data.spread[k] * data.spread[k],
            clear: false,
            seen: 0,
            away: 0,
          },
      );
    this.check = 0;
  }

  /** ¿Ningún edificio tapa ese farol desde la cámara? */
  private clear(eye: THREE.Vector3, lamp: Lamp): boolean {
    const [dx, dy, dz] = [lamp.x - eye.x, lamp.y - eye.y, lamp.z - eye.z];
    const steps = Math.ceil(Math.hypot(dx, dz) / LAMPS.step);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const y = eye.y + dy * t;
      const building = this.buildings.at(eye.x + dx * t, eye.z + dz * t, y);
      if (building && building.y1 > y) return false;
    }
    return true;
  }

  /** Manda a la gráfica los más cercanos de la vista; los últimos de la lista se apagan de a poco. */
  private choose(change: number, camera: THREE.PerspectiveCamera): void {
    const eye = camera.position;
    camera.getWorldDirection(_ahead);
    const level = Math.hypot(_ahead.x, _ahead.z);
    const wide = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)) * camera.aspect) + ASIDE;
    const edge = level > 0.5 && wide < Math.PI ? Math.cos(wide) : -1;
    const { chosen } = this;
    chosen.length = 0;
    for (const lamp of this.lamps) {
      lamp.seen = THREE.MathUtils.clamp(lamp.seen + (lamp.clear ? change : -change), 0, 1);
      if (lamp.seen === 0) continue;
      const dx = lamp.x - eye.x;
      const dz = lamp.z - eye.z;
      lamp.away = Math.hypot(dx, dz);
      if (lamp.away > LAMPS.reach) continue;
      if (lamp.away < BESIDE || (dx * _ahead.x + dz * _ahead.z) / (lamp.away * level) > edge) chosen.push(lamp);
    }
    chosen.sort((a, b) => a.away - b.away);
    const last = chosen.length > LAMPS.most ? chosen[LAMPS.most].away : LAMPS.reach;
    const count = Math.min(chosen.length, LAMPS.most);
    const { tint } = this.posts!.data;
    for (let k = 0; k < count; k++) {
      const { id, x, y, z, power, seen, away } = chosen[k];
      const share = seen * (1 - THREE.MathUtils.smoothstep(away, last * 0.75, last));
      wetLight.setLamp(k, x, y, z, power);
      wetLight.setTint(k, tint[id * 3] * share, tint[id * 3 + 1] * share, tint[id * 3 + 2] * share);
    }
    wetLight.uLamps.value = count;
  }

  /** Las copas de alrededor, por los rumbos que tapa cada una: redondeadas hacia arriba. */
  private lookUp(eye: THREE.Vector3): void {
    this.shaded.set(eye.x, eye.z);
    const { crowns } = this;
    const { bearings, trees } = HORIZON;
    const foot = eye.y - EYES;
    const turn = bearings / (Math.PI * 2);
    crowns.fill(0);
    this.trees.crownsNear(eye.x, eye.z, trees.reach, (x, z, radius, middle, half) => {
      const away = Math.hypot(x - eye.x, z - eye.z);
      if (away < radius) return;
      const [at, wide] = [Math.atan2(z - eye.z, x - eye.x) * turn, Math.asin(radius / away) * turn];
      for (let b = Math.ceil(at - wide); b <= at + wide; b++) {
        const top = middle + half * Math.sqrt(1 - ((b - at) / wide) ** 2);
        const k = (((b % bearings) + bearings) % bearings) * 2;
        if (crowns[k + 1] > 0 && (top - foot) / away <= (crowns[k] - foot) / crowns[k + 1]) continue;
        crowns[k] = top;
        crowns[k + 1] = away;
      }
    });
  }

  /** En los próximos `count` rumbos, lo que más alto se ve desde la cámara: una fachada o una copa. */
  private lookAround(eye: THREE.Vector3, count: number): void {
    const foot = eye.y - EYES;
    for (let n = 0; n < count; n++) {
      this.bearing = (this.bearing + 1) % HORIZON.bearings;
      const angle = (this.bearing / HORIZON.bearings) * Math.PI * 2;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      let [top, away, steep] = [foot, HORIZON.reach, 0];
      const crown = this.bearing * 2;
      if (this.crowns[crown + 1] > 0) [top, away, steep] = [this.crowns[crown], this.crowns[crown + 1], (this.crowns[crown] - foot) / this.crowns[crown + 1]];
      for (let d = HORIZON.first; d < HORIZON.reach; d *= HORIZON.growth) {
        const building = this.buildings.at(eye.x + cos * d, eye.z + sin * d);
        if (!building || (building.y1 - foot) / d <= steep) continue;
        [top, away, steep] = [building.y1, d, (building.y1 - foot) / d];
      }
      wetLight.setWall(this.bearing, top, away);
    }
  }
}

const _ahead = new THREE.Vector3();
