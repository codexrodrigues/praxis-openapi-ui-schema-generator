#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { resolveSchemaDeep } from '../src/resolveSchema.js';
import { injectXuiIntoSchema } from '../src/heuristics.js';

const sharedSchemaCache = new Map();

function loadDoc(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const ext = path.extname(filePath).toLowerCase();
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
      /* ignorar */
    }
  }
  sharedSchemaCache.set(key, merged);
  return merged;
}

function resolveSchema(file, schemaName) {
  const abs = path.resolve(file);
  const doc = loadDoc(abs);
  const schemas = doc?.components?.schemas || {};
  const src = schemas[schemaName];
  if (!src) throw new Error(`Schema '${schemaName}' não encontrado em ${file}`);
  const { schema } = resolveSchemaDeep(src, schemas, {
    stats: { allOfMerges: 0, warnings: [] },
    baseDir: path.dirname(abs),
    externalCache: new Map(),
    getExternalSchemas: (p) => (loadDoc(p)?.components?.schemas || {}),
    sharedSchemas: loadSharedSchemas(abs)
  });
  return schema;
}

function ensurePathExists(schema, pathStr) {
  const segments = pathStr.split('.');
  let cursor = schema;
  for (const segment of segments) {
    if (!cursor || typeof cursor !== 'object') return false;
    const props = cursor.properties;
    if (!props || typeof props !== 'object') return false;
    cursor = props[segment];
  }
  return !!cursor;
}

async function main() {
  const cases = [
    {
      file: 'docs/xui-cenario-c/swagger/aluno.yaml',
      schema: 'AlunoResponseDTO',
      expectedId: 'uuid',
      expectedDisplay: ['nomeCompleto', 'registro', 'pessoa.nomeCompleto']
    },
    {
      file: 'docs/xui-cenario-c/swagger/aluno-turma-serie.yaml',
      schema: 'AlunoTurmaSerieResponseDTO',
      expectedId: 'uuid',
      expectedDisplay: ['aluno.nomeCompleto', 'aluno.registro', 'turmaSerie.codigoTurma']
    },
    {
      file: 'docs/xui-cenario-c/swagger/unidade-ensino.yaml',
      schema: 'UnidadeEnsinoResponseDTO',
      expectedId: 'uuid',
      expectedDisplay: ['nomeCompleto', 'nomeAbreviado', 'codigo']
    },
    {
      file: 'docs/xui-cenario-c/swagger/matricula.yaml',
      schema: 'MatriculaResponseDTO',
      expectedId: 'uuid',
      expectedDisplay: ['aluno.nomeCompleto', 'turma.descricao']
    }
  ];
  let failures = 0;
  for (const c of cases) {
    try {
      const resolved = resolveSchema(c.file, c.schema);
      const enriched = injectXuiIntoSchema(resolved, { schemaName: c.schema });
      const rootXui = enriched?.['x-ui'] || {};
      const collectionId = rootXui?.collection?.idField;
      const detailPk = rootXui?.detail?.primaryKey;
      const optionId = rootXui?.option?.id;
      const pieces = [collectionId, detailPk, optionId];
      const target = c.expectedId;
      const pathExists = ensurePathExists(enriched, target);

      const displayFields = Array.isArray(rootXui.displayFields) ? rootXui.displayFields : [];
      const displayPaths = new Set(displayFields.map(d => d.path));
      const missingDisplays = (c.expectedDisplay || []).filter(p => !displayPaths.has(p));
      const primary = displayFields.find(d => d.role === 'primary');

      let displayMessagesOk = true;
      if (rootXui.messages && typeof rootXui.messages === 'object') {
        for (const df of displayFields) {
          if (!df.label || !df.i18nKey) continue;
          const mapped = rootXui.messages[df.label] || rootXui.messages[`${df.label} (${df.path})`];
          if (!mapped || mapped !== df.i18nKey) {
            displayMessagesOk = false;
            break;
          }
        }
      }

      const idOk = pieces.every(p => p === target) && pathExists;
      const displayOk = missingDisplays.length === 0 && primary && displayPaths.has(primary.path);

      if (!idOk || !displayOk || !displayMessagesOk) {
        failures++;
        console.error(`✖ ${c.file}/${c.schema} -> idOk=${idOk}, displayOk=${displayOk}, messagesOk=${displayMessagesOk}, missingDisplays=[${missingDisplays.join(', ')}]`);
      } else {
        console.log(`• ${c.file}/${c.schema} -> idField='${target}' ok, displayFields=${Array.from(displayPaths).join(', ')}`);
      }
    } catch (err) {
      failures++;
      console.error(`✖ ${c.file}/${c.schema}: ${err.message}`);
    }
  }
  if (failures) process.exit(1);
}

main();
