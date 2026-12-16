/**
 * Registers a {@link CanopyTool} with Pi Durable, for trees on the Durable engine. Deleted with the
 * Durable path (option1-rewrite.md slice 47).
 */
import type { Context } from "@earendil-works/chord/context";
import {
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { CanopyPorts, CanopyTool } from "./canopy-tool";

export function toDurableTool(
  tool: CanopyTool,
  {
    ports,
  }: {
    /** The ports for one call: Durable-backed in the server, fakes in tests. */
    ports: (api: ToolExecutionApi, context: Context) => CanopyPorts;
  },
): ToolRegistration {
  if (tool.approval !== undefined) {
    throw new Error(`${tool.name} asks for approval, which only the pi engine's router does`);
  }
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    replay: tool.replay,
    execute: async (rawArgs, api, context) => {
      const result = await tool.run(
        rawArgs,
        { nodeId: String(api.conversationId), toolCallId: api.callId, now: () => api.now() },
        ports(api, context),
      );
      return {
        output: [...result.content],
        isError: result.isError,
        ...(result.details === undefined ? {} : { details: result.details }),
      };
    },
  });
}
