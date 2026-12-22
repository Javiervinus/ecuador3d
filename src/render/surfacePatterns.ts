import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';

type PatternsConfig = GameConfig['monuments']['patterns'];

/**
 * Atlas vacío mientras no hay letreros (1×1 transparente). Con filtro, como el de verdad: una textura sin
 * filtro no lleva sampler, y los materiales con y sin letreros comparten el shader.
 */
export function noSigns(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * Valores de los dibujos procedurales de los monumentos (ver world/monumentParts.ts →
 * PATTERN), sacados de config/game.json → monuments.patterns.
 */
export function patternValues(cfg: PatternsConfig) {
  const s = cfg.stucco;
  const ma = cfg.marble;
  const f = cfg.scales;
  const sh = cfg.shutter;
  const t = cfg.terrazzo;
  const ti = cfg.tiles;
  const gl = cfg.glazing;
  const pv = cfg.pavers;
  const br = cfg.bars;
  const bl = cfg.balusters;
  const sl = cfg.slabs;
  const so = cfg.soil;
  const rt = cfg.roofTiles;
  const ho = cfg.hoops;
  const ru = cfg.rubble;
  const di = cfg.diamonds;
  const mo = cfg.mosaic;
  // Los pesos de los colores del mosaico, acumulados: la placa toma el primero por debajo de su azar.
  const moTotal = mo.weights.reduce((a, b) => a + b, 0);
  const st = cfg.stripes;
  const co = cfg.corrugated;
  const bk = cfg.blocks;
  const cl = cfg.chainLink;
  const wi = cfg.wires;
  return {
    uStucco: { value: new THREE.Vector4(s.blotch, s.contrast, s.grain, s.grainBump) },
    uStreaks: { value: new THREE.Vector4(s.streaks.width, s.streaks.length, s.streaks.contrast, s.streaks.threshold) },
    uFoot: { value: new THREE.Vector2(s.foot.height, s.foot.shade) },
    uMarble: { value: new THREE.Vector4(1 / ma.size, ma.warp, ma.width, ma.vein) },
    uMarbleTint: { value: new THREE.Color(ma.tint) },
    uMarbleCloud: { value: ma.cloud },
    uScales: { value: new THREE.Vector4(f.size[0], f.size[1], f.rim, f.bump) },
    uShutter: { value: new THREE.Vector4(sh.pitch, sh.contrast, sh.bump, sh.grime) },
    uTerrazzo: { value: new THREE.Vector4(t.diamond, t.band, t.chips, t.chipContrast) },
    uTerrazzoA: { value: new THREE.Color(t.colors[0]) },
    uTerrazzoB: { value: new THREE.Color(t.colors[1]) },
    uTiles: { value: new THREE.Vector4(ti.size, ti.joint, ti.jointShade, ti.variation) },
    uGlazing: { value: new THREE.Vector4(gl.frame, gl.bump, gl.variation, gl.toneScale) },
    uPavers: { value: new THREE.Vector4(pv.size[0], pv.size[1], pv.joint, pv.jointShade) },
    uPaversTone: { value: new THREE.Vector2(pv.variation, pv.bump) },
    uBars: { value: new THREE.Vector2(br.spacing, br.width) },
    uBalusters: { value: new THREE.Vector4(bl.spacing, bl.width, bl.plinth, bl.neck) },
    uHoops: { value: new THREE.Vector3(ho.radius, ho.spacing, ho.width) },
    uSlabs: { value: new THREE.Vector4(sl.size[0], sl.size[1], sl.joint, sl.jointShade) },
    uSlabsTone: { value: new THREE.Vector4(sl.variation, sl.grainScale, sl.grain, sl.bump) },
    uSoil: { value: new THREE.Vector4(so.patch, so.share, so.grainScale, so.grain) },
    uSoil2: { value: new THREE.Vector2(so.edge, so.bump) },
    uSoilGrass: { value: new THREE.Color(so.grass) },
    uRoofTiles: { value: new THREE.Vector4(rt.size[0], rt.size[1], rt.lap, rt.variation) },
    uRoofTiles2: { value: new THREE.Vector3(rt.lapShade, rt.crest, rt.bump) },
    uRubble: { value: new THREE.Vector4(ru.size, ru.joint, ru.jointShade, ru.variation) },
    uRubble2: { value: new THREE.Vector2(ru.tintShare, ru.bump) },
    uRubbleTint: { value: new THREE.Color(ru.tint) },
    uDiamonds: { value: new THREE.Vector4(di.size[0], di.size[1], di.groove, di.shade) },
    uDiamondsBump: { value: di.bump },
    uMosaic: { value: new THREE.Vector4(mo.size[0], mo.size[1], mo.joint, mo.jointShade) },
    uMosaic2: { value: new THREE.Vector4(mo.variation, mo.bump, mo.weights[0] / moTotal, (mo.weights[0] + mo.weights[1]) / moTotal) },
    uMosaicA: { value: new THREE.Color(mo.colors[0]) },
    uMosaicB: { value: new THREE.Color(mo.colors[1]) },
    uMosaicC: { value: new THREE.Color(mo.colors[2]) },
    uStripes: { value: new THREE.Vector3(st.period, st.duty, st.shade) },
    uCorrugated: { value: new THREE.Vector3(co.pitch, co.contrast, co.depth) },
    uCorrugated2: { value: new THREE.Vector4(co.streaks.width, co.streaks.length, co.streaks.contrast, co.streaks.threshold) },
    uBlocks: { value: new THREE.Vector4(bk.size[0], bk.size[1], bk.joint, bk.jointShade) },
    uBlocks2: { value: new THREE.Vector2(bk.variation, bk.bump) },
    uBlocksWarm: { value: new THREE.Color(bk.warm) },
    uChainLink: { value: new THREE.Vector2(cl.spacing, cl.width) },
    uWires: { value: new THREE.Vector2(wi.spacing, wi.width) },
    uPatternBump: { value: cfg.bump },
    uAoSpecular: { value: cfg.aoSpecular },
  };
}

export type PatternValues = ReturnType<typeof patternValues>;
