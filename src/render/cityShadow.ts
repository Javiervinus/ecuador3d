import * as THREE from 'three/webgpu';
import { SunLightShadow } from 'three/addons/lights/SunLightShadow.js';
import { aroundPoints, type SightedCamera } from './viewVolume';

// Debe coincidir con las cascadas del shader de sombras del sol de three.js (SUN_LIGHT_CASCADES).
const CASCADES = 2;

const _orientation = new THREE.Matrix4();
const _viewToLight = new THREE.Matrix4();
const _direction = new THREE.Vector3();
const _up = new THREE.Vector3();
const _center = new THREE.Vector3();
const _near = Array.from({ length: 4 }, () => new THREE.Vector3());
const _far = Array.from({ length: 4 }, () => new THREE.Vector3());
const _toDrawn = new THREE.Matrix4();
const _corner = new THREE.Vector3();
const _slice = Array.from({ length: 8 }, () => new THREE.Vector3());
const _eye = new THREE.Vector3();

/** Cuánto puede quedarse quieta la cascada lejana (config/game.json → render.shadow.reuseFar). */
export interface ReuseFar {
  enabled: boolean;
  /** Cuánto más grande se dibuja, como parte de su radio: lo que la cámara puede girar y avanzar sin salirse. */
  margin: number;
  /** Cuántas veces más ancha de lo que hace falta puede quedar (al bajar del cielo sobra casi toda). */
  coarser: number;
  sunDegrees: number;
  /**
   * Segundos que dura si nada avisó de un cambio, y con cabinas de la Aerovía dando sombra. `arrivals`: lo que
   * espera desde que llega (o se va) la primera pieza de la ciudad, para dibujar una sola vez todas las que
   * vienen detrás; 0 la dibuja con cada una.
   */
  seconds: { still: number; cabins: number; arrivals: number };
}

/** ¿Da sombra, o algo de lo que cuelga de él? */
const casts = (object: THREE.Object3D): boolean => object.castShadow || object.children.some(casts);

/**
 * Sombras del sol en dos cascadas (SunLightShadow de three.js) con los cortes que necesita
 * una ciudad: la cascada cercana cubre solo lo que está a unas decenas de metros de la cámara
 * (sombras nítidas del personaje, el carro y la calle) y la lejana llega hasta `far`, así las
 * sombras largas de la mañana y la tarde se ven también desde el ala delta. Los cortes (`split`
 * y `far`) los ajusta Environment según la altura de la cámara. Mismo ajuste que three.js: esfera
 * que envuelve cada tramo (estable al girar), alineada a los texeles (no titila) y con un
 * techo que incluye lo que proyecta sombra desde fuera de la vista.
 *
 * La lejana casi no cambia de un cuadro al otro: con `reuse` se dibuja un poco más grande y se queda como
 * está, mapa y matriz juntos, hasta que la vista se sale de ella, se mueve el sol, cambia la ciudad o vence.
 */
export class CityShadow extends SunLightShadow {
  /** Fin de la cascada cercana y de la lejana (m de profundidad de vista). */
  split = 60;
  far = 700;
  /** Parte de cada cascada que se funde con la siguiente. */
  fade = 0.1;
  /**
   * Cuánto se separa la sombra de lo que la proyecta, en texeles de cada cascada: la cercana la deja
   * pegada a los pies y a las llantas; la lejana, con texeles de medio metro, necesita más.
   */
  biasTexels = 1.5;
  /**
   * El radio sube por escalones (0,02 = 2 %). La altura de la cámara lo cambia unos centímetros al caminar o
   * manejar, y con cada radio la cuadrícula del mapa cae en otro sitio: los bordes de las sombras saltarían.
   */
  radiusStep = 0;

  /**
   * En la cercana entra solo lo que puede dar sombra sobre lo que se ve. El mapa cubre la esfera que envuelve el
   * tramo, y con la pantalla parada más de la mitad de esa esfera queda a los lados, fuera de la imagen. Cuántos
   * puntos del mapa de más alrededor de la vista: los bordes suaves leen a los lados. 0 lo apaga.
   */
  nearSlack = 0;

  reuse: ReuseFar = { enabled: false, margin: 0, coarser: 1, sunDegrees: 0, seconds: { still: 0, cabins: 0, arrivals: 0 } };
  /**
   * Lo que se mueve cerca de la cámara. Sus sombras caben en la cascada cercana: en una lejana que se queda
   * quieta saldrían congeladas.
   */
  movers: () => (THREE.Object3D | null | undefined)[] = () => [];
  /** Qué da sombra lejos y se mueve: nada, cabinas de la Aerovía, o quien vuela (entonces se dibuja siempre). */
  farMoving: 'nothing' | 'cabins' | 'flyer' = 'nothing';
  /** En este cuadro sirve la cascada lejana que ya está en el mapa. */
  farKept = false;
  /** Cuántas veces se ha dibujado la lejana (para medir). */
  farDraws = 0;
  private stale = true;
  private age = 0;
  /** Segundos desde el primer cambio de la ciudad que la lejana todavía no muestra; −1 si no hay ninguno. */
  private behind = -1;
  private readonly drawnDirection = new THREE.Vector3();
  private readonly steps = Array.from({ length: CASCADES }, () => 0);

  /**
   * En la cascada lejana, `mesh` proyecta sombra solo con sus primeros `count` elementos
   * (índices de la geometría o instancias). Edificios y árboles vienen ordenados de más alto a
   * más bajo: de lejos solo los altos dibujan su sombra (las de las casas y árboles bajos, a
   * cientos de metros, no se distinguen y son la mayor parte del costo del mapa de sombras).
   */
  limitFar(mesh: THREE.Mesh, limit: number | (() => number)): void {
    const near = this.getCamera(0);
    const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
    let saved = -1;
    mesh.onBeforeShadow = (_renderer, _object, cascade) => {
      if (cascade === near) return;
      const count = typeof limit === 'number' ? limit : limit();
      if (instanced) {
        saved = instanced.count;
        instanced.count = Math.min(saved, count);
      } else {
        saved = mesh.geometry.drawRange.count;
        mesh.geometry.drawRange.count = count;
      }
    };
    mesh.onAfterShadow = () => {
      if (saved < 0) return;
      if (instanced) instanced.count = saved;
      else mesh.geometry.drawRange.count = saved;
      saved = -1;
    };
  }

  /** La lejana ya no sirve: cambió el mapa donde se dibuja. */
  readonly redrawFar = (): void => {
    this.stale = true;
  };

  /**
   * A la lejana le falta (o le sobra) algo de la ciudad. Al entrar y al correr llegan piezas en casi cada cuadro:
   * se juntan las de `reuse.seconds.arrivals` y se dibuja una vez. Es sombra de más de `split` metros.
   */
  readonly gatherFar = (): void => {
    if (this.behind < 0) this.behind = 0;
  };

  /** Lo que se agregue o se quite de `group` se nota en la cascada lejana, si da sombra: el detalle de cerca, no. */
  watch(group: THREE.Object3D): void {
    const changed = ({ child }: { child: THREE.Object3D }): void => {
      if (casts(child)) this.gatherFar();
    };
    group.addEventListener('childadded', changed);
    group.addEventListener('childremoved', changed);
  }

  /** Se puede dejar quieta la lejana (volando, no: el ala da sombra a cientos de metros). */
  get reusing(): boolean {
    return this.reuse.enabled && this.farMoving !== 'flyer';
  }

  /** Avanza el reloj de la cascada lejana (segundos de juego: en pausa no vence). */
  tick(dt: number): void {
    this.age += dt;
    if (this.behind >= 0) this.behind += dt;
  }

  /** El escalón para `radius`; se queda en el de antes mientras alcance, para no ir y venir entre dos. */
  private stepped(cascade: number, radius: number): number {
    const step = 1 + this.radiusStep;
    if (step === 1) return radius;
    const last = this.steps[cascade];
    if (last < radius || last > radius * step * step) this.steps[cascade] = step ** Math.ceil(Math.log(radius) / Math.log(step));
    return this.steps[cascade];
  }

  /** ¿La lejana dibujada sirve para el tramo `_slice` (marco de la luz) de radio `radius`? */
  private keeps(radius: number, far: number, camera: THREE.OrthographicCamera): boolean {
    const { margin, coarser, sunDegrees, seconds } = this.reuse;
    if (this.stale || this.behind >= seconds.arrivals || !this.reusing || this.age >= (this.farMoving === 'cabins' ? seconds.cabins : seconds.still)) return false;
    if (camera.right > radius * (1 + margin) * coarser) return false;
    if (_direction.dot(this.drawnDirection) < Math.cos(THREE.MathUtils.degToRad(sunDegrees))) return false;
    _toDrawn.multiplyMatrices(camera.matrixWorldInverse, _orientation);
    return _slice.every((corner) => {
      const { x, y, z } = _corner.copy(corner).applyMatrix4(_toDrawn);
      // Hacia la luz tiene que seguir quedando el tramo de `far` metros de lo que proyecta desde fuera de la vista.
      return Math.abs(x) <= camera.right && Math.abs(y) <= camera.top && z <= -far && z >= -camera.far;
    });
  }

  updateMatrices(light: THREE.Light, viewCamera?: THREE.Camera): void {
    if (!viewCamera || !(viewCamera instanceof THREE.PerspectiveCamera)) return;
    const self = this as unknown as {
      _viewports: THREE.Vector4[];
      _cascadeData: THREE.Vector4[];
      _cameras: THREE.OrthographicCamera[];
      _matrices: THREE.Matrix4[];
      _frustums: THREE.Frustum[];
      _updateMatrix(camera: THREE.Camera, matrix: THREE.Matrix4, frustum: THREE.Frustum, viewport: THREE.Vector4): void;
    };
    // Márgenes entre las dos mitades del atlas para que el filtrado no lea la cascada vecina.
    const insetX = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.x);
    const insetY = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.y);
    for (let i = 0; i < CASCADES; i++) self._viewports[i].set(i + insetX, insetY, 1 - 2 * insetX, 1 - 2 * insetY);
    const resolutionX = this.mapSize.x * (1 - 2 * insetX);
    const resolutionY = this.mapSize.y * (1 - 2 * insetY);
    const resolution = Math.min(resolutionX, resolutionY);

    const near = viewCamera.near;
    const far = Math.max(near + 1, Math.min(this.far, viewCamera.far));
    const splits = [near, THREE.MathUtils.clamp(this.split, near + 0.5, far - 0.5), far];

    _direction.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_up.dot(_direction)) > 0.99) _up.set(0, 0, 1);
    _orientation.lookAt(_center.set(0, 0, 0), _direction, _up);
    _viewToLight.copy(_orientation).transpose().multiply(viewCamera.matrixWorld);

    // Esquinas de la vista en el espacio de la luz (la rotación conserva distancias).
    const inverseProjection = viewCamera.projectionMatrixInverse;
    // El plano cercano queda en 0 con WebGPU y en −1 con WebGL2.
    const nearZ = viewCamera.coordinateSystem === THREE.WebGPUCoordinateSystem ? 0 : -1;
    let maxZ = -Infinity;
    for (let i = 0; i < 4; i++) {
      const x = i === 0 || i === 1 ? 1 : -1;
      const y = i === 0 || i === 3 ? 1 : -1;
      const nc = _near[i].set(x, y, nearZ).applyMatrix4(inverseProjection);
      _far[i].copy(nc).multiplyScalar(far / near);
      nc.applyMatrix4(_viewToLight);
      _far[i].applyMatrix4(_viewToLight);
      maxZ = Math.max(maxZ, nc.z, _far[i].z);
    }
    // El techo sube un tramo hacia la luz: lo que está fuera de la vista también proyecta sombra.
    maxZ += far;

    const shadowNear = this.camera.near;
    for (let i = 0; i < CASCADES; i++) {
      const sliceNear = i === 0 ? splits[0] : self._cascadeData[i - 1].z;
      const sliceFar = splits[i + 1];
      const fadeStart = sliceFar - this.fade * (sliceFar - splits[i]);
      self._cascadeData[i].set(i === 0 ? -1e10 : sliceNear, sliceFar, fadeStart, 0);

      const a = (sliceNear - near) / (far - near);
      const b = (sliceFar - near) / (far - near);
      _center.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        _slice[j * 2].lerpVectors(_near[j], _far[j], a);
        _slice[j * 2 + 1].lerpVectors(_near[j], _far[j], b);
        _center.add(_slice[j * 2]).add(_slice[j * 2 + 1]);
      }
      _center.multiplyScalar(1 / 8);
      let radiusSq = 0;
      let minZ = Infinity;
      for (const corner of _slice) {
        radiusSq = Math.max(radiusSq, corner.distanceToSquared(_center));
        minZ = Math.min(minZ, corner.z);
      }
      let radius = Math.sqrt(radiusSq);
      const cam = self._cameras[i];
      let slack = 0;
      if (i > 0) {
        this.farKept = this.keeps(radius, far, cam);
        if (this.farKept) continue;
        this.stale = false;
        this.age = 0;
        this.behind = -1;
        this.farDraws++;
        this.drawnDirection.copy(_direction);
        if (this.reusing) slack = radius * this.reuse.margin;
        radius += slack;
      }
      radius = this.stepped(i, radius);
      let texel = 0;
      if (resolution > 1) {
        radius /= 1 - 1 / resolution;
        const texelX = (2 * radius) / resolutionX;
        const texelY = (2 * radius) / resolutionY;
        texel = Math.max(texelX, texelY);
        _center.x = Math.round(_center.x / texelX) * texelX;
        _center.y = Math.round(_center.y / texelY) * texelY;
      }
      if (i === 0) (cam as SightedCamera).sight = this.nearSlack > 0 ? aroundPoints([..._slice, _eye.setFromMatrixPosition(_viewToLight)], _orientation, this.nearSlack * texel) : undefined;
      const top = maxZ + slack;
      _center.z = top + shadowNear;
      _center.applyMatrix4(_orientation);

      cam.position.copy(_center);
      cam.quaternion.setFromRotationMatrix(_orientation);
      cam.left = -radius;
      cam.right = radius;
      cam.top = radius;
      cam.bottom = -radius;
      cam.near = shadowNear;
      cam.far = top - minZ + slack + 2 * shadowNear;
      cam.coordinateSystem = this.camera.coordinateSystem;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      self._updateMatrix(cam, self._matrices[i], self._frustums[i], self._viewports[i]);
      self._matrices[i].elements[14] -= (this.biasTexels * 2 * radius) / resolution / (cam.far - cam.near);
    }
  }
}
