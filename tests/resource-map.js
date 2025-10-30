#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function runCli(args = []) {
  const proc = spawnSync('node', ['src/cli.js', ...args], { stdio: 'inherit' });
  if (proc.status !== 0) throw new Error(`CLI failed with code ${proc.status}`);
}

function main() {
  const outDir = './out';
  runCli([
    '--input', 'docs/xui-cenario-c/swagger/matricula.yaml',
    '--schema', 'MatriculaRequestDTO',
    '--out', outDir,
    '--expand-refs',
    '--pretty',
    '--resource-map', './examples/resource-map.example.json'
  ]);

  const outPath = path.join(outDir, 'MatriculaRequestDTO.xui.json');
  const out = readJson(outPath);
  const props = out?.properties || {};

  const aluno = props.alunoUuid?.['x-ui'] || {};
  assert(aluno.controlType === 'select', 'alunoUuid controlType != select');
  assert(typeof aluno.endpoint === 'string' && aluno.endpoint.includes('/cadastros/alunos'), 'alunoUuid endpoint inválido');

  const turma = props.turmaUuid?.['x-ui'] || {};
  assert(turma.controlType === 'select', 'turmaUuid controlType != select');
  assert(typeof turma.endpoint === 'string' && turma.endpoint.includes('/cadastros/turmas'), 'turmaUuid endpoint inválido');

  const grupo = props.grupoDisciplinaUuid?.['x-ui'] || {};
  assert(grupo.controlType === 'select', 'grupoDisciplinaUuid controlType != select');
  assert(typeof grupo.endpoint === 'string' && grupo.endpoint.includes('/cadastros-basicos/grupos'), 'grupoDisciplinaUuid endpoint inválido');

  console.log('✔ Resource-map checks passed');
}

try {
  main();
} catch (e) {
  console.error('✖ Resource-map test failed:', e?.message || e);
  process.exit(1);
}

