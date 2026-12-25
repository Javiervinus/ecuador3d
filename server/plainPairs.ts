import type { Plugin } from 'vite';

/** Lo que hace falta del árbol de Rolldown (ESTree): el tipo, dónde empieza y dónde termina. */
interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isNode = (value: unknown): value is Node => !!value && typeof (value as Node).type === 'string';

/** Las parejas nombre-valor de `[a, [b, c]] = [x, [y, z]]`, o nada si no se corresponden una a una. */
function pairs(names: Node, values: Node): [Node, Node][] | null {
  const [left, right] = [names.elements as (Node | null)[], values.elements as (Node | null)[]];
  if (left.length !== right.length) return null;
  const out: [Node, Node][] = [];
  for (let k = 0; k < left.length; k++) {
    const [name, value] = [left[k], right[k]];
    if (!name || !value || value.type === 'SpreadElement') return null;
    if (name.type === 'Identifier') out.push([name, value]);
    else {
      const inner = name.type === 'ArrayPattern' && value.type === 'ArrayExpression' ? pairs(name, value) : null;
      if (!inner) return null;
      out.push(...inner);
    }
  }
  return out;
}

/**
 * Al publicar, `const [a, b] = [x, y]` se escribe `const a = x, b = y`. Es lo mismo, pero el primero crea una lista en
 * cada paso, y con ellas en las cuentas de la ciudad (cientos de sitios, millones de pasos) la entrada llenaba la
 * memoria de listas que ya nadie usaba. Solo toca las que se corresponden una a una; el código fuente no cambia.
 */
export function plainPairs(): Plugin {
  return {
    name: 'plain-pairs',
    apply: 'build',
    transform: {
      filter: { id: /\/src\/.*\.ts/, code: /\b(?:const|let|var)\s*\[/ },
      handler(code) {
        const found: { node: Node; pairs: [Node, Node][] }[] = [];
        const visit = (node: Node): void => {
          if (node.type === 'VariableDeclarator' && isNode(node.id) && isNode(node.init) && node.id.type === 'ArrayPattern' && node.init.type === 'ArrayExpression') {
            const made = pairs(node.id, node.init);
            if (made?.length) found.push({ node, pairs: made });
          }
          for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.filter(isNode).forEach(visit);
            else if (isNode(value)) visit(value);
          }
        };
        visit(this.parse(code) as unknown as Node);
        if (!found.length) return null;
        /** El código entre dos puntos, con lo de adentro ya cambiado (un valor puede traer una función con más parejas). */
        const written = (from: number, to: number): string => {
          let [text, at] = ['', from];
          for (const { node, pairs: made } of found) {
            if (node.start < at || node.end > to) continue;
            const plain = made.map(([name, value]) => {
              const own = written(value.start, value.end);
              return `${code.slice(name.start, name.end)} = ${value.type === 'SequenceExpression' ? `(${own})` : own}`;
            });
            text += code.slice(at, node.start) + plain.join(', ');
            at = node.end;
          }
          return text + code.slice(at, to);
        };
        return { code: written(0, code.length), map: null };
      },
    },
  };
}
