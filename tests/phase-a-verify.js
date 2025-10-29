#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { resolveSchemaDeep } from '../src/resolveSchema.js';

const sharedSchemaCache = new Map();

function loadDoc(p) {
  const raw = fs.readFileSync(p, 'utf8');
  const ext = path.extname(p).toLowerCase();
  return (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
}

function loadSharedSchemas(currentFile) {
  const dir = path.dirname(currentFile);
  const key = path.resolve(dir);
  if (sharedSchemaCache.has(key)) return sharedSchemaCache.get(key);
  const merged = {};
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!['.yaml', '.yml', '.json'].includes(ext)) continue;
    const abs = path.join(dir, entry.name);
    try {
      const doc = loadDoc(abs);
      const schemas = doc?.components?.schemas || {};
      for (const [name, schema] of Object.entries(schemas)) {
        if (typeof merged[name] === 'undefined') merged[name] = schema;
      }
    } catch {
      /* ignorar arquivos inválidos */
    }
  }
  sharedSchemaCache.set(key, merged);
  return merged;
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

function testResolve(file, schemaName) {
  const abs = path.resolve(file);
  const doc = loadDoc(abs);
  const schemas = doc?.components?.schemas || {};
  const src = schemas[schemaName];
  if (!src) throw new Error(`Schema '${schemaName}' não encontrado em ${file}`);
  const { schema, stats } = resolveSchemaDeep(src, schemas, {
    stats: { allOfMerges: 0, warnings: [] },
    baseDir: path.dirname(abs),
    externalCache: new Map(),
    getExternalSchemas: (p) => (loadDoc(p)?.components?.schemas || {}),
    sharedSchemas: loadSharedSchemas(abs)
  });
  const refCount = typeof stats.refsLeft === 'number' ? stats.refsLeft : 0;
  return {
    refCount,
    allOfMerges: stats.allOfMerges,
    warnings: stats.warnings,
    fixpointPasses: stats.fixpointPasses || 0,
    visitedRefs: stats.visitedRefs || 0,
    schema
  };
}

async function main() {
  const cases = [
    { file: 'docs/xui-cenario-c/swagger/aluno.yaml', schema: 'AlunoResponseDTO', expectAllOfMin: 1 },
    { file: 'docs/xui-cenario-c/swagger/aluno-turma-serie.yaml', schema: 'AlunoTurmaSerieResponseDTO', expectAllOfMin: 1 }
  ];
  let failures = 0;
  for (const c of cases) {
    try {
      const r = await testResolve(c.file, c.schema);
      const okAllOf = r.allOfMerges >= (c.expectAllOfMin || 0);
      const msg = `${c.file}/${c.schema} -> allOf=${r.allOfMerges}, refRestantes=${r.refCount}, fixPasses=${r.fixpointPasses}, refsVisitados=${r.visitedRefs}, compWarnings=${r.warnings.length}`;
      if (!okAllOf) { failures++; console.error(`✖ ${msg} (allOf abaixo do esperado)`); }
      else if (r.refCount === 0) console.log(`• ${msg}`);
      else console.warn(`! ${msg}`);
    } catch (e) {
      failures++;
      console.error(`✖ ${c.file}/${c.schema}: ${e.message}`);
    }
  }
  // Não falhar por refs residuais nesta fase; apenas por ausência total de merges
  if (failures) process.exit(1);
}

main();
