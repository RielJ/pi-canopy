/**
 * Tree-roles §6: `applyAgentFor` is the only writer of a role node's `extensions` and `modelTools`.
 * A `configure` call that sets either field anywhere else would replace the role's selection (Pi
 * Durable: "a given field replaces the stored one"), so a HEAD could lose its tree tools or a fork
 * of a driver keep `launch_plan`. Route the write through `applyAgentFor` in
 * `@/features/runs/agent-for` instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "..");

/**
 * Hidden forks: conversations with no thread row, so they have no role. Each sets an exact tool
 * list once, at creation.
 */
const HIDDEN_FORKS: Readonly<Record<string, string>> = {
  "features/journal/messaging/reply-for.ts": "the reply writer fork",
  "features/threads/forks/side-quest-briefs.ts": "the side-quest brief writer fork",
  "features/threads/forks/split.ts": "the splitter writer fork",
};

const ALLOWED = new Set(["features/runs/agent-for.ts", ...Object.keys(HIDDEN_FORKS)]);

/** `configure(tx, id, { … extensions|modelTools … })`, up to the statement's end. */
const CONFIGURE_WRITE = /\bconfigure\(\s*tx\s*,[^;]*?\b(extensions|modelTools)\b/g;
/** A direct `AgentDoc` draft, which can set the same fields. */
const AGENT_DOC_WRITE = /\btx\.doc\(\s*AgentDoc\b/g;

function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    .filter((path) => !path.split(/[\\/]/).includes("testing"));
}

function offenders(): string[] {
  const found: string[] = [];
  for (const path of sourceFiles()) {
    const name = relative(SRC, join(SRC, path)).split("\\").join("/");
    if (ALLOWED.has(name)) continue;
    const text = readFileSync(join(SRC, path), "utf8");
    for (const pattern of [CONFIGURE_WRITE, AGENT_DOC_WRITE]) {
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index).split("\n").length;
        found.push(`${name}:${line}`);
      }
    }
  }
  return found;
}

describe("agent selection writers", () => {
  it("only applyAgentFor writes extensions or modelTools of a role node", () => {
    expect(
      offenders(),
      "Write a node's extensions and modelTools through applyAgentFor (@/features/runs/agent-for).",
    ).toEqual([]);
  });

  it("catches a direct configure write", () => {
    const sample = "await configure(tx, id, {\n  modelTools: null,\n});";
    expect([...sample.matchAll(CONFIGURE_WRITE)]).toHaveLength(1);
  });
});
