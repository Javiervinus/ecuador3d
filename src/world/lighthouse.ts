import type { BeamConfig } from '../render/beamMaterial';
import type { Glow, MonumentBase } from './monumentParts';

export interface Lighthouse extends MonumentBase {
  height: number;
  radius: number[];
  stripes: { count: number; turns: number; across: number; along: number };
  door: { size: number[]; inset: number };
  gallery: { radius: number; height: number; rail: number[]; posts: number };
  lantern: { radius: number; height: number; mullions: number; frame: number };
  cap: { height: number; overhang: number; ball: number };
  colors: { a: string; b: string; gallery: string; lantern: string; cap: string; door: string };
  beam: BeamConfig;
  lanternGlow: Glow;
}
