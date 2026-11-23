import { z } from "zod";

/**
 * The JSON Schema a tool registration offers the model, derived from the zod schema the tool
 * parses its arguments with, so the two cannot drift. `$schema` is dropped: providers take the
 * bare object schema.
 */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...parameters } = z.toJSONSchema(schema, { io: "input" });
  return parameters;
}
