import { describe, expect, it } from "vitest";
import { commandLabel, isReadOnlyCommand } from "../shell-read";

describe("isReadOnlyCommand", () => {
  it.each([
    "cat src/a.ts",
    'cd packages/server/src/features && grep -n "subscribe\\|kind:" threads/views/projection.ts',
    "cd packages/server/src/features/runs && wc -l queued-build.test.ts archive-runs.test.ts",
    "cd packages/server && cat a.test.ts; sed -n 1,80p queued-build.ts",
    "rg -n 'foo|bar' src | head -20",
    "ls -la && pwd",
    "find . -name '*.ts' -not -path './node_modules/*'",
    "git log --oneline -5 && git status --short",
    "git -C repo diff HEAD~1 -- src",
    "git --no-pager show HEAD:src/a.ts",
    "sed -n 1,40p a.ts 2>/dev/null",
    "grep -rn TODO src 2>&1 | head",
    "fd -e ts . src",
    "# look\ncat a.ts\nwc -l b.ts",
  ])("reads only: %s", (command) => {
    expect(isReadOnlyCommand(command)).toBe(true);
  });

  it.each([
    "cat a > b",
    "echo hi >> notes.md",
    "sed -i '' 's/a/b/' a.ts",
    "sed --in-place 's/a/b/' a.ts",
    "find . -name '*.tmp' -delete",
    "find . -exec rm {} \\;",
    "git commit -m wip",
    "git branch feature",
    "git checkout main",
    "pnpm test",
    "rm -rf dist",
    "cd x && python3 - <<'EOF'\np='scheduler.ts'\nEOF",
    "cat $(echo a.ts)",
    "cat a.ts | tee b.ts",
    "",
  ])("changes something or is unknown: %s", (command) => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });
});

describe("commandLabel", () => {
  it("drops leading cd steps and folds whitespace", () => {
    expect(commandLabel("cd packages/web && pnpm vitest run chat-list")).toBe(
      "pnpm vitest run chat-list",
    );
    expect(commandLabel("cd '/a b/c'; cd d &&  git   status")).toBe("git status");
    expect(commandLabel("cat a.ts\n  wc -l b.ts")).toBe("cat a.ts wc -l b.ts");
  });

  it("keeps a lone cd as it is", () => {
    expect(commandLabel("cd packages/web")).toBe("cd packages/web");
  });
});
