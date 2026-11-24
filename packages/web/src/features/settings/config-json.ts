import type { z } from "zod";

export type ConfigParse<T> = { ok: true; value: T } | { ok: false; errors: readonly string[] };

/** `skills.tdd`, `browseRoots[0]`, or `(root)` for the whole object. */
export function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((key, index) => {
      if (typeof key === "number") return `[${key}]`;
      const name = String(key);
      return index === 0 ? name : `.${name}`;
    })
    .join("");
}

/**
 * Parse the raw config editor's text with `schema` (FR-U3). Invalid JSON gives one error; schema
 * failures give one `path: message` line per issue.
 */
export function parseConfig<S extends z.ZodType>(
  text: string,
  schema: S,
): ConfigParse<z.output<S>> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      errors: [`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => `${formatIssuePath(issue.path)}: ${issue.message}`),
  };
}

export function formatConfig(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
