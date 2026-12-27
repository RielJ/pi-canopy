import { describe, expect, it } from "vitest";
import { isHeavyCommand } from "../heavy-commands";

describe("isHeavyCommand", () => {
  it.each([
    "just check",
    "just test ./packages/server/test/x.test.ts 2>&1 | tail -30",
    "bun test --parallel ./apps/editor/src",
    "git status --short; (bun run typecheck 2>&1 || true) | tail -60",
    "cd packages/server; pnpm exec tsc --noEmit -p .",
    "bun --filter @vantanyx/editor build 2>&1 | tail -8",
    "node bench/canvas/behaviour.mjs",
    "timeout 60 npx vitest run a.test.ts",
    "CI=1 bash -c 'cargo clippy'",
    "if true; then just test; fi",
    "just test > /tmp/all.log 2>&1 &",
  ])("%s", (command) => {
    expect(isHeavyCommand(command)).toBe(true);
  });

  it.each([
    "ls packages/server/test",
    "git check-ignore apps/editor/dist",
    "cat bench/controls/harness.mjs | head -40",
    "rg -n 'just test' docs",
    "npm install vitest",
    "bun add -d playwright",
    "cat > notes.md <<'EOF'\njust test\nEOF",
    "just dev",
    "node packages/server/src/main.ts",
  ])("not: %s", (command) => {
    expect(isHeavyCommand(command)).toBe(false);
  });
});
