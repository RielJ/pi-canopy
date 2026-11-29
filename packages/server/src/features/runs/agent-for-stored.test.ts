/**
 * Tree-roles AC-12 on the stored agent state: a completion offer and a settle offer, written in
 * separate commits on one sub-head, leave both tools offered. Withdrawing one keeps the other.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AgentDoc } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  startDriver,
} from "@/features/improve/driver/testing/driver-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { applyAgentFor, TREE_LEAD_EXTENSION } from "./agent-for";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
const open: DriverServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-agent-for-stored-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

describe("applyAgentFor on stored state (tree-roles FR-T4, AC-12)", () => {
  it("keeps write_summary and roll_up offered together across commits", async () => {
    provider.enqueue(answer("noted"));
    const booted = await bootDriverServer({ dir, provider: provider.provider });
    open.push(booted);
    const started = await startDriver(booted, dir);
    const conversation = await conversationOf(booted, started.threadId);
    await vi.waitFor(async () => {
      await conversation.waitForIdle(ctx);
      expect(provider.pending()).toBe(0);
    });
    const id = conversation.id;
    const harness = booted.server.harness;
    const stored = async () => {
      let modelTools: unknown;
      let extensions: unknown;
      await harness.commit(async (tx) => {
        const state = await tx.doc(AgentDoc, id);
        modelTools = JSON.parse(JSON.stringify(state.modelTools ?? null));
        extensions = JSON.parse(JSON.stringify(state.extensions ?? null));
      }, ctx);
      return { modelTools, extensions };
    };

    await harness.commit(async (tx) => {
      await applyAgentFor(tx, id, {
        role: "sub_head",
        edits: true,
        run: "discuss",
        offer: ["write_summary"],
      });
    }, ctx);
    await harness.commit(async (tx) => {
      await applyAgentFor(tx, id, { role: "sub_head", edits: true, offer: ["roll_up"] });
    }, ctx);
    const both = await stored();
    expect(both.modelTools).toEqual({ add: expect.arrayContaining(["write_summary", "roll_up"]) });
    expect(both.extensions).not.toEqual(
      expect.objectContaining({ remove: expect.arrayContaining([TREE_LEAD_EXTENSION]) }),
    );

    // The completion ends: write_summary goes, roll_up stays.
    await harness.commit(async (tx) => {
      await applyAgentFor(tx, id, { role: "sub_head", edits: true, retract: ["write_summary"] });
    }, ctx);
    expect((await stored()).modelTools).toEqual({ add: ["roll_up"] });
  });
});
