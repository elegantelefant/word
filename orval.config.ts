// ABOUTME: Generates only the API operations already used by the Word add-in.
// ABOUTME: Both clients and validators read the promoted root OpenAPI contract.
import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "orval";

const operations = new Set([
  "me", "review", "research", "draft", "list_jobs", "get_job_status", "get_job_result",
  "list_clause_databases", "list_clauses", "suggest_clause", "create_legal_request",
  "list_legal_requests", "get_legal_request", "execute_legal_request",
]);

type Spec = Parameters<Extract<NonNullable<NonNullable<import("orval").Options["input"]> extends infer I ? I extends { override?: { transformer?: infer T } } ? T : never : never>, (...args: never[]) => unknown>>[0];

function selectOperations(spec: Spec): Spec {
  spec.paths = Object.fromEntries(Object.entries(spec.paths ?? {}).flatMap(([path, item]) => {
    const selected = Object.fromEntries(Object.entries(item ?? {}).filter(([, operation]) =>
      operation && typeof operation === "object" && "operationId" in operation
        && typeof operation.operationId === "string" && operations.has(operation.operationId),
    ));
    return Object.keys(selected).length ? [[path, selected]] : [];
  }));
  // Keep only schemas reachable from these operations, plus the review payload
  // consumed from the generic job result by the existing review UI.
  const schemas = spec.components?.schemas ?? {};
  const used = new Set<string>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" && typeof child === "string" && child.startsWith("#/components/schemas/")) {
        const name = child.slice("#/components/schemas/".length);
        if (!used.has(name)) { used.add(name); visit(schemas[name]); }
      } else visit(child);
    }
  };
  visit(spec.paths);
  used.add("ReviewResponse");
  visit(schemas.ReviewResponse);
  if (spec.components) spec.components.schemas = Object.fromEntries(
    Object.entries(schemas).filter(([name]) => used.has(name)),
  );
  return spec;
}

// Orval 8 emits Zod `.default(...)` for falsy OpenAPI defaults ("", 0, false),
// which injects fields absent from wire responses; keep them optional as in 7.x.
function stripFalsyDefaults(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) stripFalsyDefaults(item);
    return;
  }
  const record = value as Record<string, unknown>;
  if ("default" in record && (record.default === "" || record.default === 0 || record.default === false)) {
    delete record.default;
  }
  for (const child of Object.values(record)) stripFalsyDefaults(child);
}

const input: NonNullable<import("orval").Options["input"]> = {
  target: "./openapi.json",
  override: {
    transformer: (spec) => selectOperations(spec),
  },
};

const validatorsInput: NonNullable<import("orval").Options["input"]> = {
  target: "./openapi.json",
  override: {
    transformer: (spec) => {
      selectOperations(spec);
      stripFalsyDefaults(spec);
      return spec;
    },
  },
};

export default defineConfig({
  client: {
    input,
    output: {
      target: "./src/api/generated/client.ts",
      client: "axios-functions",
      override: {
        operationName: (operation) => `word_${operation.operationId}`,
        mutator: { path: "./src/api/client.ts", name: "contractFetch" },
      },
    },
  },
  validators: {
    input: validatorsInput,
    output: {
      target: "./src/api/generated/schemas.ts",
      client: "zod",
    },
    // Orval 8 switched Zod schema exports from camelCase to PascalCase; preserve
    // the camelCase export names consumed by existing callers.
    hooks: {
      afterAllFilesWrite: (files: unknown) => {
        if (!Array.isArray(files)) return;
        for (const file of files) {
          if (typeof file !== "string") continue;
          const content = readFileSync(file, "utf8");
          writeFileSync(
            file,
            content.replace(/^export const ([A-Z][A-Za-z0-9]*) = zod\./gm, (_, name: string) =>
              `export const ${name[0]!.toLowerCase()}${name.slice(1)} = zod.`,
            ),
          );
        }
      },
    },
  },
});
