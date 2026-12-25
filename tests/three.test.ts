/**
 * Las partes de three.js que el juego usa por dentro y que nadie promete que sigan iguales: métodos privados, los que
 * cambia por otros y los que hereda y completa. Al subir la versión de three.js, falla con el nombre de lo que cambió y
 * quién lo usa: se lee la parte nueva, se revisa ese archivo, y `npm test -- -u` guarda la huella.
 */
import { readFile } from 'node:fs/promises';
import { REVISION } from 'three/webgpu';
import { expect, test } from 'vitest';
import { digest } from './fingerprint';

const SOURCES = import.meta.glob<string>('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });

/** Cómo se nota en nuestro código que se usa algo de adentro. */
const USES = [
  // renderer._pipelines, { _nodes }, '_getChildren'
  /[.{,'"[]\s*(_[a-z]\w+)/g,
  // backend.draw = function…, prototype.dispose = (…) => …
  /\.(\w+) = (?:async )?(?:function\b|\([^()]*\)(?:: [\w<>[\]. |]+)? =>)/g,
  // super.setup(builder)
  /\bsuper\.(\w+)\(/g,
];

function usesIn(code: string): Set<string> {
  // Lo que un archivo declara para sí mismo no es de three.js.
  const own = new Set([...code.matchAll(/\b(?:let|const|function) (_\w+)|(?:private|readonly|protected) (_\w+)/g)].map((m) => m[1] ?? m[2]));
  return new Set(USES.flatMap((use) => [...code.matchAll(use)].map((m) => m[1])).filter((name) => !own.has(name)));
}

interface Part {
  owner: string;
  body: string;
}

/** Los métodos de cada clase de three.js, por nombre, y las líneas donde llena cada dato privado. */
function partsOf(code: string): Map<string, Part[]> {
  const parts = new Map<string, Part[]>();
  const add = (name: string, owner: string, body: string): void => void parts.set(name, [...(parts.get(name) ?? []), { owner, body }]);
  for (const [, owner, inside] of code.matchAll(/^class (\w+)[^\n]*\{\n([\s\S]*?)^\}/gm)) {
    for (const [body, name] of inside.matchAll(/^\t(?:static |async |get |set |\*)*(\w+)\([^\n]*\) \{\n[\s\S]*?^\t\}/gm)) add(name, owner, body);
    const fills = new Map<string, string>();
    for (const [line, name] of inside.matchAll(/^\t+this\.(_\w+) = [^\n]*/gm)) fills.set(name, `${fills.get(name) ?? ''}${line.trim()}\n`);
    for (const [name, lines] of fills) add(name, owner, lines);
  }
  return parts;
}

test('lo que el juego usa de three.js por dentro sigue igual', async () => {
  const files = ['three.core.js', 'three.webgpu.js'].map((file) => readFile(new URL(`../node_modules/three/build/${file}`, import.meta.url), 'utf8'));
  const parts = partsOf((await Promise.all(files)).join('\n'));
  const users = new Map<string, string[]>();
  for (const [path, code] of Object.entries(SOURCES)) {
    if (!/three|\/tsl'/.test(code)) continue;
    for (const name of usesIn(code)) if (parts.has(name)) users.set(name, [...(users.get(name) ?? []), path.replace('../', '')]);
  }
  const lines = [...users].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, by]) => {
    const where = parts.get(name)!.map(({ owner, body }) => `${owner} ${digest(body)}`);
    return `${name}: ${where.join(', ')}\n  lo usa ${by.sort().join(', ')}\n`;
  });
  await expect(`three.js ${REVISION}\n${lines.join('')}`).toMatchFileSnapshot('golden/three.txt');
});
