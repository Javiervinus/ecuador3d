import { expect, test } from 'vitest';

/*
 * En qué orden abre el juego sus partes. Una parte lee la config al abrirse: si lo hace antes que core/profile.ts la ajuste al
 * dispositivo, un teléfono juega con los valores de una computadora, y nada falla ni avisa.
 */

const FILES = import.meta.glob<string>('../src/**/*.{ts,css}', { query: '?raw', import: 'default', eager: true });

/** Lo que un archivo abre, en el orden en que lo escribe. Los tipos no cuentan: al compilar desaparecen. */
function opens(file: string): string[] {
  const found: string[] = [];
  for (const [, names = '', path] of (FILES[file] ?? '').matchAll(/^(?:import|export)\s(?!type\b)(?:([^;']*?)\sfrom\s)?'(\.[^']+)'/gm)) {
    const listed = /^\{([\s\S]*)\}$/.exec(names.trim())?.[1].split(',').filter((name) => name.trim());
    if (listed?.every((name) => name.trim().startsWith('type '))) continue;
    const { pathname } = new URL(path, `file:///${file.replace('../', '')}`);
    const key = `..${pathname}`;
    const full = [key, `${key}.ts`].find((name) => name in FILES);
    if (full) found.push(full);
  }
  return found;
}

/** Cada parte en el orden en que se ejecuta: primero todo lo que abre, y después ella. */
function order(from: string): string[] {
  const seen = new Set<string>();
  const done: string[] = [];
  const go = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    opens(file).forEach(go);
    done.push(file);
  };
  go(from);
  return done;
}

const ORDER = order('../src/main.ts');

test('la config se ajusta al dispositivo antes de que otra parte la lea', () => {
  const profile = ORDER.indexOf('../src/core/profile.ts');
  expect(profile).toBeGreaterThan(-1);
  // Con qué se avisa si algo falla va antes, y quien sabe aplicar un perfil: ninguno depende del dispositivo.
  expect(ORDER.slice(0, profile)).toEqual(['../src/core/bootGuard.ts', '../src/core/failures.ts', '../src/ui/bootNotice.css', '../src/ui/bootNotice.ts', '../src/core/profileFiles.ts']);
});

test('ningún worker abre los archivos de los barrios: lo suyo le llega en un mensaje', () => {
  const workers = Object.keys(FILES).filter((file) => file.endsWith('Worker.ts'));
  expect(workers.length).toBeGreaterThan(5);
  expect(ORDER).toContain('../src/world/districtFiles.ts');
  expect(workers.filter((file) => order(file).includes('../src/world/districtFiles.ts'))).toEqual([]);
});

test('los estilos generales van al final: cambian los de cada pieza', () => {
  const styles = ORDER.filter((file) => file.endsWith('.css'));
  expect(styles.at(-1)).toBe('../src/ui/styles.css');
  expect(styles).toContain('../src/ui/search.css');
});
