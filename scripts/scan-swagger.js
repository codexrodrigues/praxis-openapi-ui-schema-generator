#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

function loadDoc(p) {
  const raw = fs.readFileSync(p, 'utf8');
  const ext = path.extname(p).toLowerCase();
  return (ext === '.yaml' || ext === '.yml') ? YAML.parse(raw) : JSON.parse(raw);
}

function scanFile(p) {
  const doc = loadDoc(p);
  const schemas = doc?.components?.schemas || {};
  let counts = { allOf: 0, oneOf: 0, anyOf: 0, itemsRef: 0, addPropsRef: 0, externalRef: 0, mediaTypes: new Set() };
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.allOf) { counts.allOf += 1; }
    if (node.oneOf) { counts.oneOf += 1; }
    if (node.anyOf) { counts.anyOf += 1; }
    if (node.items && node.items.$ref) { counts.itemsRef += 1; }
    if (node.additionalProperties && node.additionalProperties.$ref) { counts.addPropsRef += 1; }
    if (node.$ref && typeof node.$ref === 'string' && !node.$ref.startsWith('#/components')) counts.externalRef += 1;
    for (const v of Object.values(node)) visit(v);
  };
  for (const s of Object.values(schemas)) visit(s);
  // media types
  const paths = doc?.paths || {};
  for (const [pth, ops] of Object.entries(paths)) {
    for (const [m, op] of Object.entries(ops)) {
      const rb = op?.requestBody?.content || {};
      Object.keys(rb).forEach(mt => counts.mediaTypes.add(mt));
      const resps = op?.responses || {};
      for (const r of Object.values(resps)) {
        const ct = r?.content || {};
        Object.keys(ct).forEach(mt => counts.mediaTypes.add(mt));
      }
    }
  }
  return counts;
}

function main() {
  const baseDir = path.resolve(process.argv[2] || 'docs/xui-cenario-c/swagger');
  const outPath = path.resolve(process.argv[3] || 'docs/xui-cenario-c/09-scan-swagger-padroes.md');
  const files = fs.readdirSync(baseDir).filter(f => /\.(ya?ml|json)$/i.test(f)).map(f => path.join(baseDir, f));
  const lines = [];
  lines.push(`# Varredura de Padrões — Swagger`);
  lines.push('');
  lines.push(`Diretório: ${baseDir}`);
  lines.push(`Arquivos: ${files.length}`);
  lines.push('');
  lines.push('| Arquivo | allOf | oneOf | anyOf | items.$ref | addProps.$ref | ext $ref | mediaTypes |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---|');
  for (const f of files) {
    try {
      const c = scanFile(f);
      const mts = Array.from(c.mediaTypes).join(',');
      lines.push(`| ${path.basename(f)} | ${c.allOf} | ${c.oneOf} | ${c.anyOf} | ${c.itemsRef} | ${c.addPropsRef} | ${c.externalRef} | ${mts} |`);
    } catch (e) {
      lines.push(`| ${path.basename(f)} | ERR | ERR | ERR | ERR | ERR | ERR | ${e?.message || e} |`);
    }
  }
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`✔ Scan escrito em: ${outPath}`);
}

main();

