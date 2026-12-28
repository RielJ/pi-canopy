import { describe, expect, it } from "vitest";
import { loadOf, waitsForSession } from "../heavy-commands";

describe("waitsForSession", () => {
  it.each([
    "canopy wait 2c60f5db",
    "just test && canopy send abc 'Tests pass.' --wait | tail -5",
    "canopy --json wait abc --timeout 60",
    "X=1 bash -c 'bash scripts/canopy-cli.sh send abc hi --wait'",
  ])("yes: %s", (command) => {
    expect(waitsForSession(command)).toBe(true);
  });

  it.each([
    "canopy send abc 'wait for me'",
    "canopy read abc; just test --wait",
    "echo canopy wait abc",
  ])("no: %s", (command) => {
    expect(waitsForSession(command)).toBe(false);
  });
});

describe("loadOf", () => {
  it.each([
    "just check",
    "just test 2>&1 | tail -30",
    "bun test --parallel ./apps/editor/src",
    "(time just test) > out.txt 2>&1; echo done",
    "just typecheck && just test",
    "cd packages/server && npx vitest run",
    "just test > /tmp/all.log 2>&1 &",
    "if true; then just test; fi",
    "perl -e 'alarm 420; exec @ARGV' bun --bun vitest run --project core",
    "perl -e 'alarm shift; exec @ARGV' 60 just test",
    'half() { n=$1; shift; perl -e "alarm 9; exec @ARGV" bun --bun vitest run "$@" >o; }; half core & wait',
    "gtimeout -k 5 60 bun --bun vitest run",
    "caffeinate -i just test",
  ])("full: %s", (command) => {
    expect(loadOf(command)).toBe("full");
  });

  it.each([
    "just test ./packages/server/test/x.test.ts 2>&1 | tail -30",
    "git status --short; (bun run typecheck 2>&1 || true) | tail -60",
    "cd packages/server; pnpm exec tsc --noEmit -p .",
    "bun check --no-script -p packages/server/tsconfig.test.json 2>&1 | tail -30",
    "bun --filter @vantanyx/editor build 2>&1 | tail -8",
    "node bench/canvas/behaviour.mjs",
    "timeout 60 npx vitest run a.test.ts",
    "CI=1 bash -c 'cargo clippy'",
    "just lint",
    "for s in typecheck lint; do (just $s >$O/$s.log 2>&1) & done; wait",
    '.agents/skills/verify-pi-canopy/scripts/journey.sh "$RUN" core',
    "bash scripts/run-tests.sh",
  ])("part: %s", (command) => {
    expect(loadOf(command)).toBe("part");
  });

  it.each([
    "CANOPY_QUIET=1 node bench/drag.mjs",
    "cd apps/editor && CANOPY_QUIET=1 ./time.sh | tee out.txt",
    "just build; T=1 CANOPY_QUIET=1 bash -c 'just test'",
  ])("quiet: %s", (command) => {
    expect(loadOf(command)).toBe("quiet");
  });

  it.each([
    "ls packages/server/test",
    "git check-ignore apps/editor/dist",
    "cat bench/controls/harness.mjs | head -40",
    "rg -n 'just test' docs",
    "rg CANOPY_QUIET=1 docs",
    "npm install vitest",
    "bun add -d playwright",
    "cat > notes.md <<'EOF'\njust test\nEOF",
    "just dev",
    "scripts/journey.sh --list",
    "perl -e 'alarm 5; exec @ARGV' curl -s localhost",
    "perl -0pi -e 's/just test/x/' notes.md",
    "node packages/server/src/main.ts",
  ])("not heavy: %s", (command) => {
    expect(loadOf(command)).toBeUndefined();
  });
});
