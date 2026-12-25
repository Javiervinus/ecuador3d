import type { Settings } from '../core/settings';
import { lighting } from '../render/lightingUniforms';

/** Llueve mientras esté prendido en los ajustes. */
export function rainWith(settings: Settings): void {
  const rain = (): void => {
    lighting.uWet.value = settings.on('rain') ? 1 : 0;
  };
  rain();
  settings.onChange(rain);
}
