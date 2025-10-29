// Resolvedor profundo de $ref (interno/externo) e mescla de allOf, com estatísticas e warnings
import path from 'node:path';

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function isObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function isArray(v) { return Array.isArray(v); }

function refNameFrom(ref) {
  if (typeof ref !== 'string') return null;
  const m = ref.match(/#\/components\/schemas\/(.+)$/);
  return m ? m[1] : null;
}

function mergeArraysUnique(a = [], b = []) {
  const s = new Set([...(a || []), ...(b || [])]);
  return Array.from(s);
}

function mergeDescriptions(top, incoming, warnings) {
  if (!top) return incoming || '';
  if (!incoming) return top;
  if (incoming !== top) warnings.push('Descrição divergente mesclada.');
  return top + '\n---\n' + incoming;
}

function mergeSchemas(base, add, warnings) {
  if (!isObject(add)) return base;
  if (!isObject(base)) return clone(add);

  const out = clone(base);

  // type/format
  if (add.type && add.type !== base.type) {
    // manter o do base (topo), avisar
    warnings.push(`Conflito de type (base=${base.type}, add=${add.type})`);
  }
  if (add.format && add.format !== base.format) {
    warnings.push(`Conflito de format (base=${base.format}, add=${add.format})`);
  }

  // description
  if (add.description) {
    out.description = mergeDescriptions(base.description, add.description, warnings);
  }

  // required (união)
  if (Array.isArray(add.required)) {
    out.required = mergeArraysUnique(base.required, add.required);
  }

  // properties (deep merge por property)
  if (isObject(add.properties)) {
    out.properties = out.properties && isObject(out.properties) ? out.properties : {};
    for (const [k, v] of Object.entries(add.properties)) {
      if (out.properties[k]) {
        out.properties[k] = mergeSchemas(out.properties[k], v, warnings);
      } else {
        out.properties[k] = clone(v);
      }
    }
  }

  // items
  if (isObject(add.items)) {
    if (out.items) {
      out.items = mergeSchemas(out.items, add.items, warnings);
    } else {
      out.items = clone(add.items);
    }
  }

  // additionalProperties
  if (typeof add.additionalProperties !== 'undefined') {
    if (isObject(add.additionalProperties) && isObject(out.additionalProperties)) {
      out.additionalProperties = mergeSchemas(out.additionalProperties, add.additionalProperties, warnings);
    } else {
      // boolean ou substituição direta
      out.additionalProperties = clone(add.additionalProperties);
    }
  }

  // demais chaves: preferir as do add quando não conflitam com estruturas acima
  for (const [k, v] of Object.entries(add)) {
    if (['type', 'format', 'description', 'required', 'properties', 'items', 'additionalProperties', 'allOf', 'oneOf', 'anyOf', '$ref'].includes(k)) continue;
    out[k] = clone(v);
  }

  return out;
}

function countRefs(node) {
  let count = 0;
  const stack = [node];
  while (stack.length) {
    const current = stack.pop();
    if (!isObject(current) && !isArray(current)) continue;
    if (isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (typeof current.$ref === 'string') count++;
    for (const value of Object.values(current)) stack.push(value);
  }
  return count;
}

export function resolveSchemaDeep(node, allSchemas, ctx) {
  const stats = ctx?.stats || { allOfMerges: 0, warnings: [] };
  if (!stats.warnings) stats.warnings = [];
  const warn = (msg) => stats.warnings.push(msg);
  const baseDir = ctx?.baseDir || process.cwd();
  const extCache = ctx?.externalCache || new Map();
  const getExternalSchemas = ctx?.getExternalSchemas;
  const maxPasses = Number.isInteger(ctx?.maxPasses) ? ctx.maxPasses : 10;
  const sharedSchemas = ctx?.sharedSchemas || null;

  function loadExternalSchemas(filePart) {
    if (!filePart || typeof getExternalSchemas !== 'function') return null;
    try {
      const abs = path.isAbsolute(filePart) ? filePart : path.resolve(baseDir, filePart);
      if (extCache.has(abs)) return extCache.get(abs);
      const loaded = getExternalSchemas(abs) || {};
      extCache.set(abs, loaded);
      return loaded;
    } catch (e) {
      warn(`Falha ao carregar ref externo ${filePart}: ${e?.message || e}`);
      return null;
    }
  }

  function resolveRefNode(nodeWithRef, refTrail) {
    const refStr = nodeWithRef?.$ref;
    if (typeof refStr !== 'string') return clone(nodeWithRef);
    const nextTrail = new Set(refTrail || []);
    if (nextTrail.has(refStr)) {
      warn(`Detecção de ciclo em $ref: ${refStr}`);
      return clone(nodeWithRef);
    }
    nextTrail.add(refStr);

    const internalName = refNameFrom(refStr);
    let target = null;
    if (internalName) {
      target = allSchemas?.[internalName] ?? sharedSchemas?.[internalName];
    } else {
      const [filePart, frag] = refStr.split('#');
      const name = refNameFrom('#' + (frag || ''));
      if (filePart && name) {
        const externalSchemas = loadExternalSchemas(filePart);
        target = externalSchemas ? externalSchemas[name] : null;
      } else {
        warn(`$ref externo inválido ou sem suporte: ${refStr}`);
      }
    }
    if (!isObject(target)) {
      warn(`$ref não encontrado: ${refStr}`);
      return clone(nodeWithRef);
    }

    const resolvedTarget = resolveNode(clone(target), nextTrail);
    const siblings = clone(nodeWithRef);
    delete siblings.$ref;
    const resolvedSiblings = resolveNode(siblings, nextTrail);
    return mergeSchemas(resolvedTarget, resolvedSiblings, stats.warnings);
  }

  function resolveNode(n, refTrail) {
    if (!isObject(n) && !isArray(n)) return n;
    if (isArray(n)) return n.map(el => resolveNode(el, refTrail));

    if (typeof n.$ref === 'string') {
      return resolveRefNode(n, refTrail);
    }

    let nodeCopy = clone(n);

    if (Array.isArray(nodeCopy.allOf) && nodeCopy.allOf.length > 0) {
      stats.allOfMerges++;
      let acc = {};
      for (const part of nodeCopy.allOf) {
        const resPart = resolveNode(part, refTrail);
        acc = mergeSchemas(acc, resPart, stats.warnings);
      }
      const rest = clone(nodeCopy);
      delete rest.allOf;
      const resolvedRest = resolveNode(rest, refTrail);
      nodeCopy = mergeSchemas(acc, resolvedRest, stats.warnings);
    } else {
      for (const key of ['oneOf', 'anyOf']) {
        if (Array.isArray(nodeCopy[key])) {
          nodeCopy[key] = nodeCopy[key].map(el => resolveNode(el, refTrail));
        }
      }

      if (isObject(nodeCopy.properties)) {
        const props = {};
        for (const [k, v] of Object.entries(nodeCopy.properties)) {
          props[k] = resolveNode(v, refTrail);
        }
        nodeCopy.properties = props;
      }

      if (isObject(nodeCopy.items)) {
        nodeCopy.items = resolveNode(nodeCopy.items, refTrail);
      }

      if (isObject(nodeCopy.additionalProperties)) {
        nodeCopy.additionalProperties = resolveNode(nodeCopy.additionalProperties, refTrail);
      }
    }

    return nodeCopy;
  }

  function collectRefTargets(root) {
    const targets = [];
    const stack = [{ parent: null, key: null, node: root, path: [], inAlt: false }];
    while (stack.length) {
      const { parent, key, node, path: currentPath, inAlt } = stack.pop();
      if (!isObject(node) && !isArray(node)) continue;

      if (isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) {
          stack.push({ parent: node, key: i, node: node[i], path: currentPath.concat(i), inAlt });
        }
        continue;
      }

      if (!inAlt && typeof node.$ref === 'string') {
        targets.push({ parent, key, path: currentPath.slice(), node, ref: node.$ref });
        continue;
      }

      for (const [childKey, value] of Object.entries(node)) {
        const nextInAlt = inAlt || childKey === 'oneOf' || childKey === 'anyOf';
        stack.push({ parent: node, key: childKey, node: value, path: currentPath.concat(childKey), inAlt: nextInAlt });
      }
    }
    return targets;
  }

  const visited = new Set();
  let schema = resolveNode(clone(node));
  let pass = 0;

  while (pass < maxPasses) {
    const targets = collectRefTargets(schema);
    if (!targets.length) break;
    let mutated = false;
    for (const target of targets) {
      const pathKey = target.path.length ? target.path.map(String).join('.') : '$root';
      const visitKey = `${target.ref}::${pathKey}`;
      if (visited.has(visitKey)) continue;
      const resolved = resolveRefNode(target.node, new Set());
      if (target.parent && target.key !== null && typeof target.key !== 'undefined') {
        target.parent[target.key] = resolved;
      } else {
        schema = resolved;
      }
      visited.add(visitKey);
      mutated = true;
    }
    if (!mutated) break;
    pass++;
  }

  stats.fixpointPasses = pass;
  stats.visitedRefs = visited.size;
  stats.refsLeft = countRefs(schema);

  return { schema, stats };
}

// Varredura dirigida: substitui $ref remanescentes utilizando a mesma rotina de resolução
export function inlineResidualRefs(node, allSchemas, ctx) {
  return resolveSchemaDeep(node, allSchemas, ctx).schema;
}
