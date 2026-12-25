import * as THREE from 'three/webgpu';
import { type Node, shared, tsl } from './tsl';

/**
 * Lo que queda en `scene.environmentIntensity`: cuánto oscurece un túnel a lo que pasa por él. Lo quieto no se repasa, y los
 * muros del túnel ya traen su propia sombra.
 */
const indoors = ({ object, scene }: Node): number => (object.static ? 1 : scene.environmentIntensity);

/**
 * El cielo como mapas de entorno prefiltrados (PMREM): el que se ve y los dos extremos del fundido entre una hora y otra.
 * Prefiltrarlo cuesta unos milisegundos, así que no se rehace en cada frame: al elegir otra hora se prepara una vez el de
 * la hora de destino y, durante el time-lapse, se funde el de partida con el de llegada (el filtrado es lineal, así que
 * fundir mapas equivale a fundir cielos).
 *
 * La fuerza de esa luz a cada hora va dentro del mapa que se ve, y no en `scene.environmentIntensity`: esa es un valor de cada
 * objeto, y lo quieto (`markStill`) no se repasa. Al cambiar la hora sin moverse, el suelo se quedaba con la de antes.
 */
export class SkyMaps {
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly shown: THREE.RenderTarget;
  private readonly from: THREE.RenderTarget;
  private readonly to: THREE.RenderTarget;
  private readonly mix = shared(0);
  private readonly strength = shared(1);
  private readonly fromMap = tsl.texture(new THREE.Texture());
  private readonly toMap = tsl.texture(new THREE.Texture());
  private readonly quad: THREE.QuadMesh;
  /** La fuerza que ya lleva el que se ve. */
  private carried = 1;

  /** `sky`: el cubo del cielo de ahora, y `strength` su fuerza. */
  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    sky: THREE.CubeTexture,
    strength: number,
  ) {
    tsl.materialEnvIntensity.onObjectUpdate(indoors);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const blend = new THREE.NodeMaterial();
    blend.name = 'environment-blend';
    blend.depthTest = false;
    blend.depthWrite = false;
    blend.fragmentNode = tsl.mix(this.fromMap, this.toMap, this.mix).mul(tsl.vec4(tsl.vec3(this.strength), 1));
    this.quad = new THREE.QuadMesh(blend);
    this.shown = this.pmrem.fromCubemap(sky);
    this.from = this.pmrem.fromCubemap(sky);
    this.to = this.pmrem.fromCubemap(sky);
    this.blend(1, strength);
  }

  /** El que usan todos los materiales: siempre el mismo, se actualiza en su lugar. */
  get map(): THREE.Texture {
    return this.shown.texture;
  }

  /** El que se ve pasa a ser el de partida, y `sky` el de destino. Luego `blend` los funde. */
  headFor(sky: THREE.CubeTexture): void {
    // Copia de lo que se ve. Los dos mapas van distintos: con el mismo en ambos, el shader los
    // dejaría unidos en uno solo para siempre.
    this.draw(this.shown.texture, this.to.texture, 0, 1 / this.carried, this.from);
    this.pmrem.fromCubemap(sky, this.to);
  }

  /** Funde el de partida con el de destino (0 = partida, 1 = destino), con la fuerza de la hora que se ve. */
  blend(t: number, strength: number): void {
    this.draw(this.from.texture, this.to.texture, t, strength, this.shown);
    this.carried = strength;
  }

  private draw(a: THREE.Texture, b: THREE.Texture, t: number, strength: number, into: THREE.RenderTarget): void {
    this.fromMap.value = a;
    this.toMap.value = b;
    this.mix.value = t;
    this.strength.value = strength;
    const previous = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(into);
    this.quad.render(this.renderer);
    this.renderer.setRenderTarget(previous);
  }
}
