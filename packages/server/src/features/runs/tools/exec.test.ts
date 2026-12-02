import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { nodeProcessEnv } from "../processes/node-processes";
import { stream } from "./exec";

describe("stream", () => {
  it("adds the node's process tag to the command's environment", async () => {
    let output = "";
    const result = await stream({
      argv: ["sh", "-c", 'printf %s "$PI_CANOPY_NODE"'],
      cwd: tmpdir(),
      timeoutSeconds: 10,
      window: undefined,
      sink: (text) => {
        output += text;
      },
      env: nodeProcessEnv("k", "42"),
      context: BACKGROUND_CONTEXT,
    });
    expect(result).toEqual({ kind: "exited", exitCode: 0 });
    expect(output).toBe("k:42");
  });
});
