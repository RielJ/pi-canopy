import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NodePolicy } from "@/features/protocol/messages";
import { checkToolCall, toolArguments } from "../node-guard";

const base = mkdtempSync(join(tmpdir(), "canopy-guard-"));
const root = join(base, "worktree");
const outside = join(base, "elsewhere");
const docs = join(base, "docs");
mkdirSync(join(root, ".git"), { recursive: true });
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(base, "worktree..sibling"), { recursive: true });
mkdirSync(outside, { recursive: true });
mkdirSync(docs, { recursive: true });
symlinkSync(outside, join(root, "escape"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const policy = (extra: Partial<NodePolicy> = {}): NodePolicy =>
  NodePolicy.parse({ root, writes: true, ...extra });

const check = (toolName: string, input: unknown, extra: Partial<NodePolicy> = {}) =>
  checkToolCall({ policy: policy(extra), cwd: root, toolName, input });

describe("toolArguments", () => {
  it("finds paths and commands at any depth, by key", () => {
    expect(
      toolArguments({
        files: [{ path: "a.ts", edits: [{ oldText: "path", newText: "x" }] }, { path: "b.ts" }],
        paths: ["c", "d"],
        command: "ls",
        pattern: "*.ts",
      }),
    ).toEqual({ paths: ["a.ts", "b.ts", "c", "d"], commands: ["ls"] });
  });
});

describe("checkToolCall", () => {
  it("refuses a hidden tool whatever its arguments", async () => {
    expect(await check("subagent", { task: "x" }, { hiddenTools: ["subagent"] })).toEqual({
      kind: "blocked",
      reason: "subagent is not available to this node",
    });
    expect(await check("subagent", { task: "x" })).toEqual({ kind: "allowed" });
  });

  it("allows a write inside the worktree", async () => {
    expect(await check("write", { path: "src/a.ts", content: "x" })).toEqual({ kind: "allowed" });
  });

  it("asks for edit_many when any file is outside the worktree", async () => {
    const decision = await check("edit_many", {
      files: [
        { path: "src/a.ts", edits: [] },
        { path: join(outside, "b.ts"), edits: [] },
      ],
    });
    expect(decision.kind).toBe("ask");
  });

  it("asks for service started in a folder outside the worktree", async () => {
    expect((await check("service", { action: "start", command: "x", cwd: outside })).kind).toBe(
      "ask",
    );
  });

  it("follows a symlink that leads out of the worktree", async () => {
    expect((await check("write", { path: "escape/new/file.ts", content: "" })).kind).toBe("ask");
  });

  it("treats a sibling whose name starts with the worktree's as outside", async () => {
    expect((await check("write", { path: "../worktree..sibling/x", content: "" })).kind).toBe(
      "ask",
    );
  });

  it("refuses the worktree's .git", async () => {
    expect((await check("edit", { path: ".git/config" })).kind).toBe("blocked");
  });

  it("refuses every write for a node that only reads", async () => {
    expect((await check("write", { path: "src/a.ts" }, { writes: false })).kind).toBe("blocked");
    const gate = { writes: false, writeRefusal: "Call `propose_build` first." };
    expect(await check("bash", { command: "rm src/a.ts" }, gate)).toEqual({
      kind: "blocked",
      reason: "this node only reads; rm would change files. Call `propose_build` first.",
    });
    expect((await check("bash", { command: "ls src" }, gate)).kind).toBe("allowed");
  });

  it.each(["hand_over", "reply"])(
    "lets a node that only reads send files with %s",
    async (name) => {
      const send = (file: string) => check(name, { text: "x", files: [file] }, { writes: false });
      expect((await send("src/a.ts")).kind).toBe("allowed");
      expect((await send(join(outside, "x"))).kind).toBe("ask");
    },
  );

  it("lets read tools read granted folders and asks elsewhere", async () => {
    const readable = { readable: [docs] };
    expect((await check("read_ranges", { files: [{ path: docs }] }, readable)).kind).toBe(
      "allowed",
    );
    expect((await check("read", { path: join(outside, "x") }, readable)).kind).toBe("ask");
  });

  it("names the folders a read outside needs, and none for a write", async () => {
    const real = (path: string) => realpathSync(path);
    const files = [
      { path: join(outside, "a.md") },
      { path: join(outside, "b.md") },
      { path: docs },
    ];
    expect(await check("read_ranges", { files })).toMatchObject({
      kind: "ask",
      readFolders: [real(outside), real(docs)],
    });
    expect(await check("write", { path: join(outside, "a.md") })).not.toHaveProperty("readFolders");
  });

  it("never offers the home folder: a file in it stands alone", async () => {
    const home = realpathSync(homedir());
    expect(await check("read", { path: "~/canopy-no-such-file" })).toMatchObject({
      readFolders: [join(home, "canopy-no-such-file")],
    });
    for (const path of ["~", "/"]) {
      const asked = await check("ls", { path }, { readTools: ["ls"] });
      expect(asked.kind).toBe("ask");
      expect(asked).not.toHaveProperty("readFolders");
    }
  });

  it("resolves @ and file:// paths the way pi does", async () => {
    expect((await check("write", { path: `@${outside}/x` })).kind).toBe("ask");
    expect((await check("write", { path: `file://${outside}/x` })).kind).toBe("ask");
  });

  it("applies the first command rule that matches", async () => {
    const commands = [
      { pattern: "^git push", action: "block" as const, reason: "no pushes from a node" },
      { pattern: "rm -rf", action: "ask" as const, reason: "deletes files" },
    ];
    expect(await check("bash", { command: "git push origin" }, { commands })).toEqual({
      kind: "blocked",
      reason: "no pushes from a node",
    });
    expect((await check("bash", { command: "rm -rf build" }, { commands })).kind).toBe("ask");
    expect((await check("bash", { command: "ls" }, { commands })).kind).toBe("allowed");
  });

  it("runs commands through the git guard when the policy sets git", async () => {
    const git = { baseBranch: "main", nodeBranch: "canopy/t1-api" };
    const pushed = await check("bash", { command: "cd x && env git push origin" }, { git });
    expect(pushed.kind).toBe("blocked");
    expect((await check("bash", { command: "git switch main" }, { git })).kind).toBe("blocked");
    expect((await check("bash", { command: "git remote add x y" }, { git })).kind).toBe("ask");
    expect((await check("bash", { command: "git commit -m x" }, { git })).kind).toBe("allowed");
    // Without git rules a push is the policy's business only.
    expect((await check("bash", { command: "git push" })).kind).toBe("allowed");
  });

  it("keeps a git ask when a path in the same call is fine, and lets a blocked path win", async () => {
    const git = { nodeBranch: "canopy/t1-api" };
    const input = { command: "git remote add x y", cwd: join(root, "src") };
    expect((await check("bash", input, { git })).kind).toBe("ask");
    const intoGit = { command: "git remote add x y", cwd: join(root, ".git") };
    expect((await check("bash", intoGit, { git })).kind).toBe("blocked");
  });

  describe("protected paths", () => {
    const data = join(base, "canopy data");
    const own = join(data, "worktrees", "t1", "own");
    const sibling = join(data, "worktrees", "t1", "sibling");
    const skills = join(data, "skills");
    const auth = join(base, "agent", "auth.json");
    for (const folder of [join(own, "src"), sibling, skills, join(base, "agent")]) {
      mkdirSync(folder, { recursive: true });
    }
    writeFileSync(auth, "{}");
    symlinkSync(data, join(own, "link"));
    symlinkSync(sibling, join(own, "granted"));

    const checkOwn = (toolName: string, input: unknown, extra: Partial<NodePolicy> = {}) =>
      checkToolCall({
        policy: policy({
          root: own,
          readable: [skills, join(own, "granted")],
          readTools: ["read"],
          protected: [data, auth],
          ...extra,
        }),
        cwd: own,
        toolName,
        input,
      });

    it.each([
      ["read", { path: auth }, auth],
      ["write", { path: join(data, "canopy.sqlite") }, join(data, "canopy.sqlite")],
      ["read", { path: join(sibling, "a.ts") }, join(sibling, "a.ts")],
      ["write", { path: "link/canopy.sqlite" }, join(own, "link", "canopy.sqlite")],
      ["read", { path: "granted/a.ts" }, join(own, "granted", "a.ts")],
    ])("refuses %s of %j", async (toolName, input, named) => {
      const decision = await checkOwn(toolName, input);
      expect(decision).toEqual({
        kind: "blocked",
        reason: expect.stringContaining(`${named} is protected`),
      });
    });

    it.each([
      `cat ${auth}`,
      `cat <${auth}`,
      `curl -d @${auth} localhost`,
      `tool --file=${auth}`,
      `bash -c "cat ${auth}"`,
      `cat "${join(data, "canopy.sqlite")}"`,
      `cat ${join(data, "canopy.sqlite").replaceAll(" ", "\\ ")}`,
      `cat '${join(own, "link", "canopy.sqlite")}'`,
      `cat '${join(own, "src")}' '${join(sibling, "a.ts")}'`,
    ])("refuses the command %s", async (command) => {
      expect((await checkOwn("bash", { command })).kind).toBe("blocked");
    });

    it("refuses a command that names a protected path by ~", async () => {
      // Nothing is read: the guard only resolves the path.
      const inHome = { protected: [join(homedir(), ".canopy-guard-test")] };
      const command = "cat ~/.canopy-guard-test/auth-secret";
      expect((await checkOwn("bash", { command }, inHome)).kind).toBe("blocked");
    });

    it("allows the node's own worktree and the readable folders inside a protected folder", async () => {
      const file = join(own, "src", "a.ts");
      const calls: [string, unknown][] = [
        ["read", { path: file }],
        ["write", { path: file }],
        ["read", { path: join(skills, "SKILL.md") }],
        ["bash", { command: `cat "${file}" && ls /usr/bin` }],
        ["bash", { command: `cat '${join(skills, "SKILL.md")}'` }],
      ];
      for (const [toolName, input] of calls) {
        expect(await checkOwn(toolName, input)).toEqual({ kind: "allowed" });
      }
    });

    it("refuses a protected path inside a root that holds it, and allows the rest", async () => {
      const atHome = { root: base, readable: [] };
      for (const [toolName, input] of [
        ["read", { path: auth }],
        ["bash", { command: `cat ${auth}` }],
        ["write", { path: join(data, "canopy.sqlite") }],
      ] as const) {
        expect((await checkOwn(toolName, input, atHome)).kind).toBe("blocked");
      }
      expect(await checkOwn("read", { path: join(docs, "a.md") }, atHome)).toEqual({
        kind: "allowed",
      });
    });

    it("still asks for a path outside that is not protected", async () => {
      expect((await checkOwn("write", { path: join(outside, "x") })).kind).toBe("ask");
    });
  });

  describe("temp folders, for a server that sends the node's own folders", () => {
    // Not under a temp folder, as a real worktree. `node_modules` is ignored.
    const cache = join(import.meta.dirname, "../../../../node_modules/.canopy-guard-test");
    mkdirSync(cache, { recursive: true });
    const place = realpathSync(mkdtempSync(join(cache, "run-")));
    const worktree = join(place, "worktree");
    const elsewhere = join(place, "elsewhere");
    mkdirSync(join(worktree, "src"), { recursive: true });
    mkdirSync(elsewhere);
    execFileSync("git", ["init", "--quiet"], { cwd: worktree });
    const scratch = join(worktree, ".pi/canopy", "tmp");
    symlinkSync(elsewhere, join(outside, "leaves-temp"));
    afterAll(() => rmSync(cache, { recursive: true, force: true }));

    const checkIn = (toolName: string, input: unknown, extra: Partial<NodePolicy> = {}) =>
      checkToolCall({
        policy: policy({
          root: worktree,
          folders: { scratch: { checkout: worktree } },
          ...extra,
        }),
        cwd: worktree,
        toolName,
        input,
      });
    const pointer = { kind: "blocked", reason: expect.stringContaining(`go in ${scratch},`) };

    it.each([
      ["write", { path: "/tmp/x.sh", content: "" }],
      ["write", { path: join(outside, "new", "x.sh"), content: "" }],
      ["edit_many", { files: [{ path: "src/a.ts" }, { path: "/var/tmp/x" }] }],
      ["service", { action: "start", command: "x", cwd: outside }],
    ])("refuses %s of %j and names the scratch folder, which works", async (toolName, input) => {
      rmSync(join(worktree, ".pi/canopy"), { recursive: true, force: true });
      expect(await checkIn(toolName, input)).toEqual(pointer);
      const retry = join(scratch, "x.sh");
      expect(await checkIn("write", { path: retry })).toEqual({ kind: "allowed" });
      writeFileSync(retry, "x");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: worktree });
      expect(status.toString()).toBe("");
    });

    it("refuses a node that only reads as before, without naming a folder", async () => {
      const reads = { writes: false, writeRefusal: "Call `start_editing` first", folders: {} };
      expect(await checkIn("write", { path: join(outside, "x") }, reads)).toEqual({
        kind: "blocked",
        reason:
          `this node only reads; ${realpathSync(outside)}/x would be written. ` +
          "Call `start_editing` first",
      });
    });

    it("lets every node read there", async () => {
      const path = join(outside, "pi-bash-1.log");
      for (const extra of [{}, { writes: false, folders: {} }]) {
        expect(await checkIn("read", { path }, extra)).toEqual({ kind: "allowed" });
        expect(await checkIn("read", { path: "/tmp/x" }, extra)).toEqual({ kind: "allowed" });
        expect(await checkIn("ls", { path: "/tmp" }, extra)).toEqual({ kind: "allowed" });
      }
    });

    it("asks for a link that leaves the temp folder", async () => {
      const path = join(outside, "leaves-temp", "x");
      for (const toolName of ["read", "write"]) {
        expect(await checkIn(toolName, { path })).toMatchObject({
          kind: "ask",
          reason: expect.stringContaining(join(elsewhere, "x")),
        });
      }
    });

    it("refuses a protected path in a temp folder first", async () => {
      const extra = { protected: [docs] };
      for (const toolName of ["read", "write"]) {
        expect(await checkIn(toolName, { path: join(docs, "x") }, extra)).toEqual({
          kind: "blocked",
          reason: expect.stringContaining("is protected"),
        });
      }
    });

    it("allows writes in a root that is in a temp folder itself", async () => {
      const extra = { root, folders: { scratch: { checkout: root } } };
      expect(await checkIn("write", { path: join(root, "src/a.ts") }, extra)).toEqual({
        kind: "allowed",
      });
    });

    it("checks every path of a call", async () => {
      const temp = { path: join(outside, "x") };
      const other = { path: join(elsewhere, "x") };
      const auth = { path: join(docs, "auth") };
      expect(await checkIn("read_ranges", { files: [temp, other] })).toEqual({
        kind: "ask",
        reason: expect.stringContaining(other.path),
        readFolders: [elsewhere],
      });
      const files = [temp, other, auth];
      expect((await checkIn("read_ranges", { files }, { protected: [docs] })).kind).toBe("blocked");
      expect(await checkIn("edit_many", { files: [other, temp] })).toEqual(pointer);
      expect((await checkIn("edit_many", { files: [temp, { path: ".git/x" }] })).kind).toBe(
        "blocked",
      );
    });

    it("asks elsewhere as before", async () => {
      const path = join(elsewhere, "x");
      expect((await checkIn("read", { path })).kind).toBe("ask");
      expect((await checkIn("write", { path })).kind).toBe("ask");
    });

    it("does not open a TMPDIR that is the home folder", async () => {
      vi.stubEnv("TMPDIR", homedir());
      try {
        const path = join(homedir(), "canopy-no-such-file");
        expect((await checkIn("read", { path })).kind).toBe("ask");
        expect((await checkIn("write", { path })).kind).toBe("ask");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("asks when the scratch folder cannot be used", async () => {
      rmSync(join(worktree, ".pi/canopy"), { recursive: true, force: true });
      writeFileSync(join(worktree, ".pi/canopy"), "mine");
      expect((await checkIn("write", { path: "/tmp/x" })).kind).toBe("ask");
      rmSync(join(worktree, ".pi/canopy"));
    });

    it("asks in temp folders as before for a server that sends no folders", async () => {
      const before = { folders: undefined };
      expect((await checkIn("read", { path: "/tmp/x" }, before)).kind).toBe("ask");
      expect((await checkIn("write", { path: "/tmp/x" }, before)).kind).toBe("ask");
    });
  });

  describe("the shared folder", () => {
    // Not under a temp folder, where every node may read.
    const cache = join(import.meta.dirname, "../../../../node_modules/.canopy-shared-test");
    mkdirSync(cache, { recursive: true });
    const place = realpathSync(mkdtempSync(join(cache, "run-")));
    const project = join(place, "project");
    const worktree = join(place, "worktree");
    const elsewhere = join(place, "elsewhere");
    const all = join(project, ".pi/canopy/shared");
    for (const folder of [project, worktree, elsewhere]) mkdirSync(folder);
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    afterAll(() => rmSync(place, { recursive: true, force: true }));
    beforeEach(() => rmSync(join(project, ".pi"), { recursive: true, force: true }));

    const checkIn = (toolName: string, path: string, extra: Partial<NodePolicy> = {}) =>
      checkToolCall({
        policy: policy({
          root: worktree,
          folders: {
            scratch: { checkout: worktree },
            shared: { checkout: project, name: "mine" },
          },
          ...extra,
        }),
        cwd: worktree,
        toolName,
        input: { path },
      });
    const reads = { writes: false, folders: { shared: { checkout: project, name: "mine" } } };

    it("takes writes in the own tree's folder, which git does not see", async () => {
      const path = join(all, "mine/new/x.sh");
      expect(await checkIn("write", path)).toEqual({ kind: "allowed" });
      writeFileSync(join(all, "mine/x.sh"), "x");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: project });
      expect(status.toString()).toBe("");
    });

    it("takes reads anywhere in the project folder, and writes to its code and notes", async () => {
      for (const path of [join(project, "src/a.ts"), join(project, ".pi/settings.json"), project]) {
        expect({ path, kind: (await checkIn("read", path)).kind }).toEqual({
          path,
          kind: "allowed",
        });
        expect((await checkIn("read", path, reads)).kind).toBe("allowed");
      }
      for (const name of [".pi/overlap/new/a.spec.md", "src/a.ts", ".gitignore"]) {
        const path = join(project, name);
        expect({ path, ...(await checkIn("write", path)) }).toEqual({ path, kind: "allowed" });
        expect((await checkIn("write", path, reads)).kind).toBe("blocked");
      }
    });

    it("asks for a write to git's folder, to what pi loads, and to another checkout", async () => {
      const other = join(project, ".pi/git-worktrees/other");
      mkdirSync(join(other, "src"), { recursive: true });
      writeFileSync(join(other, ".git"), "gitdir: x");
      mkdirSync(join(project, ".pi/overlap"));
      symlinkSync(elsewhere, join(project, ".pi/overlap/link"));
      for (const path of [
        project,
        join(project, ".git/hooks/pre-commit"),
        join(project, ".pi"),
        join(project, ".pi/settings.json"),
        join(project, ".pi/check.json"),
        join(project, ".pi/extensions/a.ts"),
        // The disk of a Mac takes it for `extensions`.
        join(project, ".pi/Extensions/a.ts"),
        join(project, ".pi/skills/a/SKILL.md"),
        join(project, ".pi/canopy/tmp/other/x"),
        join(other, "src/a.ts"),
        join(project, ".pi/overlap/link/x"),
        join(project, "src/../.pi/settings.json"),
        join(project, "packages/a/.pi/settings.json"),
      ]) {
        expect({ path, kind: (await checkIn("write", path)).kind }).toEqual({ path, kind: "ask" });
      }
    });

    it("opens nothing in a project folder that holds the home folder", async () => {
      const extra = { folders: { shared: { checkout: homedir(), name: "mine" } } };
      const path = join(homedir(), ".pi/overlap-test/x");
      expect((await checkIn("read", path, extra)).kind).toBe("ask");
      expect((await checkIn("write", path, extra)).kind).toBe("ask");
    });

    it("asks for a write to the shared files of other trees", async () => {
      mkdirSync(join(all, "mine"), { recursive: true });
      symlinkSync(elsewhere, join(all, "mine/link"));
      for (const path of [
        join(all, "other/x"),
        join(all, "mine-too/x"),
        join(all, ".gitignore"),
        all,
        `${all}/mine/../../x`,
        join(all, "mine/link/x"),
      ]) {
        expect({ path, kind: (await checkIn("write", path)).kind }).toEqual({ path, kind: "ask" });
      }
      expect((await checkIn("read", join(all, "mine/link/x"))).kind).toBe("ask");
    });

    it("asks for another tree's folder in a session that works in the project folder", async () => {
      const extra = { root: project };
      expect((await checkIn("write", join(all, "other/x"), extra)).kind).toBe("ask");
      expect((await checkIn("write", join(all, "mine/x"), extra)).kind).toBe("allowed");
      expect((await checkIn("write", join(project, "a.ts"), extra)).kind).toBe("allowed");
    });

    it("lets every node read every tree's files, and a node that only reads write none", async () => {
      for (const path of [all, join(all, "mine/x"), join(all, "other/x")]) {
        expect((await checkIn("read", path)).kind).toBe("allowed");
        expect((await checkIn("read", path, reads)).kind).toBe("allowed");
        expect((await checkIn("write", path, reads)).kind).toBe("blocked");
      }
      expect(existsSync(all)).toBe(false);
    });

    it("refuses a protected path there first", async () => {
      const extra = { protected: [join(all, "mine/keys")] };
      for (const toolName of ["read", "write"]) {
        expect((await checkIn(toolName, join(all, "mine/keys/a"), extra)).kind).toBe("blocked");
      }
    });

    it.each([".pi", ".pi/canopy", ".pi/canopy/shared", ".pi/canopy/shared/mine"])(
      "opens nothing through %s when it is a link",
      async (link) => {
        mkdirSync(join(elsewhere, "shared/mine"), { recursive: true });
        mkdirSync(dirname(join(project, link)), { recursive: true });
        symlinkSync(elsewhere, join(project, link));
        for (const toolName of ["read", "write"]) {
          expect((await checkIn(toolName, join(all, "mine/x"))).kind).toBe("ask");
        }
        expect(existsSync(join(elsewhere, ".gitignore"))).toBe(false);
      },
    );

    it("asks as before for a server that sends no shared folder", async () => {
      const before = { folders: { scratch: { checkout: worktree } } };
      expect((await checkIn("read", join(all, "mine/x"), before)).kind).toBe("ask");
      expect((await checkIn("write", join(all, "mine/x"), before)).kind).toBe("ask");
    });
  });

  it("rejects a policy whose command pattern is not a regex", () => {
    expect(
      NodePolicy.safeParse({
        root,
        writes: true,
        commands: [{ pattern: "(", action: "block", reason: "x" }],
      }).success,
    ).toBe(false);
  });
});
