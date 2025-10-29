#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const [key, rawValue] = token.split('=');
      const name = key.replace(/^--/, '');
      if (typeof rawValue !== 'undefined') {
        args[name] = rawValue;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          args[name] = next;
          i++;
        } else {
          args[name] = true;
        }
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function usage() {
  console.log('Uso: node scripts/report-endpoints.js --manifest <manifest.json> [--out <arquivo>] [--format <md|json>]');
  process.exit(1);
}

function loadManifest(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function collectRows(manifest) {
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  const rows = [];
  for (const entry of files) {
    const schema = entry?.schema;
    if (!schema) continue;
    const refs = Array.isArray(entry?.references) ? entry.references : [];
    if (!refs.length) continue;
    for (const ref of refs) {
      if (!ref?.path || !ref?.method || !ref?.kind) continue;
      rows.push({
        method: ref.method,
        path: ref.path,
        schema,
        kind: ref.kind,
        hash: ref.hash || entry.hash || null,
        artifactHash: ref.artifactHash || entry.artifactHash || null
      });
    }
  }
  rows.sort((a, b) => {
    if (a.method !== b.method) return a.method.localeCompare(b.method);
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return a.schema.localeCompare(b.schema);
  });
  return rows;
}

function formatMarkdown(rows) {
  const lines = [];
  lines.push('# Relatório de Endpoints x-ui');
  lines.push('');
  if (!rows.length) {
    lines.push('Nenhuma referência de endpoint encontrada no manifesto.');
    return lines.join('\n');
  }
  lines.push('| Method | Path | Schema | Kind | Hash | Artifact Hash |');
  lines.push('|---|---|---|---|---|---|');
  for (const row of rows) {
    const artifactHash = row.artifactHash || '-';
    lines.push(`| ${row.method} | ${row.path} | ${row.schema} | ${row.kind} | ${row.hash} | ${artifactHash} |`);
  }
  return lines.join('\n');
}

function ensureFormat(format, outPath) {
  if (format) return format.toLowerCase();
  if (outPath) {
    const ext = path.extname(outPath).toLowerCase();
    if (ext === '.md' || ext === '.markdown') return 'md';
    if (ext === '.json') return 'json';
  }
  return 'md';
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help || args.h) usage();
  const manifestPath = args.manifest || args.m || args._[0];
  if (!manifestPath) usage();
  if (!fs.existsSync(manifestPath)) {
    console.error(`Manifesto não encontrado: ${manifestPath}`);
    process.exit(2);
  }
  let manifest;
  try {
    manifest = loadManifest(manifestPath);
  } catch (err) {
    console.error(`Falha ao carregar manifesto: ${err?.message || err}`);
    process.exit(3);
  }
  const rows = collectRows(manifest);
  const format = ensureFormat(args.format, args.out);
  if (!['md', 'markdown', 'json'].includes(format)) {
    console.error(`Formato inválido: ${format}. Use 'md' ou 'json'.`);
    process.exit(4);
  }
  const output = format === 'json' ? JSON.stringify(rows, null, 2) : formatMarkdown(rows);
  if (args.out) {
    fs.writeFileSync(args.out, output, 'utf8');
    console.log(`✔ Relatório escrito em ${args.out}`);
  } else {
    console.log(output);
  }
}

main();
