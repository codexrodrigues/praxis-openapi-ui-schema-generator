// Expansão superficial de $ref internos para facilitar inspeção/inferência

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function extractRefName(ref) {
  if (typeof ref !== 'string') return null;
  const m = ref.match(/#\/components\/schemas\/(.+)$/);
  return m ? m[1] : null;
}

export function expandRefsInPlace(node, allSchemas, seen = new Set()) {
  if (!node || typeof node !== 'object') return;

  // properties
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) {
      if (v && typeof v === 'object' && typeof v['$ref'] === 'string') {
        const name = extractRefName(v['$ref']);
        if (name && allSchemas[name] && !seen.has(name)) {
          const repl = deepClone(allSchemas[name]);
          node.properties[k] = repl;
          seen.add(name);
          expandRefsInPlace(repl, allSchemas, seen);
          seen.delete(name);
        }
      } else {
        expandRefsInPlace(v, allSchemas, seen);
      }
    }
  }

  // items
  if (node.items && typeof node.items === 'object') {
    const it = node.items;
    if (typeof it['$ref'] === 'string') {
      const name = extractRefName(it['$ref']);
      if (name && allSchemas[name] && !seen.has(name)) {
        const repl = deepClone(allSchemas[name]);
        node.items = repl;
        seen.add(name);
        expandRefsInPlace(repl, allSchemas, seen);
        seen.delete(name);
      }
    } else {
      expandRefsInPlace(it, allSchemas, seen);
    }
  }

  // compositions (shallow replace elements that are $ref)
  for (const key of ['allOf', 'oneOf', 'anyOf']) {
    if (Array.isArray(node[key])) {
      node[key] = node[key].map(el => {
        if (el && typeof el === 'object' && typeof el['$ref'] === 'string') {
          const name = extractRefName(el['$ref']);
          if (name && allSchemas[name]) {
            const repl = deepClone(allSchemas[name]);
            expandRefsInPlace(repl, allSchemas, seen);
            return repl;
          }
        }
        expandRefsInPlace(el, allSchemas, seen);
        return el;
      });
    }
  }
}

