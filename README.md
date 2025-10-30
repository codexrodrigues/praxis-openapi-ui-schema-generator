# XUI Extractor (praxis-openapi-ui-schema-generator)

Command-line tool that generates UI component schemas (`x-ui`) from OpenAPI specs. This repository is a standalone extraction of the utility used in the Praxis monorepo.

## Features

- **Automated UI Schema Generation:** Extracts `x-ui` extensions from OpenAPI (YAML/JSON) files.
- **Heuristic-Based Inference:** Intelligently infers UI control types (e.g., `input`, `textarea`, `select`) from API data types and constraints.
- **Flexible and Extensible:** Allows for customization and overrides through a `ui-map` file.
- **Reference Expansion:** Supports resolving `$ref` and `allOf` references to create complete, self-contained schemas.
- **Batch Processing:** Process multiple OpenAPI files at once.
- **Schema Validation:** Validates schemas and `ui-map` files to ensure correctness.

## Getting Started

### Prerequisites

- Node.js 18 or higher

### Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/codexrodrigues/praxis-openapi-ui-schema-generator.git
   cd praxis-openapi-ui-schema-generator
   npm install
   ```

### Basic Usage

To generate a UI schema for a specific component using the local OpenAPI examples, run:

```bash
node src/cli.js \
  --input <path-to-openapi-file> \
  --schema <schema-name> \
  --out <output-directory>
```

For example:

```bash
node src/cli.js \
  --input ./docs/xui-cenario-c/swagger/aluno.yaml \
  --schema AlunoRequestDTO \
  --out ./out \
  --ui-map ./examples/ui-map.yaml \
  --expand-refs \
  --pretty
```

## Command-Line Options

| Option                | Description                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| `--input`             | Path to the OpenAPI file (`.yaml` or `.json`).                                                           |
| `--schema`            | Name of the schema in `components.schemas` to process.                                                   |
| `--out`               | Output directory for the generated JSON files.                                                           |
| `--ui-map`            | (Optional) Path to a `ui-map` file for custom overrides.                                                 |
| `--resource-map`      | (Optional) Path to a `resource-map` file that applies conventions for FK-like fields (e.g., `Uuid`).     |
| `--expand-refs`       | (Optional) Expand `$ref` and `allOf` references.                                                         |
| `--strict`            | (Optional) Fail on `ui-map` linting or validation errors.                                                |
| `--pretty`            | (Optional) Format the output JSON.                                                                       |
| `--manifest`          | (Optional) Path to save a manifest of file hashes.                                                       |
| `--baseline-manifest` | (Optional) Compare the generated manifest with a baseline.                                               |
| `--glob`              | (Optional) Process multiple files using a glob pattern.                                                  |
| `--schema-pattern`    | (Optional) A regex pattern to match schema names.                                                        |
| `--report`            | (Optional) Path to save a report of the batch processing.                                                |
| `--path`              | (Optional) The path of the endpoint to process.                                                          |
| `--operation`         | (Optional) The HTTP operation of the endpoint to process (`get`, `post`, etc.).                          |
| `--schema-type`       | (Optional) The type of schema to process (`request` or `response`).                                      |

## Heuristics

The tool uses the following heuristics to infer UI control types:

| API Schema                               | UI Control Type     |
| ---------------------------------------- | ------------------- |
| `string` with `format: date`             | `date`              |
| `string` with `format: date-time`        | `dateTime`          |
| `string` with `enum`                     | `select`            |
| `string` with `maxLength > 255`          | `textarea`          |
| `integer` or `number`                    | `numericTextBox`    |
| `boolean`                                | `checkbox`          |
| `array` with `items.enum`                | `multiSelect`       |

## Batch Processing

You can process multiple OpenAPI files in a directory using the `--glob` option.

### Example: Process all Request DTOs

```bash
node src/cli.js \
  --glob './docs/xui-cenario-c/swagger/*.yaml' \
  --schema-pattern ".*RequestDTO$" \
  --out ./out-batch \
  --report ./out-batch/report.md \
  --ui-map ./examples/ui-map.yaml \
  --expand-refs \
  --strict
```

## NPM Scripts

Quick commands with local examples:

- `npm run test:aluno` — generate `AlunoRequestDTO` from `docs/xui-cenario-c/swagger/aluno.yaml`.
- `npm run test:aluno:turma` — generate `AlunoTurmaSerieRequestDTO` from `aluno-turma-serie.yaml`.
- `npm run test:aluno:flex` — generate `AlunoFlexfieldsRequestDTO` from `aluno-flexfields.yaml`.
- `npm run test:pilots` — run the three above and verify output basics via `scripts/verify.js`.
- `npm run batch:requests` / `batch:responses` — batch process local swagger files.

## Config File (`--config`)

You can store default flags in a JSON/YAML config file and pass it via `--config`:

Example (`examples/xui.config.json`):

```json
{
  "input": "docs/xui-cenario-c/swagger/matricula.yaml",
  "schema": "MatriculaRequestDTO",
  "out": "./out",
  "expand-refs": true,
  "pretty": true,
  "resource-map": "./examples/resource-map.example.json",
  "ui-map": "./examples/ui-map.yaml"
}
```

Run with:

```bash
node src/cli.js --config ./examples/xui.config.json
```

Flags on the command line always override config values.

## Swagger Scan Script

`scripts/scan-swagger.js` now supports choosing the Swagger base directory:

- Flags: `--base-dir <dir>`, `--out <file>`
- Env var: `PRAXIS_DOCS_DIR` as a default for base dir

Examples:

```bash
node scripts/scan-swagger.js --base-dir docs/xui-cenario-c/swagger --out docs/xui-cenario-c/09-scan-swagger-padroes.md
# or using env var
PRAXIS_DOCS_DIR=docs/xui-cenario-c/swagger node scripts/scan-swagger.js
```

## Contributing

Contributions are welcome! Please feel free to submit a pull request or open an issue.

## License

This project intends to be MIT-licensed. If the `LICENSE` file is missing, please open an issue and we will add it.
### Resource Map (Conventions)

You can provide a `resource-map` file to enrich `x-ui` for foreign-key-like fields (e.g., `alunoUuid`). Rules match by name/type/format and can template endpoints using name variants:

Example (`examples/resource-map.example.json`):

```json
{
  "rules": [
    {
      "match": { "nameSuffix": "Uuid", "type": "string", "format": "uuid" },
      "endpoint": "/cadastros/{kebabCaseName}s",
      "valueField": "uuid",
      "displayField": "nome"
    },
    {
      "match": { "nameRegex": ".*Grupo.*Uuid$", "type": "string", "format": "uuid" },
      "endpoint": "/cadastros-basicos/grupos",
      "valueField": "uuid",
      "displayField": "descricao"
    }
  ]
}
```

- First, the tool injects generic `x-ui` (heuristics).
- Then, `resource-map` applies conventions: sets `controlType: select`, `endpoint`, `valueField`, `displayField` when appropriate.
- Finally, `ui-map` overrides take precedence.
