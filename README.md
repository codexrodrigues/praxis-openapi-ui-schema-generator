# xui-extractor (Cenário C) — CLI mínima

Extrator offline que lê OpenAPI (YAML/JSON) e gera JSONs com extensões `x-ui` por schema.

Estado: bootstrap funcional para PoC (leitura de arquivo, seleção de schema, heurísticas básicas, saída JSON). Com `--expand-refs`, executa resolução fix-point bottom-up (limite padrão: 10 passadas) para `$ref`/`allOf` com prevenção de ciclos via `visited`.

## Requisitos

- Node.js 18+
- Dependências npm (yaml)

## Instalação

```bash
cd tools/xui-extractor
npm install
```

## Uso

Gerar JSON com `x-ui` para um schema específico (ex.: AlunoRequestDTO):

```bash
node src/cli.js \
  --input ../../docs/xui-cenario-c/swagger/aluno.yaml \
  --schema AlunoRequestDTO \
  --out ./out \
  --ui-map ./examples/ui-map.yaml \
  --expand-refs \
  --pretty
```

Opções:
- `--input` Caminho para arquivo OpenAPI (`.yaml`/`.yml`/`.json`).
- `--schema` Nome do schema em `components.schemas` (ex.: `AlunoRequestDTO`).
- `--out` Diretório de saída (criado se não existir). Arquivo: `{schema}.xui.json`.
- `--ui-map` (opcional) Caminho para ui-map (`.yaml`/`.json`) com overrides por schema/campo.
- `--expand-refs` (opcional) Expandir `$ref`/`items.$ref`/`allOf|oneOf|anyOf` superficialmente.
- `--strict` (opcional) Falha em erros de ui-map (lints/validação de schema).
- `--pretty` (opcional) Saída formatada.
- `--manifest` (opcional) Caminho para gravar manifesto de hashes (`manifest.json`).
- `--baseline-manifest` (opcional) Compara o manifesto gerado com um baseline anterior e reporta `equals/changed/new/missing`.

Notas:
- Sem `--expand-refs`, o extrator não expande `$ref`/`allOf`/`oneOf`/`anyOf`. Campos com `$ref` aninhado sem `x-ui` explícito são mantidos como estão (frontend costuma ignorar sem `x-ui`).
- Com `--expand-refs`, o resolvedor coleta nós com `$ref` (exceto em `oneOf`/`anyOf`), expande-os de forma bottom-up e reexecuta até fix-point ou limite (ajustável por `ctx.maxPasses`).
- Para selects remotos (FKs), use ui-map. Por ora, o extrator inferirá apenas `select` local quando `enum` existir.
- As saídas resolvidas recebem `x-ui.collection.idField`, `x-ui.detail.primaryKey` e `x-ui.option.id` quando um identificador é inferido. A heurística prioriza campos `uuid`/`id`, descrições que citam "identificador" e reforça padrões por domínio (`Aluno`, `Matricula`, `UnidadeEnsino`). Caminhos aninhados são suportados (`aluno.uuid`).

## Heurísticas (resumo)

- `string + format: date` → `date`
- `string + format: date-time` → `dateTime`
- `string + enum` → `select` (local, gera `options`)
- `string + maxLength > 255` → `textarea` (senão `input`)
- `integer|number` → `numericTextBox` (`format: currency` futuro)
- `boolean` → `checkbox`
- `array.items.enum` → `multiSelect`
- `required` → `x-ui.required: true`
- Labels geradas por nome do campo (camel/snake → Título)

## Casos de teste (repo)

Use os arquivos em `docs/xui-cenario-c/swagger/`:
- `aluno.yaml` → `AlunoRequestDTO`
- `aluno-turma-serie.yaml` → `AlunoTurmaSerieRequestDTO`
- `aluno-flexfields.yaml` → `AlunoFlexfieldsRequestDTO`
- `tests/phase-b-id-inference.js` valida a inferência de `idField` para `Aluno`, `AlunoTurmaSerie`, `UnidadeEnsino` e `Matricula`.

## Saída

Arquivo JSON em `--out/{schema}.xui.json` contendo o schema selecionado com `x-ui` injetado em cada propriedade conforme heurísticas, e `required` refletido.

```json
{
  "type": "object",
  "properties": {
    "nomeCompleto": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "x-ui": { "controlType": "input", "label": "Nome Completo", "required": true }
    }
  },
  "required": ["nomeCompleto"]
}
```

Cada schema também recebe metadados agregados em `x-ui`:
- `collection.idField`, `detail.primaryKey`, `option.id`: apontam para o identificador inferido (caminho dot-notation).
- `displayFields[]`: lista ordenada (`role`: primary/secondary/tertiary) com `path`, `label`, `defaultSort`, `tooltip` (quando disponível) e chaves i18n (`i18nKey`, `tooltipKey`).
- `messages`: mapa `label -> chave i18n` que cobre os rótulos emitidos em `displayFields` (e `::tooltip` quando houver descrição).
- Manifesto (`--manifest`): arquivo JSON contendo hashes determinísticos por schema (`hash` = estrutura sem `x-ui`, `artifactHash` = arquivo gerado), estatísticas, avisos e agora referências `references[]` para cada endpoint (`method`, `path`, `kind`, `hash`, `artifactHash`). O bloco raiz inclui `endpoints` agregando request/response por `METHOD /path`, facilitando comparações com `--baseline-manifest` mesmo quando o baseline não possui esses campos.

## Limitações conhecidas

- `oneOf`/`anyOf` permanecem como alternativas (refs internas não são forçadas a expandir).
- Não gera selects remotos automaticamente (ui-map é a fonte da verdade).
- Mensagens de validação padrão podem ser adicionadas numa fase seguinte.

## Batch (processar toda a pasta swagger)

Exemplo (RequestDTOs):

```bash
node src/cli.js \
  --glob ../../docs/xui-cenario-c/swagger/*.yaml \
  --schema-pattern ".*RequestDTO$" \
  --out ./out-batch \
  --report ./out-batch/report.md \
  --manifest ./out-batch/manifest-requests.json \
  --baseline-manifest ./out-batch/baseline-requests.json \
  --ui-map ./examples/ui-map.yaml \
  --expand-refs \
  --strict
```
- Observação: o CLI agrupa automaticamente os arquivos do glob mesmo quando o shell expande o `*.yaml`; ainda assim, envolver o padrão em aspas (`'*.yaml'`) evita comportamentos diferentes em terminais customizados.

A comparação escreve um resumo (`comparison.summary`) dentro do manifesto resultante e imprime no console (`equals/changed/new/missing`). Quando o baseline não existe, o processo segue sem erro.

Exemplo (seleção por operação):

```bash
node src/cli.js \
  --input ../../docs/xui-cenario-c/swagger/aluno.yaml \
  --path /gestao-pessoas/alunos \
  --operation post \
  --schema-type request \
  --out ./out \
  --ui-map ./examples/ui-map.yaml
```

## Relatório de endpoints

- Gere um resumo `endpoint → schema/hash/tipo` a partir do manifesto com `node scripts/report-endpoints.js --manifest ./out-batch/manifest-requests.json --out ./out-batch/endpoints.md`.
- Use `--format json` (ou `.json` em `--out`) para consumir os dados em pipelines.
- Combine com `--baseline-manifest` na coleta para observar rapidamente endpoints alterados (campo `references` integra o hash atual em cada linha).
