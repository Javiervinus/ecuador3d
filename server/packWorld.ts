import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import game from '../config/game.json';
import materials from '../config/materials.json';
import profiles from '../config/profiles.json';
import { pack } from '../src/core/packed';
import { halfOf, restOf, splitKtx2 } from '../src/core/splitTexture';
import type { WorldManifest } from '../src/core/types';
import { decodeFit, encodeFit, type FitColumns, LATER } from '../src/world/streets/fit';

/** Archivo nuevo y cambio de nombre: el de antes puede ser el mismo en disco que el de otra carpeta. */
function replace(path: string, data: string): void {
  writeFileSync(`${path}.new`, data);
  renameSync(`${path}.new`, path);
}

/** Las que se ven primero a la mitad de tamaño: la vista general y los materiales (color y relieve), en todos los perfiles. */
const { mobile } = profiles;
const [phone, desk] = [mobile.files.materials.files, materials.files];
const SPLIT = [mobile.overrides.imagery.overview.file, phone.color, phone.surface, desk.color, desk.surface];

const gzip = (data: Uint8Array): Uint8Array => gzipSync(data, { level: 9 });

/**
 * Reescribe para el viaje los archivos grandes de una carpeta ya armada (ver src/core/packed.ts). Cada uno sale con otro
 * nombre, que ponen el manifest y los pedidos adelantados de index.html: así un manifest no se cruza nunca con un archivo de
 * otra publicación. Los de antes solo se desenlazan: en disco pueden ser los mismos de otra carpeta.
 */
export function packFolder(dir: string): void {
  const path = join(dir, game.worldUrl);
  if (!existsSync(path)) return;
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as WorldManifest;
  const { heightmap, lamps, parking, walks, traffic } = manifest;
  const done: string[] = [];
  const page = join(dir, 'index.html');
  let html = readFileSync(page, 'utf8');
  const mb = (data: Uint8Array): string => (data.length / 1e6).toFixed(2);
  /** `bytes`: cuántos ocupa una fila. */
  const send = (part: { url: string; packed?: true } | undefined, bytes: number, byColumn: boolean, open = (raw: Uint8Array): Uint8Array => raw): void => {
    if (!part || part.packed) return;
    const file = join(dirname(path), part.url);
    const raw = readFileSync(file);
    const data = gzip(pack(open(raw), bytes / 2, byColumn));
    html = html.replace(`/${part.url}"`, (old) => old.replace('.bin', '.packed'));
    part.url = part.url.replace('.bin', '.packed');
    part.packed = true;
    writeFileSync(join(dirname(path), part.url), data);
    rmSync(file);
    done.push(`${part.url} ${mb(raw)} → ${mb(data)} MB`);
  };
  send(heightmap, heightmap.width * 2, false, gunzipSync);
  send(lamps, lamps?.stride ?? 0, true);
  send(parking, parking?.stride ?? 0, true);
  send(walks, 4, true);
  send(traffic, 4, true);
  const fit = join(dir, 'streets/fit.bin');
  if (existsSync(fit) && !manifest.fit) {
    const raw = readFileSync(fit);
    const all = Object.entries(decodeFit(new Uint8Array(gunzipSync(raw)).buffer));
    const part = (late: boolean): Uint8Array => gzip(encodeFit(Object.fromEntries(all.filter(([name]) => LATER.some((l) => l === name) === late)) as unknown as FitColumns, true));
    const [first, rest] = [part(false), part(true)];
    manifest.fit = { first: 'fit-first.packed', rest: 'fit-rest.packed' };
    writeFileSync(join(dirname(fit), manifest.fit.first), first);
    writeFileSync(join(dirname(fit), manifest.fit.rest), rest);
    html = html.replace('/fit.bin"', `/${manifest.fit.first}"`);
    rmSync(fit);
    done.push(`fit ${mb(raw)} → ${mb(first)} MB y, ya jugando, ${mb(rest)}`);
  }
  if (!manifest.split) {
    manifest.split = [];
    for (const file of SPLIT) {
      const parts = existsSync(join(dir, file)) && splitKtx2(readFileSync(join(dir, file)));
      if (!parts) continue;
      writeFileSync(join(dir, halfOf(file)), parts.half);
      writeFileSync(join(dir, restOf(file)), parts.rest);
      html = html.replace(`"${file}"`, `"${halfOf(file)}"`);
      manifest.split.push(file);
      done.push(`${file} ${mb(parts.half)} + ${mb(parts.rest)} MB`);
    }
  }
  replace(path, JSON.stringify(manifest));
  replace(page, html);
  console.log(`[pack-world] ${done.join(' · ')}`);
}

/** Al publicar: lo que hay que bajar para entrar, con menos peso. En desarrollo el juego lee el mapa como está. */
export function packWorld(): Plugin {
  let dir = '';
  return {
    name: 'pack-world',
    apply: 'build',
    configResolved: ({ root, build }) => {
      dir = resolve(root, build.outDir);
    },
    closeBundle: () => packFolder(dir),
  };
}
