/**
 * Versiones para celular de los arreglos de texturas (.ktx2): los mismos, sin su nivel más grande. No se
 * vuelve a comprimir nada, así que cada nivel es idéntico al de la versión entera. Del color de los materiales
 * sale otra con un nivel menos todavía, que es la que se espera para entrar. Y los personajes del jugador, con
 * sus imágenes a la mitad.
 *
 *   npm run textures:phone      (después de `npm run materials`, `people` o `vehicles`)
 *
 * Los usa el perfil `mobile` (config/game.json → profiles.mobile.files).
 */
import { readFile, stat, writeFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { type KTX2Container, read, write } from 'ktx-parse';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const ROOT = new URL('../', import.meta.url).pathname;
interface Files {
  files?: { color: string; surface?: string };
  skin?: { file: string };
  player?: { textureSize: number; textureQuality: number; models: { file: string }[] };
}
const json = async (name: string): Promise<Files> => JSON.parse(await readFile(`${ROOT}config/${name}.json`, 'utf8'));
const [materials, people, vehicles] = await Promise.all(['materials', 'people', 'vehicles'].map(json));

/** Los datos comunes de basis-lz: ktx-parse 1.1.0 cuenta una imagen por nivel y se saltea las capas. */
function sharedData(bytes: Buffer, { levelCount, layerCount }: KTX2Container): KTX2Container['globalData'] {
  const start = Number(bytes.readBigUInt64LE(64));
  const word = (at: number): number => bytes.readUInt32LE(start + at);
  const images = levelCount * Math.max(1, layerCount);
  let at = start + 20 + images * 20;
  const [endpointsData, selectorsData, tablesData, extendedData] = [4, 8, 12, 16].map((k) => bytes.subarray(at, (at += word(k))));
  const imageDescs = Array.from({ length: images }, (_, k) => {
    const [imageFlags, rgbSliceByteOffset, rgbSliceByteLength, alphaSliceByteOffset, alphaSliceByteLength] = [0, 4, 8, 12, 16].map((b) => word(20 + k * 20 + b));
    return { imageFlags, rgbSliceByteOffset, rgbSliceByteLength, alphaSliceByteOffset, alphaSliceByteLength };
  });
  return { endpointCount: bytes.readUInt16LE(start), selectorCount: bytes.readUInt16LE(start + 2), endpointsData, selectorsData, tablesData, extendedData, imageDescs };
}

for (const file of [materials.files!.color, materials.files!.surface!, people.files!.color, vehicles.skin!.file]) {
  const bytes = await readFile(`${ROOT}public/${file}`);
  const texture = read(bytes);
  if (texture.globalData) texture.globalData = sharedData(bytes, texture);
  for (let cuts = file === materials.files!.color ? 2 : 1; cuts > 0; cuts--) {
    texture.levels.shift();
    texture.levelCount--;
    texture.pixelWidth >>= 1;
    texture.pixelHeight >>= 1;
    // En basis-lz cada imagen (nivel por nivel, y en cada uno capa por capa) dice dónde están sus datos.
    texture.globalData?.imageDescs.splice(0, Math.max(1, texture.layerCount));
    const out = file.replace('.ktx2', `-${texture.pixelWidth}.ktx2`);
    await writeFile(`${ROOT}public/${out}`, write(texture));
    console.log(out, ((await stat(`${ROOT}public/${out}`)).size / 1e6).toFixed(2), 'MB');
  }
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const { textureSize, textureQuality, models } = people.player!;
const half = textureSize / 2;
for (const { file } of models) {
  const doc = await io.read(`${ROOT}public/${file}`);
  for (const texture of doc.getRoot().listTextures()) {
    const image = await sharp(texture.getImage()!).resize(half, half).webp({ quality: textureQuality }).toBuffer();
    texture.setImage(new Uint8Array(image)).setMimeType('image/webp');
  }
  const out = file.replace('.glb', `-${half}.glb`);
  await io.write(`${ROOT}public/${out}`, doc);
  console.log(out, ((await stat(`${ROOT}public/${out}`)).size / 1e6).toFixed(2), 'MB');
}
