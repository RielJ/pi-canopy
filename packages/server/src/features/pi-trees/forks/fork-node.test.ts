import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDocsRepo } from "@/features/store/docs-repo";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import type { PiForks } from "@/features/threads/forks/pi-forks";
import { launchPiTree } from "../nodes/launch";
import { TreeRows } from "../tree-rows";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { createPiForks, forkRole } from "./fork-node";

let dir: string;
let store: Store;
let rows: TreeRows;
let forks: PiForks;
let opened: string[];
let headId: string;
let file: string;

/** A pi session file: a header, then entries `a`, `b`, `c` in that order. */
function sessionFile(): string {
  const path = join(dir, "head.jsonl");
  const lines = [
    { type: "session", version: 3, id: "s1", timestamp: "t", cwd: "/repo" },
    ...["a", "b", "c"].map((id, index) => ({
      type: "message",
      id,
      parentId: index === 0 ? null : ["a", "b", "c"][index - 1],
      timestamp: "t",
      message: { role: "user", content: id, timestamp: 1 },
    })),
  ];
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return path;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fork-node-"));
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  const launched = launchPiTree({
    rows,
    docs: createDocsRepo({ db: store.db, now: () => 1 }),
    launch: { projectId: "p1", title: "Chat", cwd: "/repo", role: "feature_head" },
  });
  headId = launched.head.id;
  file = sessionFile();
  opened = [];
  forks = createPiForks({
    rows,
    reader: sqliteTreeStore({ store, rows, now: () => 1 }),
    open: async (nodeId) => {
      opened.push(nodeId);
    },
    log: pino({ level: "silent" }),
  });
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("createPiForks", () => {
  it("adds a node below the source that forks at the anchor's entry, and opens it", async () => {
    rows.setSession(headId, { sessionFile: file, hostId: "h1" });

    const result = await forks.fork({
      parentId: headId,
      requestId: "r1",
      title: "Try B",
      anchorEntryId: "1",
    });

    expect(result.kind).toBe("created");
    const id = result.kind === "created" ? result.threadId : "";
    expect(rows.node(id)).toMatchObject({
      parentId: headId,
      role: "feature_build",
      title: "Try B",
      fork: { from: file, leaf: "b" },
      requestId: "r1",
      sessionFile: undefined,
    });
    expect(opened).toEqual([id]);
  });

  it("forks at the newest entry without an anchor, and a retried request adds nothing", async () => {
    rows.setSession(headId, { sessionFile: file, hostId: "h1" });
    const input = { parentId: headId, requestId: "r1", title: "Again", mode: "discuss" as const };

    const first = await forks.fork(input);
    const again = await forks.fork(input);

    const id = first.kind === "created" ? first.threadId : "";
    expect(again).toEqual({ kind: "existing", threadId: id });
    expect(rows.node(id)).toMatchObject({ role: "plain_discuss", fork: { leaf: "c" } });
    expect(opened).toEqual([id]);
  });

  it("refuses an anchor the source does not have, and a node that never spoke", async () => {
    expect(
      await forks.fork({ parentId: headId, requestId: "r0", title: "X", anchorEntryId: "1" }),
    ).toMatchObject({ kind: "conflict" });

    rows.setSession(headId, { sessionFile: file, hostId: "h1" });
    for (const anchorEntryId of ["3", "-1", "b"]) {
      expect(
        await forks.fork({ parentId: headId, requestId: anchorEntryId, title: "X", anchorEntryId }),
      ).toMatchObject({ kind: "bad_request" });
    }
    expect(await forks.fork({ parentId: "pt_nope", requestId: "r9", title: "X" })).toMatchObject({
      kind: "not_found",
    });
    expect(opened).toEqual([]);
  });
});

describe("forkRole", () => {
  it("keeps a build or discuss role, and moves a root's fork to a child role", () => {
    expect(forkRole("feature_head", "feature_head")).toBe("feature_build");
    expect(forkRole("plain_root", "plain_root")).toBe("plain_build");
    expect(forkRole("improve_head", "improve_head")).toBe("plain_discuss");
    expect(forkRole("sub_head", "feature_head")).toBe("sub_head");
    expect(forkRole("feature_build", "feature_head", "discuss")).toBe("plain_discuss");
    expect(forkRole("plain_discuss", "plain_root", "build")).toBe("plain_build");
  });
});
