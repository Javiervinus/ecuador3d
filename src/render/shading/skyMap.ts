import { lighting } from '../lightingUniforms';
import { type Node, own, ownTexture, tsl } from '../tsl';

const { Fn, mix, vec2 } = tsl;

/** Oclusión ambiental del tramo: su imagen (ver world/skyOcclusion.ts) y dónde está (x0, z0, lado). */
const uSkyMap = ownTexture('skyMap');
const uSkyRect = own('skyRect', 'vec3');
const { uSkyLook } = lighting;

/**
 * Cielo visible del suelo en (x, z) (x, con las copas según su opacidad) y altura de lo que
 * lo tapa (y, normalizada: metros = y · uSkyFacade.w).
 */
export const gyeSkyAt = Fn(([xz]: Node[]) => {
  const s = uSkyMap.sample(xz.sub(uSkyRect.xy).div(uSkyRect.z)).rgb.toVar();
  return vec2(mix(s.r, s.g, uSkyLook.x), s.b);
});

/** Aplica el cielo visible a la luz del cielo y a los reflejos. */
export function skyAmbient(sky: Node): (light: { indirectDiffuse: Node; indirectSpecular: Node }) => void {
  return (light) => {
    light.indirectDiffuse.mulAssign(mix(1, sky, uSkyLook.y));
    light.indirectSpecular.mulAssign(mix(1, sky, uSkyLook.w));
  };
}
