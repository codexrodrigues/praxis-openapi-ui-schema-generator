// Apply resource-map rules to enrich x-ui for FK-like fields

import path from 'node:path';

function toKebabCase(s) {
  if (!s) return '';
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .replace(/\s+/g, '-')
    .toLowerCase();
}

function stripIdSuffix(name) {
  if (!name) return name;
  if (/Uuid$/i.test(name)) return name.replace(/Uuid$/i, '');
  if (/Id$/i.test(name)) return name.replace(/Id$/i, '');
  return name;
}

function template(str, ctx) {
  return String(str || '').replace(/\{([^}]+)\}/g, (_, key) => {
    const k = String(key).trim();
    return Object.prototype.hasOwnProperty.call(ctx, k) ? String(ctx[k]) : '';
  });
}

function buildNameVariants(propName) {
  const base = stripIdSuffix(propName || '');
  const kebabCaseName = toKebabCase(base);
  const lowerCaseName = base.toLowerCase();
  const upperCaseName = base.toUpperCase();
  const pascalCaseName = base.charAt(0).toUpperCase() + base.slice(1);
  const camelCaseName = base.charAt(0).toLowerCase() + base.slice(1);
  const snakeCaseName = base
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/\s+/g, '_')
    .toLowerCase();
  return { base, kebabCaseName, lowerCaseName, upperCaseName, pascalCaseName, camelCaseName, snakeCaseName };
}

function matchRule(ruleMatch = {}, propName, prop) {
  const name = String(propName || '');
  const type = prop?.type;
  const format = prop?.format;
  if (ruleMatch.nameSuffix && !name.endsWith(ruleMatch.nameSuffix)) return false;
  if (ruleMatch.namePrefix && !name.startsWith(ruleMatch.namePrefix)) return false;
  if (ruleMatch.nameEquals && name !== ruleMatch.nameEquals) return false;
  if (ruleMatch.nameRegex) {
    try { const rx = new RegExp(ruleMatch.nameRegex, 'i'); if (!rx.test(name)) return false; } catch { return false; }
  }
  if (ruleMatch.type && type !== ruleMatch.type) return false;
  if (ruleMatch.format && format !== ruleMatch.format) return false;
  return true;
}

function ruleSpecificity(ruleMatch = {}) {
  let s = 0;
  if (ruleMatch.nameEquals) s += 6;
  if (ruleMatch.nameRegex) s += 5;
  if (ruleMatch.nameSuffix) s += 3;
  if (ruleMatch.namePrefix) s += 3;
  if (ruleMatch.type) s += 1;
  if (ruleMatch.format) s += 1;
  return s;
}

function applyRuleToProp(rule, propName, prop) {
  const names = buildNameVariants(propName);
  const endpoint = template(rule.endpoint || '', names);
  if (!endpoint) return null;
  const ui = prop['x-ui'] && typeof prop['x-ui'] === 'object' ? { ...prop['x-ui'] } : {};
  if (!ui.controlType || ui.controlType === 'input') ui.controlType = 'select';
  ui.endpoint = endpoint;
  if (rule.valueField) ui.valueField = rule.valueField;
  if (rule.displayField) ui.displayField = rule.displayField;
  if (!ui.label) {
    // Generate a basic label from the prop name
    const label = names.base
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .trim();
    if (label) ui.label = label.charAt(0).toUpperCase() + label.slice(1);
  }
  return ui;
}

function applyRulesRec(node, rules) {
  if (!node || typeof node !== 'object') return;
  const props = node.properties;
  if (!props || typeof props !== 'object') return;
  for (const [name, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== 'object') continue;
    // Skip if explicit x-ui provided endpoint already
    const hasExplicitEndpoint = !!(prop['x-ui'] && prop['x-ui'].endpoint);
    const type = prop.type;
    const format = prop.format;
    // Apply only to scalar UUID-like fields
    const candidate = type === 'string' && (format === 'uuid' || /Uuid$/i.test(name));
    if (candidate && !hasExplicitEndpoint) {
      let best = null;
      for (const rule of rules) {
        if (!rule || typeof rule !== 'object') continue;
        const rm = rule.match || {};
        if (!matchRule(rm, name, prop)) continue;
        const score = ruleSpecificity(rm);
        if (!best || score >= best.score) best = { rule, score };
      }
      if (best && best.rule) {
        const ui = applyRuleToProp(best.rule, name, prop);
        if (ui && Object.keys(ui).length) prop['x-ui'] = ui;
      }
    }
    // Recurse into nested objects
    const isObject = prop.type === 'object' || (prop.type === undefined && prop.properties);
    if (isObject) applyRulesRec(prop, rules);
  }
}

export function applyResourceMap(schema, resourceMap) {
  if (!schema || typeof schema !== 'object') return schema;
  if (!resourceMap || typeof resourceMap !== 'object') return schema;
  const rules = Array.isArray(resourceMap.rules) ? resourceMap.rules : [];
  if (!rules.length) return schema;
  const cloned = JSON.parse(JSON.stringify(schema));
  applyRulesRec(cloned, rules);
  return cloned;
}
