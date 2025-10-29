#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function main() {
  const outDir = process.argv[2] || './out';

  const alunoReqPath = path.join(outDir, 'AlunoRequestDTO.xui.json');
  const turmaReqPath = path.join(outDir, 'AlunoTurmaSerieRequestDTO.xui.json');
  const flexReqPath = path.join(outDir, 'AlunoFlexfieldsRequestDTO.xui.json');

  const alunoReq = readJson(alunoReqPath);
  const turmaReq = readJson(turmaReqPath);
  const flexReq = readJson(flexReqPath);

  // AlunoRequestDTO: pessoaUuid must be select with endpoint
  const pessoa = alunoReq?.properties?.pessoaUuid?.['x-ui'];
  assert(pessoa && pessoa.controlType === 'select', 'AlunoRequestDTO.pessoaUuid controlType != select');
  assert(typeof pessoa.endpoint === 'string' && pessoa.endpoint.length > 0, 'AlunoRequestDTO.pessoaUuid endpoint ausente');

  // AlunoTurmaSerieRequestDTO: situacao must be select with options
  const situacao = turmaReq?.properties?.situacao?.['x-ui'];
  assert(situacao && situacao.controlType === 'select', 'AlunoTurmaSerieRequestDTO.situacao controlType != select');
  assert(Array.isArray(situacao.options) && situacao.options.length > 0, 'AlunoTurmaSerieRequestDTO.situacao options ausentes');

  // AlunoFlexfieldsRequestDTO: flexField01 must be textarea
  const flex01 = flexReq?.properties?.flexField01?.['x-ui'];
  assert(flex01 && flex01.controlType === 'textarea', 'AlunoFlexfieldsRequestDTO.flexField01 controlType != textarea');

  console.log('✔ Verificações passaram');
}

try {
  main();
} catch (e) {
  console.error('✖ Verificação falhou:', e?.message || e);
  process.exit(1);
}

