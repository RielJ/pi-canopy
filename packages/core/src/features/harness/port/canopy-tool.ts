/** A canopy tool from a zod schema: `execute` gets parsed input, bad input answers with an error. */
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import { z } from "zod";
import type { CanopyTool, CanopyToolResult } from "./harness";

export function canopyTool<S extends z.ZodType>(spec: {
  readonly name: string;
  readonly description: string;
  readonly args: S;
  readonly execute: (args: z.output<S>) => Promise<CanopyToolResult> | CanopyToolResult;
}): CanopyTool {
  const { $schema: _dropped, ...parameters } = z.toJSONSchema(spec.args, { io: "input" });
  return {
    name: spec.name,
    description: spec.description,
    parameters: JsonObjectSchema.parse(parameters),
    async execute({ input }) {
      const args = spec.args.safeParse(input);
      if (!args.success) return { kind: "error", text: z.prettifyError(args.error) };
      return spec.execute(args.data);
    },
  };
}
