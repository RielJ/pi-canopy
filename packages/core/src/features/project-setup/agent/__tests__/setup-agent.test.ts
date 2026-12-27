/** The setup agent on a real server, a real repo and the scripted harness (PS-1a, PS-2a, OQ-7). */
import { join } from "node:path";
import type { JsonObject } from "@pi-canopy/shared/json";
import {
  type ProjectSetupView,
  ProjectSetupViewSchema,
  type SetupProposal,
} from "@pi-canopy/shared/project-setup/project-setup";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeStore, type FakeStore } from "@/features/harness/fake/fake-store";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";

let dir: string;
let repo: TempRepo;
let store: FakeStore;
let app: ProjectsTestServer;
let projectId: string;

beforeEach(async () => {
  dir = await tempDir("canopy-setup-agent-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("package.json", '{ "scripts": { "lint": "oxlint" } }\n');
  repo.commit("first");
  store = createFakeStore();
  await boot();
});
afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

async function boot(): Promise<void> {
  app = await bootProjects({ dir, fake: { store } });
  const res = await app.call("POST", "/projects", { requestId: "add", path: repo.path });
  projectId = ProjectResponseSchema.parse(res.json).project.id;
}

const read = async (): Promise<ProjectSetupView> =>
  ProjectSetupViewSchema.parse((await app.call("GET", `/projects/${projectId}/setup`)).json);

const put = (body: object) =>
  app.call("PUT", `/projects/${projectId}/setup`, { requestId: "put", ...body });

const send = (text: string) =>
  app.call("POST", `/projects/${projectId}/setup/messages`, { requestId: text, text });

const propose = (args: JsonObject): ScriptedStep => ({
  kind: "toolCall",
  name: "propose_setup",
  toolKind: "other",
  paths: [],
  args: { why: "The justfile runs it.", ...args },
  output: "",
});

function script(...steps: ScriptedStep[]): void {
  app.fake.script([{ steps, usage: null }]);
}

/** The setup thread's messages from here on. */
async function follow() {
  const messages: ServerMessage[] = [];
  const stop = await app.topics.start({ topic: "thread", id: `setup:${projectId}` }, (message) =>
    messages.push(message),
  );
  return { messages, stop: () => stop?.() };
}

async function proposals(count: number): Promise<readonly SetupProposal[]> {
  return vi.waitFor(async () => {
    const { proposals: found } = await read();
    expect(found).toHaveLength(count);
    return found;
  });
}

it("starts a read-only session with the first message and streams it on its own thread", async () => {
  const page = await follow();
  expect(page.messages).toMatchObject([{ type: "thread.snapshot", rows: [] }]);
  expect(store.sessions.size).toBe(0);

  script({ kind: "text", text: "It lints with oxlint." });
  expect(await send("What lints this?")).toEqual({ status: 200, json: { ok: true } });
  await vi.waitFor(() => {
    expect(JSON.stringify(page.messages)).toContain("It lints with oxlint.");
    expect(page.messages.at(-1)).toMatchObject({ type: "thread.composer" });
  });
  page.stop();

  const [session] = [...store.sessions.values()];
  expect(session?.guard).toEqual({ folder: repo.path, writes: false, maxSteps: 30 });
  expect(session?.systemPrompt).toContain("Step checks has the fields");

  // A page opened later gets the whole conversation at once.
  const later = await follow();
  const snapshot = JSON.stringify(later.messages[0]);
  expect(snapshot).toContain("What lints this?");
  expect(snapshot).toContain("It lints with oxlint.");
  later.stop();
});

it("shows a proposal on its field, applies an accepted one and keeps a rejected one out", async () => {
  script(
    propose({ step: "checks", field: "lint", to: "just lint" }),
    propose({ step: "checks", field: "lint", to: "just check" }),
    propose({ step: "worktree", field: "copyFile", to: ".env" }),
    propose({ step: "worktree", field: "copyFile", to: ".env.local" }),
  );
  await send("Look at the repo");
  // The second lint proposal replaced the first; each file is its own proposal.
  const [lint, env, local] = await proposals(3);
  expect(lint).toMatchObject({ from: "npm run lint", to: "just check", status: "pending" });

  const res = await put({
    proposals: [
      { id: lint?.id, decision: "accept" },
      { id: env?.id, decision: "accept" },
      { id: local?.id, decision: "reject" },
    ],
  });
  expect(ProjectSetupViewSchema.parse(res.json)).toMatchObject({
    checks: { lint: "just check" },
    worktree: { copyFiles: [".env"] },
    proposals: [{ status: "accepted" }, { status: "accepted" }, { status: "rejected" }],
  });
  expect((await put({ proposals: [{ id: "nope", decision: "accept" }] })).status).toBe(404);
});

it("refuses a proposal on no field, a file outside the repo and a value already shown", async () => {
  script(
    propose({ step: "nope", field: "lint", to: "x" }),
    propose({ step: "checks", field: "build", to: "x" }),
    propose({ step: "worktree", field: "copyFile", to: "../secrets" }),
    propose({ step: "checks", field: "lint", to: "npm run lint" }),
    { kind: "text", text: "Nothing to change." },
  );
  const page = await follow();
  await send("Look at the repo");
  await vi.waitFor(() =>
    expect(JSON.stringify(page.messages)).toContain("The field shows that value already."),
  );
  const seen = JSON.stringify(page.messages);
  expect(seen).toContain("No step nope.");
  expect(seen).toContain("Step checks has the fields");
  expect(seen).toContain("../secrets is not a path inside the repo.");
  await proposals(0);
  page.stop();
});

it("rejects the open proposals of a step the user skips", async () => {
  script(propose({ step: "checks", field: "lint", to: "just check" }));
  await send("Look at the repo");
  await proposals(1);
  await put({ steps: [{ step: "checks", status: "skipped" }] });
  expect((await read()).proposals).toMatchObject([{ status: "rejected" }]);
});

it("answers the harness's own approval and ask, so no turn waits on the page", async () => {
  script(
    { kind: "requireApproval" },
    { kind: "toolCall", name: "bash", toolKind: "shell", paths: [], args: {}, output: "" },
    { kind: "ask", question: "Which one?", options: ["a", "b"] },
    { kind: "text", text: "Went on." },
  );
  const page = await follow();
  await send("Install it");
  await vi.waitFor(() => expect(JSON.stringify(page.messages)).toContain("Went on."));
  expect(JSON.stringify(page.messages)).toContain("The setup agent only reads this repo.");
  page.stop();
});

it("keeps the session and proposals over a pause and a restart, and removes both on Finish", async () => {
  script(propose({ step: "checks", field: "lint", to: "just check" }));
  await send("Look at the repo");
  await proposals(1);
  await put({ phase: "paused" });
  await app.server.close();
  await boot();

  await proposals(1);
  script({ kind: "text", text: "Still here." });
  const page = await follow();
  expect(JSON.stringify(page.messages[0])).toContain("Look at the repo");
  await send("Are you there?");
  await vi.waitFor(() => expect(JSON.stringify(page.messages)).toContain("Still here."));
  expect(store.sessions.size).toBe(1);

  await put({ phase: "done" });
  await vi.waitFor(() => expect(store.sessions.size).toBe(0));
  await proposals(0);
  expect((await send("One more thing")).status).toBe(409);
  page.stop();
});

it("ends the session of a removed project", async () => {
  script({ kind: "text", text: "Hello." });
  const page = await follow();
  await send("Hi");
  await vi.waitFor(() => expect(JSON.stringify(page.messages)).toContain("Hello."));
  page.stop();
  const removed = await app.call("DELETE", `/projects/${projectId}`, { requestId: "remove" });
  expect(removed.status).toBe(200);
  await vi.waitFor(() => expect(store.sessions.size).toBe(0));
});
