import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProtocolError } from "@/features/protocol/connection";
import { HOST_ERROR } from "@/features/protocol/messages";
import {
  SCRIPTED_MODEL_REF,
  SCRIPTED_CACHING_MODEL_REF,
  SCRIPTED_REASONING_MODEL_REF,
} from "@/features/testing/scripted-provider";
import { createTestHost, type TestHost } from "@/features/testing/test-host";

let h: TestHost | undefined;
afterEach(async () => {
  await h?.dispose();
  h = undefined;
});

/** An agent dir with one skill and one prompt template, and a host with one extension command. */
async function hostWithResources(): Promise<TestHost> {
  const agentDir = mkdtempSync(join(tmpdir(), "canopy-controls-"));
  mkdirSync(join(agentDir, "skills", "tdd"), { recursive: true });
  writeFileSync(
    join(agentDir, "skills", "tdd", "SKILL.md"),
    "---\nname: tdd\ndescription: Fix a bug test-first.\n---\n\nWrite the failing test first.\n",
  );
  mkdirSync(join(agentDir, "prompts"));
  writeFileSync(
    join(agentDir, "prompts", "review.md"),
    "---\ndescription: Review the diff\n---\n\nReview $ARGUMENTS\n",
  );
  h = await createTestHost({
    agentDir,
    extensionFactories: [
      {
        name: "commands",
        factory: (pi) => {
          pi.registerCommand("plan", { description: "Plan it", handler: async () => {} });
          pi.registerCommand("bare", { handler: async () => {} });
        },
      },
    ],
  });
  return h;
}

async function open(
  host: TestHost,
  sessionKey: string,
  model: { provider: string; modelId: string } = SCRIPTED_MODEL_REF,
  thinking?: "high",
) {
  return host.registry.open({
    sessionKey,
    cwd: host.tempDir("cwd"),
    sessionDir: host.tempDir("sessions"),
    role: "terminal",
    readOnly: false,
    checkTerminalPi: false,
    canopyTools: [],
    model,
    ...(thinking ? { thinking } : {}),
  });
}

describe("session controls", { timeout: 20_000 }, () => {
  it("lists commands as pi's get_commands does: extensions, prompts, then skills", async () => {
    const host = await hostWithResources();
    await open(host, "pt_cmds");

    const { commands } = host.registry.commands({ sessionKey: "pt_cmds" });

    // pi also reads skills from ~/.agents/skills, which differ per machine.
    const ours = commands.filter(({ name, source }) => source !== "skill" || name === "skill:tdd");
    expect(ours).toEqual([
      { name: "plan", description: "Plan it", source: "extension" },
      { name: "bare", source: "extension" },
      { name: "review", description: "Review the diff", source: "prompt" },
      { name: "skill:tdd", description: "Fix a bug test-first.", source: "skill" },
    ]);
  });

  it("lists models with their thinking levels and the session's current settings", async () => {
    h = await createTestHost();
    const opened = await open(h, "pt_models", SCRIPTED_REASONING_MODEL_REF, "high");
    expect(opened.current).toEqual({ model: SCRIPTED_REASONING_MODEL_REF, thinking: "high" });

    const listed = await h.registry.models({ sessionKey: "pt_models" });

    expect(listed.models).toEqual([
      {
        ...SCRIPTED_MODEL_REF,
        name: "Scripted",
        reasoning: false,
        contextWindow: 100_000,
        thinkingLevels: ["off"],
      },
      {
        ...SCRIPTED_REASONING_MODEL_REF,
        name: "Scripted reasoning",
        reasoning: true,
        contextWindow: 200_000,
        thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"],
      },
      {
        ...SCRIPTED_CACHING_MODEL_REF,
        name: "Scripted caching",
        reasoning: false,
        contextWindow: 200_000,
        thinkingLevels: ["off"],
      },
    ]);
    expect(listed.current).toEqual({ model: SCRIPTED_REASONING_MODEL_REF, thinking: "high" });
  });

  it("clamps thinking to the model, and again when the model changes", async () => {
    h = await createTestHost();
    await open(h, "pt_think", SCRIPTED_REASONING_MODEL_REF);

    expect(await h.registry.setThinking({ sessionKey: "pt_think", level: "max" })).toEqual({
      level: "xhigh",
    });
    expect(
      await h.registry.setModel({ sessionKey: "pt_think", model: SCRIPTED_MODEL_REF }),
    ).toEqual({ thinking: "off" });
    expect((await h.registry.models({ sessionKey: "pt_think" })).current).toEqual({
      model: SCRIPTED_MODEL_REF,
      thinking: "off",
    });
  });

  it("goes back to the model and thinking level in the user's settings now", async () => {
    h = await createTestHost();
    await open(h, "pt_reset", SCRIPTED_MODEL_REF);
    // Written after the open: the default is read when it is asked for.
    const settings = JSON.stringify({
      defaultProvider: SCRIPTED_REASONING_MODEL_REF.provider,
      defaultModel: SCRIPTED_REASONING_MODEL_REF.modelId,
      defaultThinkingLevel: "low",
    });
    writeFileSync(join(h.agentDir, "settings.json"), settings);

    await h.registry.setModel({ sessionKey: "pt_reset", model: null });
    await h.registry.setThinking({ sessionKey: "pt_reset", level: "high" });
    expect((await h.registry.models({ sessionKey: "pt_reset" })).current).toEqual({
      model: SCRIPTED_REASONING_MODEL_REF,
      thinking: "high",
    });
    expect(await h.registry.setThinking({ sessionKey: "pt_reset", level: null })).toEqual({
      level: "low",
    });
    expect(readFileSync(join(h.agentDir, "settings.json"), "utf8")).toBe(settings);
  });

  it("refuses a model nobody registered", async () => {
    h = await createTestHost();
    await open(h, "pt_unknown");
    const error: unknown = await h.registry
      .setModel({ sessionKey: "pt_unknown", model: { provider: "nope", modelId: "x" } })
      .catch((caught: unknown) => caught);
    expect(error instanceof ProtocolError && error.code).toBe(HOST_ERROR.unknownModel);
  });
});
