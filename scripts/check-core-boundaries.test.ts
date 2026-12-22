import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findBoundaryViolations, formatViolation } from "./check-core-boundaries";

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repo root whose `packages/core/src` holds `files` (path under `src` → source text). */
function makeRoot(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "core-boundaries-"));
  tempRoots.push(root);
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(root, "packages", "core", "src", file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

function plant(root: string, file: string, text: string): void {
  const full = path.join(root, "packages", "core", "src", file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
}

describe("findBoundaryViolations", () => {
  it("fails on a planted pi-durable and pi-coding-agent import in features/store, then passes once removed (AC-H3)", () => {
    const root = makeRoot({ "features/store/store.ts": `export const store = 1;\n` });
    expect(findBoundaryViolations({ root })).toEqual([]);

    plant(
      root,
      "features/store/durable.ts",
      `import { Harness } from "@earendil-works/pi-durable";\n`,
    );
    plant(
      root,
      "features/store/agent.ts",
      `import { createAgentSession } from "@earendil-works/pi-coding-agent";\n`,
    );
    const violations = findBoundaryViolations({ root });
    expect(violations.map(({ file, rule, specifier }) => ({ file, rule, specifier }))).toEqual([
      {
        file: "packages/core/src/features/store/agent.ts",
        rule: "AR-1",
        specifier: "@earendil-works/pi-coding-agent",
      },
      {
        file: "packages/core/src/features/store/durable.ts",
        rule: "MG-2",
        specifier: "@earendil-works/pi-durable",
      },
    ]);

    rmSync(path.join(root, "packages/core/src/features/store/durable.ts"));
    rmSync(path.join(root, "packages/core/src/features/store/agent.ts"));
    expect(findBoundaryViolations({ root })).toEqual([]);
  });

  it("rejects pi-durable and the server package even where pi internals are allowed (MG-2)", () => {
    const root = makeRoot({
      "app/a.ts": `import x from "@earendil-works/pi-durable";\n`,
      "features/harness/pi/b.ts": `import x from "@earendil-works/pi-durable/sub";\n`,
      "features/terminal/c.ts": `import x from "@pi-canopy/server";\n`,
      "features/store/d.ts": `import x from "../../../../server/src/app/config";\n`,
    });
    expect(findBoundaryViolations({ root }).map((v) => [v.file, v.rule])).toEqual([
      ["packages/core/src/app/a.ts", "MG-2"],
      ["packages/core/src/features/harness/pi/b.ts", "MG-2"],
      ["packages/core/src/features/store/d.ts", "MG-2"],
      ["packages/core/src/features/terminal/c.ts", "MG-2"],
    ]);
  });

  it("allows pi internals in features/harness/pi, features/terminal and app, and nowhere else (AR-1)", () => {
    const root = makeRoot({
      "features/harness/pi/adapter.ts": `import { Host } from "@pi-canopy/host";\nimport a from "@earendil-works/pi-ai";\n`,
      "features/terminal/tab.ts": `import a from "@earendil-works/pi-tui";\n`,
      "app/boot.ts": `import a from "@earendil-works/pi-ai/models";\n`,
      "features/harness/fake/fake.ts": `import { Host } from "@pi-canopy/host";\n`,
      "features/sync/feature.ts": `import a from "@earendil-works/pi-ai";\n`,
    });
    expect(findBoundaryViolations({ root }).map((v) => [v.file, v.rule])).toEqual([
      ["packages/core/src/features/harness/fake/fake.ts", "AR-1"],
      ["packages/core/src/features/sync/feature.ts", "AR-1"],
    ]);
  });

  it("keeps the pi adapter private to itself, terminal and app (AR-1)", () => {
    const root = makeRoot({
      "features/harness/pi/pi-harness.ts": `import { x } from "./hosts/host";\n`,
      "features/harness/fake/fake.ts": `import { x } from "../pi/hosts/host";\n`,
      "features/trees/landing/land.ts": `import { x } from "@/features/harness/pi/keyed-lock";\n`,
      "features/trees/records/r.ts": `import { x } from "@/features/harness/port/result";\n`,
      "app/run-server.ts": `import { x } from "@/features/harness/pi/pi-harness";\n`,
    });
    expect(findBoundaryViolations({ root }).map((v) => [v.file, v.rule])).toEqual([
      ["packages/core/src/features/harness/fake/fake.ts", "AR-1"],
      ["packages/core/src/features/trees/landing/land.ts", "AR-1"],
    ]);
  });

  it("finds dynamic imports, re-exports, side-effect imports and require", () => {
    const root = makeRoot({
      "features/a.ts": [
        `const m = await import("@earendil-works/pi-durable");`,
        `export { x } from "@pi-canopy/server";`,
        `import "@pi-canopy/host";`,
        `const r = require("@earendil-works/pi-ai");`,
      ].join("\n"),
    });
    expect(findBoundaryViolations({ root }).map((v) => [v.line, v.specifier])).toEqual([
      [1, "@earendil-works/pi-durable"],
      [2, "@pi-canopy/server"],
      [3, "@pi-canopy/host"],
      [4, "@earendil-works/pi-ai"],
    ]);
  });

  it("ignores comments, harmless imports and node_modules", () => {
    const root = makeRoot({
      "features/a.ts": [
        `// import x from "@earendil-works/pi-durable";`,
        `/**`,
        ` * Never import "@pi-canopy/server" here.`,
        ` */`,
        `import { z } from "zod";`,
        `import { t } from "@pi-canopy/shared/errors";`,
        `import { u } from "./b";`,
      ].join("\n"),
      "node_modules/pkg/x.ts": `import x from "@earendil-works/pi-durable";\n`,
    });
    expect(findBoundaryViolations({ root })).toEqual([]);
  });

  it("formats a violation with its file, line and rule", () => {
    const root = makeRoot({ "features/a.ts": `\nimport x from "@pi-canopy/server";\n` });
    const [violation] = findBoundaryViolations({ root });
    if (violation === undefined) throw new Error("expected a violation");
    expect(formatViolation(violation)).toBe(
      `error: packages/core/src/features/a.ts:2 imports "@pi-canopy/server" (MG-2): core never imports packages/server`,
    );
  });
});

describe("the script", () => {
  const script = path.join(import.meta.dirname, "check-core-boundaries.ts");

  it("exits 1 on a violation and 0 on a clean tree", () => {
    const root = makeRoot({
      "features/store/s.ts": `import x from "@earendil-works/pi-durable";\n`,
    });
    expect(() => execFileSync("node", [script, root], { stdio: "pipe" })).toThrow(/Command failed/);
    rmSync(path.join(root, "packages/core/src/features/store/s.ts"));
    const out = execFileSync("node", [script, root], { encoding: "utf8" });
    expect(out).toContain("core-boundaries: 0 violation(s)");
  });
});
