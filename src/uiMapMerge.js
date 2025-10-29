// Mescla ui-map por schema e propriedade, com precedência para o ui-map

function deepMerge(target, source) {
  if (Array.isArray(target) || Array.isArray(source)) return source;
  if (typeof target !== 'object' || target === null) return source;
  if (typeof source !== 'object' || source === null) return target;
  const out = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (k in target) out[k] = deepMerge(target[k], v);
    else out[k] = v;
  }
  return out;
}

export function mergeWithUiMap(schemaName, schema, uiMap) {
  const cloned = JSON.parse(JSON.stringify(schema || {}));
  const mapForSchema = uiMap?.[schemaName];
  if (!mapForSchema || !cloned?.properties) return cloned;

  for (const [propName, override] of Object.entries(mapForSchema)) {
    const prop = cloned.properties[propName];
    if (!prop) continue;
    // se override tiver 'x-ui', mesclar no prop['x-ui']
    if (override && typeof override === 'object') {
      if (override['x-ui']) {
        prop['x-ui'] = deepMerge(prop['x-ui'] || {}, override['x-ui']);
      }
      // opcional: mesclar chaves de schema (ex.: enumLabels → armazenar em x-ui)
      for (const [k, v] of Object.entries(override)) {
        if (k === 'x-ui') continue;
        // permitir sobrescrever outras chaves do schema se fornecidas
        prop[k] = v;
      }
    }
  }
  return cloned;
}

