import * as THREE from 'three/webgpu';
import type { GameConfig, VehicleConfig } from '../core/types';
import type { CameraSubject } from '../player/camera';
import type { PlayerController } from '../player/controller';
import type { CarView, Driving } from '../vehicles/driving';

/** A quién sigue la cámara: el carro si manejas, si no el personaje. Siempre el mismo objeto, puesto al día en cada cuadro. */
export class Subject {
  private readonly it: CameraSubject = {
    position: new THREE.Vector3(),
    targetHeight: 0,
    eye: new THREE.Vector3(),
    minDistance: 0,
    alignHeading: null,
    alignRate: 0,
    lead: new THREE.Vector3(),
    cabin: null,
  };
  private readonly cabin: NonNullable<CameraSubject['cabin']>;

  constructor(
    private readonly player: PlayerController,
    private readonly driving: Driving,
    private readonly body: GameConfig['player'],
    private readonly cam: GameConfig['camera'],
    private readonly car: VehicleConfig['camera'],
  ) {
    this.cabin = {
      orientation: new THREE.Quaternion(),
      restPitch: THREE.MathUtils.degToRad(car.cabinPitchDeg),
      maxLook: THREE.MathUtils.degToRad(car.cabinLookDeg),
    };
  }

  now(): CameraSubject {
    const view = this.driving.view();
    if (view) this.follow(view);
    else this.walk();
    return this.it;
  }

  private follow(view: CarView): void {
    const { it, car, cabin } = this;
    it.position.copy(view.position);
    it.eye.copy(view.eye);
    it.targetHeight = car.targetHeight;
    it.minDistance = car.distance;
    it.alignHeading = view.heading;
    it.alignRate = car.alignRate;
    // Sin adelanto la cámara quedaría v / followLerp metros atrás (5 m a 180 km/h); se deja una parte.
    it.lead.copy(view.velocity).multiplyScalar((1 - car.lagShare) / this.cam.followLerp);
    it.lead.y = 0;
    cabin.orientation.copy(view.cabin);
    it.cabin = cabin;
  }

  private walk(): void {
    const { it, player, cam, body } = this;
    const p = player.position;
    const gliding = player.mode === 'glide';
    it.position.copy(p);
    it.eye.set(p.x, p.y + player.height * body.eyeShare, p.z);
    it.targetHeight = player.height * body.cameraTargetShare;
    it.minDistance = gliding ? cam.gliderDistance : cam.minDistance;
    it.alignHeading = gliding ? player.glide.heading : null;
    it.alignRate = cam.autoAlignRate;
    it.lead.set(0, 0, 0);
    it.cabin = null;
  }
}
