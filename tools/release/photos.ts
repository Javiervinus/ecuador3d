/** Las mismas fotos en las dos versiones, con todo quieto, comparadas punto por punto. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Tab } from './browser.ts';

/** Diferencia (de 255) que ya se nota en un punto. La cuenta entera va en el informe, también lo que no llega. */
const VISIBLE = 8;
/**
 * Puntos sueltos (de 921.600) que cambian solos de una entrada a otra, con la misma versión: caras casi pegadas, a
 * kilómetros. En cinco entradas de la publicada fueron de 0 a 27.
 */
const SPECKS = 40;

interface Photo {
  png: Buffer;
  /** Dos seguidas salieron iguales: ya no llega ni se mueve nada. */
  still: boolean;
}

export interface PhotoResult {
  name: string;
  problem: string | null;
  detail: string;
}

async function photo(tab: Tab): Promise<Photo> {
  const { png, still } = await tab.ask<{ png: string; still: boolean }>('__test.photograph()');
  return { png: Buffer.from(png, 'base64'), still };
}

interface Difference {
  points: number;
  visible: number;
  worst: number;
  picture: Buffer;
}

async function compare(a: Buffer, b: Buffer): Promise<Difference> {
  const [one, two] = await Promise.all([a, b].map((png) => sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  const { width, height } = one.info;
  if (one.data.length !== two.data.length) throw new Error('Las dos fotos no miden lo mismo');
  const out = Buffer.alloc(width * height);
  let [points, visible, worst] = [0, 0, 0];
  for (let k = 0; k < out.length; k++) {
    const gap = Math.max(...[0, 1, 2].map((c) => Math.abs(one.data[k * 3 + c] - two.data[k * 3 + c])));
    if (!gap) continue;
    points++;
    if (gap > VISIBLE) visible++;
    worst = Math.max(worst, gap);
    out[k] = Math.min(255, 60 + gap * 4);
  }
  const picture = await sharp(out, { raw: { width, height, channels: 1 } }).png().toBuffer();
  return { points, visible, worst, picture };
}

/** Una foto lisa no prueba nada: el telón de un viaje, o una pared a un palmo. */
async function isFlat(png: Buffer): Promise<boolean> {
  const { channels } = await sharp(png).removeAlpha().stats();
  return channels.every(({ stdev }) => stdev < 6);
}

async function verdict(name: string, [before, now]: Photo[], folder: string): Promise<PhotoResult> {
  await Promise.all([writeFile(join(folder, `${name}-antes.png`), before.png), writeFile(join(folder, `${name}-ahora.png`), now.png)]);
  if (await isFlat(now.png)) return { name, problem: 'salió lisa: no se ve la ciudad', detail: '' };
  if (!before.still || !now.still) return { name, problem: 'algo se sigue moviendo', detail: '' };
  const { points, visible, worst, picture } = await compare(before.png, now.png);
  if (!points) return { name, problem: null, detail: 'idéntica' };
  await writeFile(join(folder, `${name}-diferencia.png`), picture);
  return { name, problem: points > SPECKS ? 'cambió' : null, detail: `${points} puntos distintos, ${visible} se notan, el peor por ${worst} de 255` };
}

const both = <T>(tabs: Tab[], job: (tab: Tab) => Promise<T>): Promise<T[]> => Promise.all(tabs.map(job));

/**
 * Cambiar la hora sin moverse tiene que verse igual que entrar a esa hora: se llega al mediodía desde la noche, y volver a
 * pintar todo no puede cambiar nada. Las dos versiones pasan por ahí, para seguir en el mismo día (cada cambio de hora
 * avanza el calendario, y con él el sol); la foto es solo de la de ahora.
 */
async function throughTheNight(tabs: Tab[], folder: string): Promise<PhotoResult> {
  await both(tabs, (tab) => tab.ask("__test.light('noon', false, false)"));
  const changed = await photo(tabs[1]);
  await both(tabs, (tab) => tab.ask("__test.light('noon', false, true)"));
  return verdict('de-noche-a-mediodia', [await photo(tabs[1]), changed], folder);
}

/** Qué se fotografía y con qué luz (views.json). `at`, dónde se para el jugador; `eye` y `look`, la cámara y a dónde mira, desde él. */
interface ViewList {
  light: { hour: string; rain: boolean }[];
  views: { name: string; at: number[]; eye: number[]; look: number[] }[];
}

export async function comparePhotos(tabs: Tab[], views: string, folder: string, tell: (result: PhotoResult) => void): Promise<void> {
  const list = JSON.parse(await readFile(views, 'utf8')) as ViewList;
  await mkdir(folder, { recursive: true });
  // Primero, que termine de llegar lo de la entrada: de lejos se ve lo que quedó armado antes, y tiene que ser lo mismo.
  await both(tabs, (tab) => tab.ask('(async () => { __test.holdStill(); await __test.settled(3, 40); })()'));
  for (const { name, ...view } of list.views) {
    await both(tabs, (tab) => tab.ask(`__test.goTo(${JSON.stringify(view)})`));
    for (const { hour, rain } of list.light) {
      await both(tabs, (tab) => tab.ask(`__test.light('${hour}', ${rain}, true)`));
      const taken = await both(tabs, photo);
      tell(await verdict(`${name}-${hour}${rain ? '-lluvia' : ''}`, taken, folder));
    }
  }
  tell(await throughTheNight(tabs, folder));
}
