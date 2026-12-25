/**
 * Los topes del código: cuántos avisos de oxlint (.oxlintrc.json) tiene hoy cada archivo, por regla. Solo bajan.
 *
 *   npm run limits
 *
 * los escribe de nuevo en tests/limits.json después de arreglar algo o de mover un archivo, y se niega si alguno sube.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

/** Avisos por regla y, dentro de cada una, por archivo. */
export type Counts = Record<string, Record<string, number>>;

const FILE = 'tests/limits.json';
const FOLDERS = ['src', 'server', 'pipeline', 'tests', 'tools'];

const run = (command: string, ...args: string[]): string => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 });

export function countNow(): Counts {
  // Con una regla en «error» sale con código 1: igual dice qué archivo la rompió, y eso es lo que se compara.
  const { stdout, stderr, error } = spawnSync('node_modules/.bin/oxlint', ['-f', 'json', ...FOLDERS], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (!stdout) throw error ?? new Error(`oxlint no respondió: ${stderr}`);
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { code: string; filename: string }[];
  };
  const counts: Counts = {};
  for (const { code, filename } of diagnostics) {
    const files = (counts[code] ??= {});
    files[filename] = (files[filename] ?? 0) + 1;
  }
  return counts;
}

export const keptLimits = (): Counts => JSON.parse(readFileSync(FILE, 'utf8')) as Counts;

/** Dónde hay más avisos que los guardados, y dónde menos. */
export function compare(now: Counts, kept: Counts): { over: string[]; under: string[] } {
  const over: string[] = [];
  const under: string[] = [];
  for (const rule of new Set([...Object.keys(now), ...Object.keys(kept)])) {
    for (const file of new Set([...Object.keys(now[rule] ?? {}), ...Object.keys(kept[rule] ?? {})])) {
      const [has, limit] = [now[rule]?.[file] ?? 0, kept[rule]?.[file] ?? 0];
      if (has !== limit) (has > limit ? over : under).push(`${file}: ${has} de ${rule}, tope ${limit}`);
    }
  }
  return { over, under };
}

const filesOf = (counts: Counts): string[] => [...new Set(Object.values(counts).flatMap((files) => Object.keys(files)))];

/**
 * Los topes que valen después de mover archivos: uno nuevo se queda con los de uno que ya no está, si le alcanzan regla
 * por regla. Cada uno que se fue tiene un solo heredero. `before`: los archivos que había cuando se guardaron los topes;
 * uno de esos no es nuevo aunque no tuviera avisos. `exists`: los que hay ahora.
 */
export function inherit(now: Counts, kept: Counts, before: ReadonlySet<string>, exists: (file: string) => boolean): Counts {
  const gone = filesOf(kept).filter((file) => !exists(file));
  const fresh = filesOf(now).filter((file) => !before.has(file) && !Object.values(kept).some((files) => file in files));
  const enough = (from: string, to: string): boolean => Object.keys(now).every((rule) => (now[rule][to] ?? 0) <= (kept[rule]?.[from] ?? 0));
  const heirs = new Map<string, string>();
  /** Le busca uno a `file`; si ya tenía heredero, a ese le busca otro. */
  const settle = (file: string, tried: Set<string>): boolean =>
    gone.some((from) => {
      if (tried.has(from) || !enough(from, file)) return false;
      tried.add(from);
      const heir = heirs.get(from);
      if (heir !== undefined && !settle(heir, tried)) return false;
      heirs.set(from, file);
      return true;
    });
  for (const file of fresh) settle(file, new Set());
  return Object.fromEntries(
    Object.entries(kept).map(([rule, files]) => [rule, Object.fromEntries(Object.entries(files).map(([file, n]) => [heirs.get(file) ?? file, n]))]),
  );
}

/** Los archivos que había en el commit que guardó los topes por última vez. */
function filesBefore(): Set<string> {
  const commit = run('git', 'log', '-1', '--format=%H', '--', FILE).trim() || 'HEAD';
  return new Set(run('git', 'ls-tree', '-r', '-z', '--name-only', commit).split('\0'));
}

/** Siempre en el mismo orden, para que en git se vea solo lo que cambió. */
const sorted = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));

function update(): void {
  const now = countNow();
  const present = new Set(run('git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate').split('\0'));
  for (const file of run('git', 'ls-files', '-z', '--deleted').split('\0')) present.delete(file);
  const { over, under } = compare(now, inherit(now, keptLimits(), filesBefore(), (file) => present.has(file)));
  if (over.length) {
    console.error(`Los topes solo bajan. Sube:\n  ${over.join('\n  ')}`);
    process.exitCode = 1;
    return;
  }
  const rules = Object.entries(now).map(([rule, files]) => [rule, sorted(files)]);
  writeFileSync(FILE, `${JSON.stringify(sorted(Object.fromEntries(rules)), null, 2)}\n`);
  console.log(under.length ? `Bajó:\n  ${under.join('\n  ')}` : 'Ningún aviso de más ni de menos.');
}

if (import.meta.main) update();
