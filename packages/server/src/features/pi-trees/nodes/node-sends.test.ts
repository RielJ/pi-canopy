import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOutbox } from "@/features/engine/outbox/outbox";
import {
  type MemoryNodeEngine,
  memoryNodeEngine,
} from "@/features/engine/ports/testing/memory-ports";
import type { PiNodeSends } from "@/features/runs/messaging/pi-node-sends";
import { createDocsRepo } from "@/features/store/docs-repo";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { childKey, PiChildDocs } from "../children/children";
import { newPiNodeId } from "../ids";
import { TreeRows } from "../tree-rows";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { launchPiTree } from "./launch";
import { createPiNodeSends, userSendRequestId } from "./node-sends";

let store: Store;
let rows: TreeRows;
let engine: MemoryNodeEngine;
let sends: PiNodeSends;
let headId: string;
let treeId: number;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  engine = memoryNodeEngine();
  const launched = launchPiTree({
    rows,
    docs: createDocsRepo({ db: store.db, now: () => 1 }),
    launch: { projectId: "p1", title: "Chat", cwd: "/tmp", role: "plain_root" },
  });
  headId = launched.head.id;
  treeId = launched.tree.id;
  sends = createPiNodeSends({
    store,
    rows,
    reader: sqliteTreeStore({ store, rows, now: () => 1 }),
    engine,
    now: () => 7,
  });
});

afterEach(() => store.close());

const pending = () =>
  createOutbox({ store, now: () => 1 })
    .pending()
    .map((row) => row.delivery);

describe("createPiNodeSends", () => {
  it("queues the message as one prompt, and a replay queues nothing", async () => {
    const input = { requestId: "r1", text: "hello", whenBusy: "followUp" as const };
    expect(await sends.send(headId, input)).toEqual({ kind: "accepted" });
    expect(await sends.send(headId, input)).toEqual({ kind: "accepted" });
    expect(pending()).toEqual([
      {
        nodeId: headId,
        requestId: userSendRequestId("r1"),
        kind: "prompt",
        text: "hello",
        whenBusy: "followUp",
      },
    ]);
  });

  it("refuses an unknown node, a closed tree and a dropped node", async () => {
    const input = { requestId: "r1", text: "hi", whenBusy: "steer" as const };
    expect(await sends.send(newPiNodeId(), input)).toEqual({ kind: "not_found" });

    store.transaction((tx) => rows.setArchived(tx, treeId, true));
    expect(await sends.send(headId, input)).toMatchObject({ kind: "conflict" });
    store.transaction((tx) => rows.setArchived(tx, treeId, false));

    await sqliteTreeStore({ store, rows, now: () => 1 }).transact((tx) =>
      tx.put(PiChildDocs, childKey(headId, headId), {
        parentId: headId,
        title: "x",
        brief: "x",
        dependsOn: [],
        state: "dropped",
        order: 0,
      }),
    );
    expect(await sends.send(headId, input)).toMatchObject({ kind: "conflict" });
    expect(pending()).toEqual([]);
  });

  it("aborts the node's turn", async () => {
    engine.setState(headId, "running");
    expect(await sends.abort(headId)).toEqual({ kind: "accepted" });
    expect(engine.aborted).toEqual([headId]);
    expect(await sends.abort(newPiNodeId())).toEqual({ kind: "not_found" });
  });
});
