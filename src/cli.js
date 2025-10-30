#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectXuiIntoSchema } from './heuristics.js';
import { expandRefsInPlace } from './expandRefs.js';
import { resolveSchemaDeep } from './resolveSchema.js';
import YAML from 'yaml';
import { mergeWithUiMap } from './uiMapMerge.js';
import { lintUiMapForSchema } from './uiMapLint.js';
import Ajv from 'ajv/dist/2020.js';
import { computeSchemaHash, computeFileHash, buildManifestEntry, buildManifest, compareManifests } from './hashArtifacts.js';
import { applyResourceMap } from './resourceMap.js';

const sharedSchemasCache = new Map();

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.split('=');
      const key = k.replace(/^--/, '');
      if (typeof v !== 'undefined') {
        args[key] = v;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          args[key] = next; i++;
        } else {
          args[key] = true;
        }
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function firstDefined(...values) {
  for (const v of values) {
    if (typeof v !== 'undefined') return v;
  }
  return undefined;
}

function loadConfigMaybe(p) {
  if (!p) return null;
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const ext = path.extname(p).toLowerCase();
    return (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
  } catch (e) {
    console.warn(`[config] Falha ao carregar '${p}': ${e?.message || e}`);
    return null;
  }
}

function loadOpenApi(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.yaml' || ext === '.yml') {
    return YAML.parse(raw);
  }
  return JSON.parse(raw);
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function wildcardToRegExp(pattern) {
  const esc = pattern.replace(/[.+^${}()|\[\]\\]/g, '\\$&');
  const re = '^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
  return new RegExp(re);
}

function listFilesByGlob(globPath) {
  const dir = path.dirname(globPath);
  const pat = path.basename(globPath);
  const rx = wildcardToRegExp(pat);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.filter(e => e.isFile() && rx.test(e.name)).map(e => path.join(dir, e.name));
}

function detectFkCandidate(propName, prop) {
  const nameFk = /(Uuid|Id)$/i.test(propName);
  const fmtFk = prop?.format === 'uuid';
  const descFk = typeof prop?.description === 'string' && /uuid/i.test(prop.description);
  return (prop?.type === 'string') && (fmtFk || nameFk || descFk);
}

function summarizeSchema(schema) {
  const props = schema?.properties || {};
  const names = Object.keys(props);
  let total = 0, withXui = 0, fkCandidates = 0, fkResolved = 0;
  for (const n of names) {
    const p = props[n];
    total++;
    if (p && p['x-ui']) withXui++;
    if (detectFkCandidate(n, p)) {
      fkCandidates++;
      if (p?.['x-ui']?.endpoint) fkResolved++;
    }
  }
  return { totalProps: total, withXui, fkCandidates, fkResolved };
}

function countRefs(node) {
  let c = 0;
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(visit); return; }
    if (typeof n.$ref === 'string') c++;
    for (const v of Object.values(n)) visit(v);
  };
  visit(node);
  return c;
}

function loadSharedSchemas(dir) {
  const key = path.resolve(dir);
  if (sharedSchemasCache.has(key)) return sharedSchemasCache.get(key);
  const merged = {};
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    sharedSchemasCache.set(key, merged);
    return merged;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!['.yaml', '.yml', '.json'].includes(ext)) continue;
    const abs = path.join(dir, entry.name);
    try {
      const doc = loadOpenApi(abs);
      const schemas = doc?.components?.schemas || {};
      for (const [name, schema] of Object.entries(schemas)) {
        if (typeof merged[name] === 'undefined') merged[name] = schema;
      }
    } catch {
      /* ignore */
    }
  }
  sharedSchemasCache.set(key, merged);
  return merged;
}

const HTTP_METHOD_RX = /^(get|put|post|delete|patch|options|head|trace)$/i;

function isHttpMethodKey(key) {
  return HTTP_METHOD_RX.test(key);
}

function pickSchemaFromContent(content) {
  if (!content || typeof content !== 'object') return null;
  const preferred = ['application/json', 'application/*+json', '*/*'];
  for (const media of preferred) {
    if (content[media]?.schema) {
      return { schema: content[media].schema, mediaType: media };
    }
  }
  const keys = Object.keys(content).filter((k) => content[k]?.schema);
  if (!keys.length) return null;
  keys.sort();
  const chosen = keys[0];
  return { schema: content[chosen].schema, mediaType: chosen };
}

function sanitizeNameSegment(value) {
  if (!value) return '';
  return value
    .replace(/[{}]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_');
}

function ensureUniqueName(base, taken) {
  const seed = base && base.length ? base : 'Schema';
  let candidate = seed;
  let counter = 1;
  while (taken.has(candidate)) {
    counter += 1;
    candidate = `${seed}__${counter}`;
  }
  taken.add(candidate);
  return candidate;
}

function collectEndpointReferences(doc, { fileStem, existingNames = new Set() }) {
  const references = new Map();
  const syntheticSchemas = [];
  const takenNames = new Set(existingNames);
  const pushReference = (schemaName, ref) => {
    if (!schemaName) return;
    if (!references.has(schemaName)) references.set(schemaName, new Map());
    const refKey = `${ref.method} ${ref.path} ${ref.kind}`;
    const schemaRefs = references.get(schemaName);
    if (!schemaRefs.has(refKey)) schemaRefs.set(refKey, ref);
  };
  const normalizedFileStem = sanitizeNameSegment(fileStem);
  const pathsNode = doc?.paths || {};
  for (const [apiPath, rawOperations] of Object.entries(pathsNode)) {
    if (!rawOperations || typeof rawOperations !== 'object') continue;
    for (const [methodKey, operation] of Object.entries(rawOperations)) {
      if (!isHttpMethodKey(methodKey)) continue;
      if (!operation || typeof operation !== 'object') continue;
      const method = methodKey.toUpperCase();
      const normalizedPath = apiPath;

      // request body (application/json priority)
      const requestContent = operation?.requestBody?.content;
      const requestSchemaInfo = pickSchemaFromContent(requestContent);
      if (requestSchemaInfo?.schema) {
        if (requestSchemaInfo.schema.$ref) {
          const schemaName = requestSchemaInfo.schema.$ref.replace(/^#\/components\/schemas\//, '');
          if (schemaName) {
            pushReference(schemaName, { path: normalizedPath, method, kind: 'request' });
          }
        } else {
          const sanitizedPath = sanitizeNameSegment(normalizedPath) || 'root';
          const baseNameParts = [normalizedFileStem, method.toLowerCase(), 'request', sanitizedPath].filter(Boolean);
          const baseName = baseNameParts.join('__');
          const uniqueName = ensureUniqueName(baseName, takenNames);
          syntheticSchemas.push({ name: uniqueName, schema: JSON.parse(JSON.stringify(requestSchemaInfo.schema)) });
          pushReference(uniqueName, { path: normalizedPath, method, kind: 'request' });
        }
      }

      // responses 2xx
      const responses = operation?.responses || {};
      const responseCodes = Object.keys(responses).filter((code) => /^2\d\d$/.test(code));
      responseCodes.sort();
      for (const statusCode of responseCodes) {
        const content = responses[statusCode]?.content;
        const responseSchemaInfo = pickSchemaFromContent(content);
        if (!responseSchemaInfo?.schema) continue;
        if (responseSchemaInfo.schema.$ref) {
          const schemaName = responseSchemaInfo.schema.$ref.replace(/^#\/components\/schemas\//, '');
          if (schemaName) {
            pushReference(schemaName, { path: normalizedPath, method, kind: 'response' });
          }
        } else {
          const sanitizedPath = sanitizeNameSegment(normalizedPath) || 'root';
          const statusSegment = sanitizeNameSegment(statusCode);
          const baseNameParts = [normalizedFileStem, method.toLowerCase(), 'response', statusSegment, sanitizedPath].filter(Boolean);
          const baseName = baseNameParts.join('__');
          const uniqueName = ensureUniqueName(baseName, takenNames);
          syntheticSchemas.push({ name: uniqueName, schema: JSON.parse(JSON.stringify(responseSchemaInfo.schema)) });
          pushReference(uniqueName, { path: normalizedPath, method, kind: 'response' });
        }
      }
    }
  }

  const referencesBySchema = new Map();
  for (const [schemaName, refMap] of references.entries()) {
    const sortedRefs = Array.from(refMap.values()).sort((a, b) => {
      if (a.method !== b.method) return a.method.localeCompare(b.method);
      if (a.path !== b.path) return a.path.localeCompare(b.path);
      return a.kind.localeCompare(b.kind);
    });
    referencesBySchema.set(schemaName, sortedRefs);
  }

  return { referencesBySchema, syntheticSchemas };
}

function findSchemaNameForReference(refMap, { path: targetPath, method: targetMethod, kind: targetKind }) {
  for (const [schemaName, refs] of refMap.entries()) {
    if (refs.some((ref) => ref.path === targetPath && ref.method === targetMethod && ref.kind === targetKind)) {
      return schemaName;
    }
  }
  return null;
}

function buildEndpointsIndex(entries) {
  const endpointMap = new Map();
  for (const entry of entries) {
    const refs = Array.isArray(entry.references) ? entry.references : [];
    if (!refs.length) continue;
    for (const ref of refs) {
      const key = `${ref.method} ${ref.path}`;
      if (!endpointMap.has(key)) {
        endpointMap.set(key, {
          method: ref.method,
          path: ref.path,
          request: [],
          response: []
        });
      }
      const endpoint = endpointMap.get(key);
      const bucketName = ref.kind === 'request' ? 'request' : 'response';
      const bucket = endpoint[bucketName];
      if (!bucket.some((item) => item.schema === entry.schema)) {
        const payload = { schema: entry.schema, hash: entry.hash };
        if (entry.artifactHash) payload.artifactHash = entry.artifactHash;
        bucket.push(payload);
      }
    }
  }

  const out = {};
  const sortedKeys = Array.from(endpointMap.keys()).sort((a, b) => a.localeCompare(b));
  for (const key of sortedKeys) {
    const data = endpointMap.get(key);
    const sortBucket = (items) => items.sort((a, b) => a.schema.localeCompare(b.schema));
    out[key] = {
      method: data.method,
      path: data.path,
      request: sortBucket(data.request),
      response: sortBucket(data.response)
    };
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv);
  const positionalArgs = Array.isArray(args._) ? args._ : [];
  const configPath = args.config || args.c;
  const config = loadConfigMaybe(configPath);
  const input = firstDefined(args.input, args.i, config?.input);
  const schemaName = firstDefined(args.schema, args.s, config?.schema);
  const outDir = firstDefined(args.out, config?.out, './out');
  const pretty = !!firstDefined(args.pretty, config?.pretty, false);
  const uiMapPath = firstDefined(args['ui-map'], args.uiMap, config?.['ui-map'], config?.uiMap);
  const resourceMapPath = firstDefined(args['resource-map'], args.resourceMap, config?.['resource-map'], config?.resourceMap);
  const expandRefs = !!firstDefined(args['expand-refs'], config?.['expand-refs'], config?.expandRefs, false);
  const pathArg = firstDefined(args.path, config?.path);
  const operationArg = String(firstDefined(args.operation, config?.operation, '') || '').toLowerCase();
  const schemaTypeArg = String(firstDefined(args['schema-type'], args.schemaType, config?.['schema-type'], config?.schemaType, 'response') || 'response').toLowerCase();
  const globArg = firstDefined(args.glob, config?.glob);
  const schemaPattern = firstDefined(args['schema-pattern'], config?.['schema-pattern'], config?.schemaPattern);
  const reportPath = firstDefined(args.report, config?.report);
  const manifestPath = firstDefined(args.manifest, config?.manifest);
  const baselineManifestPath = firstDefined(args['baseline-manifest'], args['compare-manifest'], config?.['baseline-manifest'], config?.['compare-manifest'], null);
  const strict = !!firstDefined(args.strict, config?.strict, false);
  const uiMapSchemaPath = firstDefined(args['ui-map-schema'], config?.['ui-map-schema'], path.join(path.dirname(new URL(import.meta.url).pathname), '../examples/ui-map.schema.json'));

  // Batch mode
  if (globArg) {
    let files = listFilesByGlob(globArg);
    if (positionalArgs.length) {
      const extraFiles = positionalArgs.filter((arg) => /\.ya?ml$/i.test(arg) || /\.json$/i.test(arg));
      if (extraFiles.length) {
        const merged = new Map();
        for (const filePath of files) merged.set(filePath, true);
        for (const filePath of extraFiles) merged.set(filePath, true);
        files = Array.from(merged.keys());
      }
    }
    if (!files.length) {
      console.error(`Nenhum arquivo encontrado para glob: ${globArg}`);
      process.exit(1);
    }
    const agg = { files: [], totalFiles: files.length, totalSchemasProcessed: 0, totals: { totalProps: 0, withXui: 0, fkCandidates: 0, fkResolved: 0, refsLeft: 0 } };
    const manifestEntries = [];
    let rxSchema = null;
    if (schemaPattern) {
      try { rxSchema = new RegExp(schemaPattern); } catch { console.warn(`[schema-pattern] regex inválida: ${schemaPattern}`); }
    }
    let uiMap = null;
    let resourceMap = null;
    let validateUiMap = null;
    if (uiMapPath && fs.existsSync(uiMapPath)) {
      try {
        const raw = fs.readFileSync(uiMapPath, 'utf8');
        const ext = path.extname(uiMapPath).toLowerCase();
        uiMap = (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
        // Validar ui-map contra o schema
        try {
          const schemaRaw = fs.readFileSync(uiMapSchemaPath, 'utf8');
          const uiSchema = JSON.parse(schemaRaw);
          if (uiSchema && uiSchema.$schema) { try { delete uiSchema.$schema; } catch { /* ignore */ } }
          const ajv = new Ajv({ allErrors: true });
          validateUiMap = ajv.compile(uiSchema);
          const valid = validateUiMap(uiMap);
          if (!valid) {
            const msgs = (validateUiMap.errors || []).map(e => `${e.instancePath || ''} ${e.message}`).join('; ');
            console.error(`[ui-map][schema] inválido: ${msgs}`);
            if (strict) process.exit(4);
          }
        } catch (e) {
          console.warn(`[ui-map][schema] Falha ao validar ui-map: ${e?.message || e}`);
        }
      } catch (e) { console.warn(`[ui-map] erro ao carregar: ${e?.message || e}`); }
    }
    // Load resource-map if provided
    if (resourceMapPath && fs.existsSync(resourceMapPath)) {
      try {
        const raw = fs.readFileSync(resourceMapPath, 'utf8');
        const ext = path.extname(resourceMapPath).toLowerCase();
        resourceMap = (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
      } catch (e) {
        console.warn(`[resource-map] erro ao carregar: ${e?.message || e}`);
      }
    }

    ensureDir(outDir);
    const schemaReferenceAccumulator = new Map();
    for (const file of files) {
      const fileStem = path.basename(file, path.extname(file));
      let doc = null;
      try {
        doc = loadOpenApi(file);
      } catch (e) {
        const perFile = { file, fileStem, schemasProcessed: 0, summaries: [], refsLeftTotal: 0, maxRefsLeft: 0, error: (e?.message || String(e)) };
        agg.files.push(perFile);
        console.warn(`[batch] Ignorando arquivo inválido: ${file} (${perFile.error})`);
        continue;
      }

      let baseSchemas = doc?.components?.schemas;
      if (!baseSchemas || typeof baseSchemas !== 'object') {
        baseSchemas = {};
      }

      const { referencesBySchema, syntheticSchemas } = collectEndpointReferences(doc, { fileStem, existingNames: new Set(Object.keys(baseSchemas)) });
      const schemas = { ...baseSchemas };
      for (const synthetic of syntheticSchemas) {
        schemas[synthetic.name] = synthetic.schema;
      }
      for (const [schemaName, refs] of referencesBySchema.entries()) {
        if (!schemaReferenceAccumulator.has(schemaName)) {
          schemaReferenceAccumulator.set(schemaName, new Map());
        }
        const target = schemaReferenceAccumulator.get(schemaName);
        for (const ref of refs) {
          const refKey = `${ref.method} ${ref.path} ${ref.kind}`;
          if (!target.has(refKey)) target.set(refKey, ref);
        }
      }

      const perFile = { file, fileStem, schemasProcessed: 0, summaries: [], refsLeftTotal: 0, maxRefsLeft: 0 };
      const baseDirAbs = path.dirname(path.resolve(file));
      const sharedSchemas = loadSharedSchemas(baseDirAbs);
      for (const [name, srcSchema] of Object.entries(schemas)) {
        if (rxSchema && !rxSchema.test(name)) continue;
        let working = JSON.parse(JSON.stringify(srcSchema));
        let compStats = { allOfMerges: 0, warnings: [] };
        if (expandRefs) {
          try {
            const res = resolveSchemaDeep(working, schemas, {
              stats: { allOfMerges: 0, warnings: [] },
              baseDir: path.dirname(path.resolve(file)),
              externalCache: new Map(),
              getExternalSchemas: (absPath) => {
                const d = loadOpenApi(absPath);
                return d?.components?.schemas || {};
              },
              sharedSchemas
            });
            working = res.schema;
            compStats = res.stats;
          } catch {
            try { expandRefsInPlace(working, schemas); } catch {}
          }
        }
        let outputSchema = injectXuiIntoSchema(working, { schemaName: name });
        if (resourceMap) {
          try { outputSchema = applyResourceMap(outputSchema, resourceMap); } catch (e) { console.warn(`[resource-map] falha ao aplicar: ${e?.message || e}`); }
        }
        if (uiMap) {
          outputSchema = mergeWithUiMap(name, outputSchema, uiMap);
        }
        const outSubdir = path.join(outDir, fileStem);
        ensureDir(outSubdir);
        const outPath = path.join(outSubdir, `${name}.xui.json`);
        const json = pretty ? JSON.stringify(outputSchema, null, 2) : JSON.stringify(outputSchema);
        fs.writeFileSync(outPath, json, 'utf8');
        const sum = summarizeSchema(outputSchema);
        // Lints do ui-map por schema
        let uiMapIssues = { warnings: [], errors: [] };
        if (uiMap) uiMapIssues = lintUiMapForSchema(name, outputSchema, uiMap);
        perFile.schemasProcessed++;
        agg.totalSchemasProcessed++;
        agg.totals.totalProps += sum.totalProps;
        agg.totals.withXui += sum.withXui;
        agg.totals.fkCandidates += sum.fkCandidates;
        agg.totals.fkResolved += sum.fkResolved;
        const refsLeft = typeof compStats.refsLeft === 'number' ? compStats.refsLeft : countRefs(working);
        perFile.refsLeftTotal += refsLeft;
        if (refsLeft > perFile.maxRefsLeft) perFile.maxRefsLeft = refsLeft;
        agg.totals.refsLeft += refsLeft;
        perFile.summaries.push({
          schema: name,
          ...sum,
          uiMapWarnings: uiMapIssues.warnings.length,
          uiMapErrors: uiMapIssues.errors.length,
          allOfMerges: compStats.allOfMerges,
          compWarnings: compStats.warnings.length,
          fixpointPasses: compStats.fixpointPasses || 0,
          refsLeft
        });
        try {
          const schemaHash = computeSchemaHash(outputSchema);
          const contentHash = computeFileHash(outPath, fs);
          perFile.summaries[perFile.summaries.length - 1].schemaHash = schemaHash;
          perFile.summaries[perFile.summaries.length - 1].artifactHash = contentHash;
          const schemaRefsMap = schemaReferenceAccumulator.get(name);
          const schemaReferences = schemaRefsMap ? Array.from(schemaRefsMap.values()).sort((a, b) => {
            if (a.method !== b.method) return a.method.localeCompare(b.method);
            if (a.path !== b.path) return a.path.localeCompare(b.path);
            return a.kind.localeCompare(b.kind);
          }) : [];
          manifestEntries.push(buildManifestEntry({
            schemaName: name,
            filePath: outPath,
            hash: schemaHash,
            artifactHash: contentHash,
            stats: {
              allOfMerges: compStats.allOfMerges,
              warnings: compStats.warnings.length,
              fixpointPasses: compStats.fixpointPasses || 0,
              refsLeft
            },
            warnings: compStats.warnings || [],
            references: schemaReferences
          }));
        } catch (hashErr) {
          console.warn(`[hash] Falha ao calcular hash para ${outPath}: ${hashErr?.message || hashErr}`);
        }
        if (strict && uiMapIssues.errors.length) {
          console.error(`[ui-map][strict] Erros em ${fileStem}/${name}: ${uiMapIssues.errors.join(' | ')}`);
          process.exit(5);
        }
      }
      agg.files.push(perFile);
    }
    if (reportPath) {
      const ext = path.extname(reportPath).toLowerCase();
      if (ext === '.md') {
        const lines = [];
        lines.push(`# Relatório de Extração x-ui (batch)`);
        lines.push(`Total arquivos: ${agg.totalFiles}`);
        lines.push(`Total schemas: ${agg.totalSchemasProcessed}`);
        lines.push(`Totais: props=${agg.totals.totalProps}, xui=${agg.totals.withXui}, fkCand=${agg.totals.fkCandidates}, fkRes=${agg.totals.fkResolved}, refsLeft=${agg.totals.refsLeft}`);
        lines.push('');
        for (const f of agg.files) {
          lines.push(`## ${f.file}`);
          lines.push(`Schemas: ${f.schemasProcessed}`);
          lines.push(`Refs restantes (total): ${f.refsLeftTotal} (max/schema: ${f.maxRefsLeft})`);
          lines.push(`| Schema | props | xui | fkCand | fkRes | uiMapWarn | uiMapErr | allOf | compWarn | fixPasses | refsLeft | hash |`);
          lines.push(`|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`);
          for (const s of f.summaries) {
            lines.push(`| ${s.schema} | ${s.totalProps} | ${s.withXui} | ${s.fkCandidates} | ${s.fkResolved} | ${s.uiMapWarnings} | ${s.uiMapErrors} | ${s.allOfMerges || 0} | ${s.compWarnings || 0} | ${s.fixpointPasses || 0} | ${s.refsLeft || 0} | ${s.schemaHash || '-'} |`);
          }
          lines.push('');
        }
        fs.writeFileSync(reportPath, lines.join('\n'), 'utf8');
      } else {
        fs.writeFileSync(reportPath, JSON.stringify(agg, null, 2), 'utf8');
      }
    }
    if (manifestPath) {
      try {
        const endpointsIndex = buildEndpointsIndex(manifestEntries);
        const manifest = buildManifest({
          files: manifestEntries,
          root: {
            glob: globArg,
            schemaPattern: schemaPattern || null,
            totalFiles: agg.totalFiles,
            totalSchemas: agg.totalSchemasProcessed,
            totals: agg.totals,
            ...(Object.keys(endpointsIndex).length ? { endpoints: endpointsIndex } : {})
          }
        });
        if (baselineManifestPath && fs.existsSync(baselineManifestPath)) {
          try {
            const baselineRaw = fs.readFileSync(baselineManifestPath, 'utf8');
            const baselineManifest = JSON.parse(baselineRaw);
            const comparison = compareManifests(baselineManifest, manifest);
            manifest.comparison = comparison;
            const { equals = 0, changed = 0, new: added = 0, missing = 0 } = comparison.summary || {};
            console.log(`↺ Comparação com baseline '${baselineManifestPath}': equals=${equals}, changed=${changed}, new=${added}, missing=${missing}`);
          } catch (compareErr) {
            console.warn(`[hash] Falha ao comparar manifesto baseline: ${compareErr?.message || compareErr}`);
          }
        }
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        console.log(`✔ Manifesto gravado em ${manifestPath}`);
      } catch (manifestErr) {
        console.warn(`[hash] Falha ao gravar manifesto: ${manifestErr?.message || manifestErr}`);
      }
    }
    console.log(`✔ Batch concluído: arquivos=${agg.totalFiles} schemas=${agg.totalSchemasProcessed}`);
    return;
  }

  // Single-file mode
  if (!input || (!schemaName && !pathArg)) {
    console.error('Uso: xui-extractor --input <openapi.(yaml|json)> --schema <SchemaName> [--out <dir>] [--pretty] [--ui-map <path>] [--expand-refs]');
    console.error('       xui-extractor --input <openapi> --path </api/...> --operation <get|post|put|delete> --schema-type <request|response> [--out] [--ui-map] [--expand-refs]');
    console.error('       xui-extractor --glob <dir/*.yaml> [--schema-pattern <regex>] [--out <dir>] [--report <path.(json|md)>] [--ui-map] [--expand-refs]');
    process.exit(1);
  }

  const doc = loadOpenApi(input);
  const fileStemSingle = path.basename(input, path.extname(input));
  const schemas = doc?.components?.schemas;
  if (!schemas || typeof schemas !== 'object') {
    console.error('OpenAPI inválido: components.schemas ausente');
    process.exit(2);
  }
  const { referencesBySchema: singleReferencesBySchema, syntheticSchemas: singleSyntheticSchemas } = collectEndpointReferences(doc, {
    fileStem: fileStemSingle,
    existingNames: new Set(Object.keys(schemas))
  });
  for (const synthetic of singleSyntheticSchemas) {
    schemas[synthetic.name] = synthetic.schema;
  }
  let resolvedSchemaName = schemaName;
  let srcSchema = null;
  if (pathArg) {
    // Seleção por operação
    const opNode = doc?.paths?.[pathArg]?.[operationArg];
    if (!opNode) {
      console.error(`Path/operation não encontrado: ${pathArg} ${operationArg}`);
      process.exit(3);
    }
    const methodUpper = (operationArg || '').toUpperCase();
    // Prioridade: x-ui.responseSchema
    if (schemaTypeArg === 'response') {
      const xui = opNode['x-ui'];
      if (xui && typeof xui.responseSchema === 'string') {
        resolvedSchemaName = xui.responseSchema;
      } else {
        // procurar responses 2xx com prioridade: 200, 201, 202, demais 2xx
        const responses = opNode.responses || {};
        const keys = Object.keys(responses).filter(k => /^2\d\d$/.test(k));
        let chosenStatus = null;
        if (responses['200']) {
          chosenStatus = '200';
        } else if (responses['201']) {
          chosenStatus = '201';
        } else if (responses['202']) {
          chosenStatus = '202';
        } else if (keys.length) {
          const sortedKeys = keys.sort();
          chosenStatus = sortedKeys[0];
        }
        const chosen = chosenStatus ? responses[chosenStatus] : null;
        const content = chosen?.content || {};
        // preferir application/json; depois */*; depois primeiro
        const media = content['application/json'] ? 'application/json' : (content['*/*'] ? '*/*' : Object.keys(content)[0]);
        const schemaNode = media ? content[media]?.schema : null;
        if (schemaNode?.$ref) {
          resolvedSchemaName = schemaNode.$ref.replace(/^#\/components\/schemas\//, '');
        } else if (schemaNode) {
          const refSchema = findSchemaNameForReference(singleReferencesBySchema, { path: pathArg, method: methodUpper, kind: 'response' });
          if (refSchema && schemas[refSchema]) {
            resolvedSchemaName = refSchema;
            srcSchema = schemas[refSchema];
          } else {
            const sanitizedPath = sanitizeNameSegment(pathArg) || 'root';
            const statusSegment = sanitizeNameSegment(chosenStatus || '2xx') || '2xx';
            const baseNameParts = [fileStemSingle, operationArg || 'op', 'response', statusSegment, sanitizedPath].filter(Boolean);
            const takenForFallback = new Set(Object.keys(schemas));
            const fallbackName = ensureUniqueName(baseNameParts.join('__'), takenForFallback);
            schemas[fallbackName] = JSON.parse(JSON.stringify(schemaNode));
            resolvedSchemaName = fallbackName;
            srcSchema = schemas[fallbackName];
            singleReferencesBySchema.set(fallbackName, [{ path: pathArg, method: methodUpper, kind: 'response' }]);
          }
        }
      }
    } else {
      // request
      const rb = opNode?.requestBody?.content || {};
      const media = rb['application/json'] ? 'application/json' : (rb['*/*'] ? '*/*' : Object.keys(rb)[0]);
      const schemaNode = media ? rb[media]?.schema : null;
      if (schemaNode?.$ref) {
        resolvedSchemaName = schemaNode.$ref.replace(/^#\/components\/schemas\//, '');
      } else if (schemaNode) {
        const refSchema = findSchemaNameForReference(singleReferencesBySchema, { path: pathArg, method: methodUpper, kind: 'request' });
        if (refSchema && schemas[refSchema]) {
          resolvedSchemaName = refSchema;
          srcSchema = schemas[refSchema];
        } else {
          const sanitizedPath = sanitizeNameSegment(pathArg) || 'root';
          const baseNameParts = [fileStemSingle, operationArg || 'op', 'request', sanitizedPath].filter(Boolean);
          const takenForFallback = new Set(Object.keys(schemas));
          const fallbackName = ensureUniqueName(baseNameParts.join('__'), takenForFallback);
          schemas[fallbackName] = JSON.parse(JSON.stringify(schemaNode));
          resolvedSchemaName = fallbackName;
          srcSchema = schemas[fallbackName];
          singleReferencesBySchema.set(fallbackName, [{ path: pathArg, method: methodUpper, kind: 'request' }]);
        }
      }
    }
  }
  if (!srcSchema) {
    srcSchema = schemas[resolvedSchemaName];
  }
  if (!srcSchema) {
    console.error(`Schema não encontrado: ${resolvedSchemaName}`);
    const available = Object.keys(schemas).slice(0, 20).join(', ');
    console.error(`Disponíveis (primeiros): ${available}`);
    process.exit(3);
  }

  // clone source
  let working = JSON.parse(JSON.stringify(srcSchema));
  if (expandRefs) {
    try {
      const res = resolveSchemaDeep(working, schemas, {
        stats: { allOfMerges: 0, warnings: [] },
        baseDir: path.dirname(path.resolve(input)),
        externalCache: new Map(),
        getExternalSchemas: (absPath) => {
          const d = loadOpenApi(absPath);
          return d?.components?.schemas || {};
        },
        sharedSchemas: loadSharedSchemas(path.dirname(path.resolve(input)))
      });
      working = res.schema;
    } catch {
      try { expandRefsInPlace(working, schemas); } catch {}
    }
  }
  let outputSchema = injectXuiIntoSchema(working, { schemaName: resolvedSchemaName });

  // resource-map merge (conventions)
  if (resourceMapPath && fs.existsSync(resourceMapPath)) {
    try {
      const raw = fs.readFileSync(resourceMapPath, 'utf8');
      const ext = path.extname(resourceMapPath).toLowerCase();
      const resourceMap = (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
      outputSchema = applyResourceMap(outputSchema, resourceMap);
    } catch (e) {
      console.warn(`[resource-map] Falha ao aplicar '${resourceMapPath}':`, e?.message || e);
    }
  }

  // ui-map merge (overrides)
  if (uiMapPath) {
    try {
      const raw = fs.readFileSync(uiMapPath, 'utf8');
      const ext = path.extname(uiMapPath).toLowerCase();
      const uiMap = (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
      // Validar ui-map com Ajv
      try {
        const schemaRaw = fs.readFileSync(uiMapSchemaPath, 'utf8');
        const uiSchema = JSON.parse(schemaRaw);
        const ajv = new Ajv({ allErrors: true });
        const validate = ajv.compile(uiSchema);
        const valid = validate(uiMap);
        if (!valid) {
          const msgs = (validate.errors || []).map(e => `${e.instancePath || ''} ${e.message}`).join('; ');
          console.error(`[ui-map][schema] inválido: ${msgs}`);
          if (strict) process.exit(4);
        }
      } catch (e) { console.warn(`[ui-map][schema] Falha ao validar ui-map: ${e?.message || e}`); }

      outputSchema = mergeWithUiMap(resolvedSchemaName, outputSchema, uiMap);
      const issues = lintUiMapForSchema(resolvedSchemaName, outputSchema, uiMap);
      for (const w of issues.warnings) console.warn(`[ui-map][warn] ${w}`);
      for (const e of issues.errors) console.error(`[ui-map][error] ${e}`);
      if (strict && issues.errors.length) {
        process.exit(4);
      }
    } catch (e) {
      console.warn(`[ui-map] Falha ao carregar '${uiMapPath}':`, e?.message || e);
    }
  }
  ensureDir(outDir);
  const outPath = path.join(outDir, `${resolvedSchemaName || schemaName}.xui.json`);
  const json = pretty ? JSON.stringify(outputSchema, null, 2) : JSON.stringify(outputSchema);
  fs.writeFileSync(outPath, json, 'utf8');
  if (manifestPath) {
    try {
      const schemaHash = computeSchemaHash(outputSchema);
      const artifactHash = computeFileHash(outPath, fs);
      const schemaReferences = singleReferencesBySchema.get(resolvedSchemaName) || [];
      const manifestEntry = buildManifestEntry({
        schemaName: resolvedSchemaName,
        filePath: outPath,
        hash: schemaHash,
        artifactHash,
        stats: { allOfMerges: 0, warnings: 0, fixpointPasses: 0, refsLeft: 0 },
        references: schemaReferences
      });
      const endpointsIndex = buildEndpointsIndex([manifestEntry]);
      const manifest = buildManifest({
        files: [manifestEntry],
        root: Object.keys(endpointsIndex).length ? { endpoints: endpointsIndex } : {}
      });
      if (baselineManifestPath && fs.existsSync(baselineManifestPath)) {
        try {
          const baselineManifest = JSON.parse(fs.readFileSync(baselineManifestPath, 'utf8'));
          const comparison = compareManifests(baselineManifest, manifest);
          manifest.comparison = comparison;
          const { equals = 0, changed = 0, new: added = 0, missing = 0 } = comparison.summary || {};
          console.log(`↺ Comparação com baseline '${baselineManifestPath}': equals=${equals}, changed=${changed}, new=${added}, missing=${missing}`);
        } catch (compareErr) {
          console.warn(`[hash] Falha ao comparar manifesto baseline: ${compareErr?.message || compareErr}`);
        }
      }
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      console.log(`✔ Manifesto gravado em ${manifestPath}`);
    } catch (manifestErr) {
      console.warn(`[hash] Falha ao gravar manifesto: ${manifestErr?.message || manifestErr}`);
    }
  }
  console.log(`✔ Gerado: ${outPath}`);
}

main();
