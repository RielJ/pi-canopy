/**
 * Phase 4a gate (option1-rewrite.md): which thread and root routes still work only for Durable
 * threads. A pi tree is launched and every route is called on its HEAD. A route that answers 404
 * "No such thread", "No such tree" or "No such route" for a node that exists has no pi path.
 *
 * `KNOWN_GAPS` lists those routes. The test fails when a route not listed has no pi path, and
 * when a listed route gains one, so the list only shrinks. Slice 47 deletes the Durable path once
 * it is empty.
 */
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { bootPiTreeServer, type PiTreeServer } from "./pi-tree-server";

type Probe = {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  /** `{id}` is the HEAD's id. */
  readonly path: string;
  /** `requestId` is added to every body. */
  readonly body?: Record<string, unknown>;
  /** Names the probe when one route is called with several bodies. */
  readonly label?: string;
};

/** Every thread and root route that takes a node id, with a body that passes validation. */
const PROBES: readonly Probe[] = [
  { method: "POST", path: "/threads/{id}/messages", body: { text: "hi" } },
  { method: "POST", path: "/threads/{id}/abort", body: {} },
  { method: "POST", path: "/threads/{id}/side-quest", body: { title: "q" } },
  {
    method: "POST",
    path: "/threads/{id}/branches",
    body: { title: "t", brief: "b", mode: "build" },
  },
  { method: "POST", path: "/threads/{id}/complete", body: {} },
  { method: "POST", path: "/threads/{id}/drop", body: {} },
  { method: "POST", path: "/threads/{id}/split", body: {} },
  { method: "POST", path: "/threads/{id}/reopen", body: {} },
  { method: "PATCH", path: "/threads/{id}", body: { title: "new" }, label: "rename" },
  { method: "PATCH", path: "/threads/{id}", body: { archived: true }, label: "archive" },
  { method: "POST", path: "/threads/{id}/retry", body: {} },
  { method: "POST", path: "/threads/{id}/ask-answer", body: { askId: "a", answer: "x" } },
  { method: "POST", path: "/threads/{id}/gate-rerun", body: {} },
  { method: "GET", path: "/threads/{id}/gate-log" },
  { method: "GET", path: "/threads/{id}/diff" },
  { method: "GET", path: "/threads/{id}/files?path=README.md" },
  { method: "GET", path: "/threads/{id}/entries" },
  { method: "POST", path: "/threads/{id}/tags/accept", body: { tag: "x" } },
  { method: "POST", path: "/threads/{id}/start", body: {} },
  { method: "GET", path: "/threads/{id}/plans" },
  { method: "POST", path: "/threads/{id}/feature-complete", body: {} },
  { method: "GET", path: "/threads/{id}/stats" },
  { method: "GET", path: "/threads/{id}/previews" },
  { method: "GET", path: "/threads/{id}/background-runs" },
  { method: "GET", path: "/roots/{id}/metrics" },
  { method: "POST", path: "/threads/{id}/close-tree", body: { outcome: "abandoned" } },
  { method: "POST", path: "/threads/{id}/reopen-tree", body: {} },
  // Last: it removes the node.
  { method: "DELETE", path: "/threads/{id}" },
];

/** The routes that have no pi path yet, as `nameOf` writes them. Phase 4a shrinks this to none. */
const KNOWN_GAPS = new Set([
  "POST /threads/{id}/side-quest",
  "POST /threads/{id}/branches",
  "POST /threads/{id}/complete",
  "POST /threads/{id}/drop",
  "POST /threads/{id}/split",
  "POST /threads/{id}/reopen",
  "PATCH /threads/{id} rename",
  "PATCH /threads/{id} archive",
  "POST /threads/{id}/retry",
  "POST /threads/{id}/ask-answer",
  "POST /threads/{id}/gate-rerun",
  "GET /threads/{id}/gate-log",
  "GET /threads/{id}/diff",
  "GET /threads/{id}/files?path=README.md",
  "GET /threads/{id}/entries",
  "POST /threads/{id}/tags/accept",
  "POST /threads/{id}/start",
  "GET /threads/{id}/plans",
  "POST /threads/{id}/feature-complete",
  "GET /threads/{id}/previews",
  "GET /roots/{id}/metrics",
  "DELETE /threads/{id}",
]);

/** The 404 messages that mean "this route only knows Durable threads". */
const NO_PI_PATH = new Set(["No such thread", "No such tree", "No such route"]);
const ErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const nameOf = (probe: Probe) =>
  `${probe.method} ${probe.path}${probe.label === undefined ? "" : ` ${probe.label}`}`;

let dir: string;
let booted: PiTreeServer;
let requests = 0;

beforeAll(async () => {
  dir = await tempDir("rc-");
  booted = await bootPiTreeServer(dir);
});

afterAll(async () => {
  await booted.server.close();
  await removeDir(dir);
});

describe("thread routes on a pi node (Phase 4a gate)", () => {
  it("answers every route but the known gaps", { timeout: 60_000 }, async () => {
    const head = booted.piTrees.launch({
      projectId: booted.projectId,
      title: "Coverage",
      brief: "Say hello.",
      cwd: booted.repo.path,
      role: "feature_head",
    }).head.id;

    const gaps: string[] = [];
    for (const probe of PROBES) {
      const body =
        probe.body === undefined
          ? undefined
          : {
              ...probe.body,
              requestId: RequestIdSchema.parse(`coverage-${(requests += 1)}`),
            };
      const res = await callApi(booted, probe.method, probe.path.replace("{id}", head), body);
      const error = ErrorSchema.safeParse(res.json);
      if (res.status === 404 && error.success && NO_PI_PATH.has(error.data.error.message)) {
        gaps.push(nameOf(probe));
      }
      // A bad request means the probe's body is stale, not that the route lacks a pi path.
      expect(res.status, `${nameOf(probe)}: ${JSON.stringify(res.json)}`).not.toBe(400);
    }
    expect(gaps).toEqual(PROBES.map(nameOf).filter((name) => KNOWN_GAPS.has(name)));
  });
});
