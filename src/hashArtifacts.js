import crypto from 'node:crypto';

function sortObject(value) {
  if (Array.isArray(value)) {
    return value.map(sortObject);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortObject(value[key])])
    );
  }
  return value;
}

export function normalizeSchema(schema) {
  return sortObject(schema);
}

export function stripUiFields(schema, keys = ['x-ui']) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map((item) => stripUiFields(item, keys));
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (keys.includes(key)) continue;
    out[key] = stripUiFields(value, keys);
  }
  return out;
}

export function computeSchemaHash(schema, { excludeKeys = ['x-ui'], algorithm = 'sha256' } = {}) {
  const stripped = stripUiFields(schema, excludeKeys);
  const normalized = JSON.stringify(normalizeSchema(stripped));
  return crypto.createHash(algorithm).update(normalized).digest('hex');
}

export function computeFileHash(filePath, fs, { algorithm = 'sha256' } = {}) {
  const content = fs.readFileSync(filePath, 'utf8');
  return crypto.createHash(algorithm).update(content).digest('hex');
}

export function buildManifestEntry({ schemaName, filePath, hash, artifactHash, stats = {}, warnings = [], references = [] }) {
  const normalizedReferences = Array.isArray(references)
    ? references.map((ref) => {
        const base = {
          path: ref.path,
          method: ref.method,
          kind: ref.kind,
          hash
        };
        if (artifactHash) base.artifactHash = artifactHash;
        return base;
      })
    : [];
  if (normalizedReferences.length) {
    normalizedReferences.sort((a, b) => {
      if (a.method !== b.method) return a.method.localeCompare(b.method);
      if (a.path !== b.path) return a.path.localeCompare(b.path);
      return a.kind.localeCompare(b.kind);
    });
  }
  return {
    schema: schemaName,
    file: filePath,
    hash,
    ...(artifactHash ? { artifactHash } : {}),
    ...(normalizedReferences.length ? { references: normalizedReferences } : {}),
    stats,
    warnings
  };
}

export function buildManifest({ files = [], generatedAt = new Date().toISOString(), version = '1.0.0', root = {} }) {
  const manifest = {
    version,
    generatedAt,
    ...root,
    files
  };
  return manifest;
}

export function compareManifests(baseline, current) {
  if (!baseline || !baseline.files || !current || !current.files) {
    return { summary: { equals: 0, changed: 0, new: 0, missing: 0 }, results: [] };
  }
  const baselineMap = new Map();
  for (const entry of baseline.files) {
    if (!entry?.schema) continue;
    baselineMap.set(entry.schema, entry);
  }
  const currentMap = new Map();
  for (const entry of current.files) {
    if (!entry?.schema) continue;
    currentMap.set(entry.schema, entry);
  }

  const results = [];
  const summary = { equals: 0, changed: 0, new: 0, missing: 0 };

  for (const [schema, entry] of currentMap.entries()) {
    const baselineEntry = baselineMap.get(schema);
    if (!baselineEntry) {
      summary.new++;
      results.push({ schema, status: 'new', current: entry, baseline: null });
      continue;
    }
    if (baselineEntry.hash === entry.hash) {
      summary.equals++;
      results.push({ schema, status: 'equals', current: entry, baseline: baselineEntry });
    } else {
      summary.changed++;
      results.push({ schema, status: 'changed', current: entry, baseline: baselineEntry });
    }
    baselineMap.delete(schema);
  }

  for (const [schema, entry] of baselineMap.entries()) {
    summary.missing++;
    results.push({ schema, status: 'missing', current: null, baseline: entry });
  }

  results.sort((a, b) => a.schema.localeCompare(b.schema));
  return { summary, results };
}
