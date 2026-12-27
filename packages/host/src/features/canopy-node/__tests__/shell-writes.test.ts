import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { shellWrite } from "../shell-writes";

describe("shellWrite", () => {
  it.each([
    ["echo hi > src/a.ts", "a redirect to src/a.ts"],
    ["cat a >> b.txt", "a redirect to b.txt"],
    ["ls\nrm -rf dist", "rm"],
    ["cd src && mv a.ts b.ts", "mv"],
    ["cp /tmp/a.ts src/a.ts", "cp"],
    ["cat x | tee out.log", "tee"],
    ["sed -i '' 's/a/b/' a.ts", "sed -i"],
    ["perl -pi -e 's/a/b/' a.ts", "perl -i"],
    ["find . -name '*.log' -delete", "find -delete"],
    ["find . -name '*.log' -exec rm {} +", "rm"],
    ["git ls-files | xargs -n 1 rm", "rm"],
    ["FOO=1 sudo touch a", "touch"],
    ["bash -lc 'rm a'", "rm"],
    ["git -C packages/web commit -m x", "git commit"],
    ["git stash", "git stash"],
    ["bun add zod", "bun add"],
    ["cat <<'EOF' > a.ts\nconst a = 1;\nEOF", "a redirect to a.ts"],
  ])("finds the change in %j", (command, change) => {
    expect(shellWrite(command)).toBe(change);
  });

  it.each([
    "ls -la src",
    "rg -n 'a > b' src 2>/dev/null | head",
    "bun test 2>&1 | tail -5",
    "echo x > /tmp/x.log",
    "rm -rf /tmp/scratch",
    "cp src/a.ts /tmp/a.ts",
    "git status && git log --oneline | head",
    "git stash list",
    "sed -n 1,20p a.ts",
    "node -e '\nif (1 > 0) console.log(1)\n'",
    "python3 - <<'EOF'\nif a > b: print(a)\nEOF",
    "bun run build",
    "echo rm",
  ])("lets %j run", (command) => {
    expect(shellWrite(command)).toBeUndefined();
  });

  it("does not take a TMPDIR that is the home folder for a temp folder", () => {
    vi.stubEnv("TMPDIR", homedir());
    try {
      expect(shellWrite(`rm ${homedir()}/notes`)).toBe("rm");
      expect(shellWrite("echo x > $TMPDIR/notes")).toBe("a redirect to $TMPDIR/notes");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(shellWrite("echo x > $TMPDIR/notes")).toBeUndefined();
  });

  it("does not take a path that leaves the temp folder for a scratch file", () => {
    expect(shellWrite("echo x > /tmp/../etc/x")).toBe("a redirect to /tmp/../etc/x");
  });
});
