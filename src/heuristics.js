// Heurísticas simples para inferir x-ui a partir de JSON Schema/OpenAPI

export function generateLabel(fieldName) {
  if (!fieldName) return '';
  return fieldName
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function inferControlType(prop) {
  const type = prop?.type;
  const format = prop?.format;
  const hasEnum = Array.isArray(prop?.enum) && prop.enum.length > 0;

  // array
  if (type === 'array') {
    const items = prop.items || {};
    if (Array.isArray(items.enum) && items.enum.length > 0) return 'multiSelect';
    return 'textarea'; // fallback para arrays arbitrários
  }

  // boolean
  if (type === 'boolean') return 'checkbox';

  // number/integer
  if (type === 'integer' || type === 'number') return 'numericTextBox';

  // string
  if (type === 'string') {
    if (format === 'date') return 'date';
    if (format === 'date-time') return 'dateTime';
    if (hasEnum) return 'select';
    if (typeof prop.maxLength === 'number' && prop.maxLength > 255) return 'textarea';
    return 'input';
  }

  // object (sem x-ui explícito)
  if (type === 'object') return undefined; // frontend costuma ignorar sem x-ui

  return 'input';
}

const DOMAIN_ID_HINTS = [
  {
    pattern: /Aluno/i,
    boosts: [
      { regex: /^alunoUuid$/i, weight: 4 },
      { regex: /^registro$/i, weight: 2 }
    ]
  },
  {
    pattern: /Matricula/i,
    boosts: [
      { regex: /^matriculaUuid$/i, weight: 4 },
      { regex: /^numeroMatricula$/i, weight: 3 }
    ]
  },
  {
    pattern: /(Escola|UnidadeEnsino|Instituicao)/i,
    boosts: [
      { regex: /^escolaUuid$/i, weight: 4 },
      { regex: /^unidadeEnsinoUuid$/i, weight: 4 },
      { regex: /^codigo$/i, weight: 2 }
    ]
  }
];

const DISPLAY_DOMAIN_HINTS = [
  {
    pattern: /Aluno/i,
    boosts: [
      { regex: /(^|\.)nomeCompleto$/i, weight: 8 },
      { regex: /(^|\.)registro$/i, weight: 12 },
      { regex: /(^|\.)descricao$/i, weight: 4 },
      { regex: /^pessoa\.nomeCompleto$/i, weight: 9 },
      { regex: /^instituicaoAnterior\./i, weight: -4 },
      { regex: /^unidadeFisica\./i, weight: -2 }
    ]
  },
  {
    pattern: /Matricula/i,
    boosts: [
      { regex: /aluno\.nomeCompleto$/i, weight: 8 },
      { regex: /numeroMatricula$/i, weight: 6 },
      { regex: /turma\.(descricao|codigo)$/i, weight: 5 }
    ]
  },
  {
    pattern: /TurmaSerie/i,
    boosts: [
      { regex: /aluno\.nomeCompleto$/i, weight: 8 },
      { regex: /turmaSerie\.(descricao|codigoTurma)$/i, weight: 6 }
    ]
  },
  {
    pattern: /(Escola|UnidadeEnsino|Instituicao)/i,
    boosts: [
      { regex: /(^|\.)nomeCompleto$/i, weight: 8 },
      { regex: /(^|\.)nomeAbreviado$/i, weight: 5 },
      { regex: /(^|\.)descricao$/i, weight: 4 }
    ]
  }
];

function buildRequiredSet(requiredFields) {
  return new Set(Array.isArray(requiredFields) ? requiredFields : []);
}

function getDomainBoost(schemaName, fieldName) {
  if (!schemaName) return 0;
  let boost = 0;
  for (const rule of DOMAIN_ID_HINTS) {
    if (!rule.pattern.test(schemaName)) continue;
    for (const hint of rule.boosts || []) {
      if (hint.regex.test(fieldName)) {
        boost = Math.max(boost, hint.weight || 0);
      }
    }
  }
  return boost;
}

function getDisplayBoost(schemaName, path) {
  if (!schemaName) return 0;
  let boost = 0;
  for (const rule of DISPLAY_DOMAIN_HINTS) {
    if (!rule.pattern.test(schemaName)) continue;
    for (const hint of rule.boosts || []) {
      if (hint.regex.test(path)) boost += hint.weight || 0;
    }
  }
  return boost;
}

function resolveScalarType(prop) {
  if (!prop || typeof prop !== 'object') return null;
  if (prop.type === 'array') return null;
  if (prop.type === 'object') return null;
  if (typeof prop.type === 'string') return prop.type;
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return 'string';
  if (typeof prop.format === 'string') return 'string';
  return null;
}

function scoreIdCandidate(name, prop, ctx) {
  const type = resolveScalarType(prop);
  if (!type) return null;
  const allowed = type === 'string' || type === 'integer' || type === 'number';
  if (!allowed) return null;

  const normalized = name.toLowerCase();
  const desc = typeof prop.description === 'string' ? prop.description.toLowerCase() : '';
  const format = typeof prop.format === 'string' ? prop.format.toLowerCase() : '';
  let score = 0;

  score += type === 'string' ? 1 : 0;
  score += (type === 'integer' || type === 'number') ? 1 : 0;

  if (format === 'uuid') score += 6;
  else if (format === 'int64' || format === 'int32') score += 2;

  if (normalized === 'uuid') score += 8;
  if (normalized === 'id') score += 7;
  if (/uuid$/i.test(name) && normalized !== 'uuid') score += 5;
  if (/^uuid/i.test(name) && normalized !== 'uuid') score += 3;
  if (/id$/i.test(name) && normalized !== 'id') score += 4;
  if (/^id/i.test(name) && normalized !== 'id') score += 4;
  if (/codigo$/i.test(name) || /code$/i.test(name)) score += 2;

  if (desc.includes('identificador') || desc.includes('identificação')) score += 3;
  if (desc.includes('uuid')) score += 2;
  if (desc.includes('código')) score += 1;

  if (ctx.requiredSet?.has(name)) score += 1;

  score += getDomainBoost(ctx.schemaName, name);

  score -= ctx.depth * 2;

  if (score <= 0) return null;
  return { path: ctx.path, score, depth: ctx.depth };
}

function collectIdCandidates(node, options, depth = 0, prefix = []) {
  if (!node || typeof node !== 'object') return [];
  const props = node.properties;
  if (!props || typeof props !== 'object') return [];
  const requiredSet = buildRequiredSet(node.required);
  const candidates = [];
  for (const [name, prop] of Object.entries(props)) {
    const path = prefix.length ? `${prefix.join('.')}.${name}` : name;
    const ctx = { depth, path, schemaName: options.schemaName, requiredSet };
    const candidate = scoreIdCandidate(name, prop, ctx);
    if (candidate) candidates.push(candidate);
    const isObject = prop && typeof prop === 'object' && (prop.type === 'object' || (prop.type === undefined && prop.properties));
    if (isObject && depth < (options.maxDepth ?? 1)) {
      const nested = collectIdCandidates(prop, options, depth + 1, [...prefix, name]);
      candidates.push(...nested);
    }
  }
  return candidates;
}

export function inferIdField(schema, options = {}) {
  if (!schema || typeof schema !== 'object') return null;
  const candidates = collectIdCandidates(schema, {
    schemaName: options.schemaName,
    maxDepth: options.maxDepth ?? 2
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.path.localeCompare(b.path);
  });
  const best = candidates[0];
  const minScore = options.minScore ?? 5;
  if (best.score < minScore) return null;
  return { path: best.path, score: best.score };
}

function toSegments(path) {
  return path.split('.');
}

function generatePathLabel(path) {
  return toSegments(path).map(generateLabel).join(' - ');
}

function slugifySegment(segment) {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

function deriveSchemaBase(schemaName = '') {
  if (!schemaName) return 'schema';
  const trimmed = schemaName.replace(/(Request|Response)?DTO$/i, '');
  return slugifySegment(trimmed || schemaName);
}

function buildI18nKey(schemaName, path, suffix = 'label') {
  const base = deriveSchemaBase(schemaName);
  const segments = toSegments(path).map(slugifySegment);
  return ['ui', base, ...segments, suffix].join('.');
}

function scoreDisplayCandidate(path, prop, options) {
  const type = prop?.type;
  if (!['string', 'integer', 'number', 'boolean'].includes(type)) return null;
  let score = 0;

  if (type === 'string') score += 8;
  if (type === 'integer' || type === 'number') score += 3;
  if (type === 'boolean') score -= 1;

  const name = path.split('.').pop() || '';
  const normalized = name.toLowerCase();
  if (normalized.includes('nome') || normalized.includes('name')) score += 10;
  if (normalized.includes('descricao') || normalized.includes('description')) score += 8;
  if (normalized.includes('titulo') || normalized.includes('title')) score += 7;
  if (normalized.includes('sigla')) score += 5;
  if (normalized.includes('registro')) score += 9;
  if (normalized.includes('codigo') || normalized.includes('code')) score += 5;
  if (normalized.includes('matricula')) score += 7;
  if (normalized.includes('turma')) score += 3;
  if (normalized.includes('uuid') || normalized.endsWith('id')) score -= 6;

  const desc = typeof prop?.description === 'string' ? prop.description.toLowerCase() : '';
  if (desc.includes('nome')) score += 4;
  if (desc.includes('descr') || desc.includes('titulo')) score += 3;
  if (desc.includes('identificador')) score += 1;

  if (Array.isArray(prop?.enum) && prop.enum.length > 0) score += 2;

  if (prop?.format === 'date-time' || prop?.format === 'date') score += 1;

  score += getDisplayBoost(options.schemaName, path);

  if ((options.depth || 0) === 0) score += 3;
  score -= (options.depth || 0) * 4;

  if (path.split('.').length > 2) score -= 2;

  if (score <= 0) return null;
  return { path, score, depth: options.depth || 0, prop };
}

function collectDisplayCandidates(node, options = {}, depth = 0, prefix = []) {
  if (!node || typeof node !== 'object') return [];
  const props = node.properties;
  if (!props || typeof props !== 'object') return [];
  const out = [];
  for (const [name, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== 'object') continue;
    const path = prefix.length ? `${prefix.join('.')}.${name}` : name;
    const candidate = scoreDisplayCandidate(path, prop, { schemaName: options.schemaName, depth });
    if (candidate) out.push(candidate);
    const isObject = prop.type === 'object' || (prop.type === undefined && prop.properties);
    if (isObject && depth < (options.maxDepth ?? 2)) {
      out.push(...collectDisplayCandidates(prop, options, depth + 1, [...prefix, name]));
    }
  }
  return out;
}

function determineDefaultSort(prop) {
  if (!prop || typeof prop !== 'object') return undefined;
  if (prop.type === 'string') return 'asc';
  if (prop.type === 'integer' || prop.type === 'number') return 'desc';
  if (prop.type === 'boolean') return undefined;
  if (prop.format === 'date-time' || prop.format === 'date') return 'desc';
  return undefined;
}

function inferDisplayFields(schema, options = {}) {
  const candidates = collectDisplayCandidates(schema, {
    schemaName: options.schemaName,
    maxDepth: options.maxDepth ?? 2
  }).filter(c => !options.excludePaths?.includes(c.path));
  if (!candidates.length) return { fields: [], messages: {} };
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.path.localeCompare(b.path);
  });
  const limit = options.maxFields ?? 3;
  const selected = [];
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate.path)) continue;
    selected.push(candidate);
    seen.add(candidate.path);
    if (selected.length >= limit) break;
  }
  const roles = ['primary', 'secondary', 'tertiary'];
  const messages = {};
  const fields = selected.map((candidate, idx) => {
    const path = candidate.path;
    const label = generatePathLabel(path);
    const tooltip = typeof candidate.prop?.description === 'string' ? candidate.prop.description.trim() : undefined;
    const defaultSort = determineDefaultSort(candidate.prop);
    const role = roles[idx] || 'extra';
    const i18nKey = buildI18nKey(options.schemaName, path, 'label');
    const tooltipKey = tooltip ? buildI18nKey(options.schemaName, path, 'tooltip') : undefined;
    const sortable = ['string', 'integer', 'number'].includes(candidate.prop?.type);

    if (label) {
      const targetKey = messages[label] && messages[label] !== i18nKey ? `${label} (${path})` : label;
      messages[targetKey] = i18nKey;
      if (tooltip && tooltipKey) {
        const tooltipLabel = `${label}::tooltip`;
        messages[tooltipLabel] = tooltipKey;
      }
    }

    return {
      path,
      label,
      role,
      sortable,
      ...(defaultSort ? { defaultSort } : {}),
      ...(tooltip ? { tooltip } : {}),
      i18nKey,
      ...(tooltipKey ? { tooltipKey } : {})
    };
  });

  return { fields, messages };
}

export function buildPropertyXui(fieldName, prop, requiredFields) {
  const ui = {};
  const controlType = inferControlType(prop);
  if (controlType) ui.controlType = controlType;
  ui.label = generateLabel(fieldName);
  if (Array.isArray(requiredFields) && requiredFields.includes(fieldName)) {
    ui.required = true;
  }

  // enum → options (local)
  if (Array.isArray(prop?.enum) && prop.enum.length > 0) {
    ui.options = prop.enum.map(v => ({ value: v, label: String(v) }));
  }

  return ui;
}

export function injectXuiIntoSchema(schema, options = {}) {
  const cloned = JSON.parse(JSON.stringify(schema || {}));
  if (!cloned || typeof cloned !== 'object') return cloned;

  const hasObjectShape = cloned.type === 'object' || (cloned.properties && typeof cloned.properties === 'object');
  if (hasObjectShape && cloned.properties && typeof cloned.properties === 'object') {
    const req = Array.isArray(cloned.required) ? cloned.required : [];
    for (const [name, prop] of Object.entries(cloned.properties)) {
      if (!prop || typeof prop !== 'object') continue;
      const xui = buildPropertyXui(name, prop, req);
      if (Object.keys(xui).length > 0) {
        prop['x-ui'] = xui;
      }
    }
  }

  const idInfo = inferIdField(cloned, {
    schemaName: options.schemaName,
    maxDepth: options.maxDepth,
    minScore: options.minScore
  });
  if (idInfo) {
    const rootXui = (cloned['x-ui'] && typeof cloned['x-ui'] === 'object' && !Array.isArray(cloned['x-ui'])) ? { ...cloned['x-ui'] } : {};
    const ensureSection = (key) => {
      if (!rootXui[key] || typeof rootXui[key] !== 'object') {
        rootXui[key] = {};
      } else {
        rootXui[key] = { ...rootXui[key] };
      }
      return rootXui[key];
    };
    const collection = ensureSection('collection');
    if (!collection.idField) collection.idField = idInfo.path;
    const detail = ensureSection('detail');
    if (!detail.primaryKey) detail.primaryKey = idInfo.path;
    const option = ensureSection('option');
    if (!option.id) option.id = idInfo.path;
    cloned['x-ui'] = rootXui;
  }

  const display = inferDisplayFields(cloned, {
    schemaName: options.schemaName,
    excludePaths: idInfo ? [idInfo.path] : undefined
  });
  if (display.fields.length) {
    const rootXui = (cloned['x-ui'] && typeof cloned['x-ui'] === 'object' && !Array.isArray(cloned['x-ui'])) ? { ...cloned['x-ui'] } : {};
    rootXui.displayFields = display.fields;
    const existingMessages = (rootXui.messages && typeof rootXui.messages === 'object' && !Array.isArray(rootXui.messages)) ? { ...rootXui.messages } : {};
    const mergedMessages = { ...display.messages, ...existingMessages };
    if (Object.keys(mergedMessages).length) {
      rootXui.messages = mergedMessages;
    }
    cloned['x-ui'] = rootXui;
  }

  return cloned;
}
