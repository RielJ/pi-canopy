import { describe, expect, it } from "vitest";
import { sanitizeHostEnv } from "../host-env";

describe("sanitizeHostEnv", () => {
  it("removes inherited tmux and pi-process variables and marks the env as a canopy host", () => {
    const env: NodeJS.ProcessEnv = {
      HOME: "/home/u",
      TMUX: "/tmp/tmux-501/default,1,0",
      TMUX_PANE: "%3",
      PI_SUBAGENT_DEPTH: "1",
      PI_SESSION_ID: "abc",
      PI_TEST_MODE: "1",
      PI_CODING_AGENT: "1",
      PI_CODING_AGENT_DIR: "/home/u/.pi/agent",
      PI_PEERS_DISABLE: "0",
    };

    const removed = sanitizeHostEnv(env);

    expect(removed).toEqual([
      "PI_CODING_AGENT",
      "PI_SESSION_ID",
      "PI_SUBAGENT_DEPTH",
      "PI_TEST_MODE",
      "TMUX",
      "TMUX_PANE",
    ]);
    expect(env).toEqual({
      HOME: "/home/u",
      PI_CODING_AGENT_DIR: "/home/u/.pi/agent",
      PI_PEERS_DISABLE: "1",
      PI_CANOPY_HOST: "1",
    });
  });
});
