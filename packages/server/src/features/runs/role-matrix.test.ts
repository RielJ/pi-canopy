/**
 * Tree-roles AC-2: the role × run matrix. For every role, and each run it can have, the tools the
 * model is offered equal the tools the spec allows (FR-T1, FR-T2), and every tool the rendered
 * prompt names is offered. Each cell runs one real turn on the production composition
 * (`composeFeatures`), so a new tool registered anywhere shows up here and fails until the table
 * names it.
 */
import { execFileSync } from "node:child_process";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import {
  agentRole,
  THREAD_ROLES,
  threadRole,
  type ThreadRole,
} from "@pi-canopy/shared/threads/thread-role";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Plan } from "@pi-canopy/shared/threads/plan";
import { isDriver } from "@/features/improve/start";
import { PlanDocs } from "@/features/plans/plan-docs";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { treeEditor } from "@/features/threads/tree-edit/tree-scope";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  threadOf,
  writeThread,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { type AgentRun, applyAgentFor } from "./agent-for";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
let booted: ComposedServer;
/** The thread id of each role's fixture. */
const fixtures = new Map<ThreadRole, string>();

beforeAll(async () => {
  dir = await tempDir("pi-canopy-role-matrix-");
  provider = createScriptedProvider();
  booted = await bootComposed({ dir, provider });
  const project = await addProject(booted, dir);
  execFileSync("git", ["branch", "canopy/feat-matrix"], { cwd: project.repo.path });

  const plainRoot = await createRoot(booted, project);
  fixtures.set("plain_root", plainRoot);
  fixtures.set(
    "plain_discuss",
    await addBranch(booted, plainRoot, { title: "Ask", mode: "discuss" }),
  );

  const head = await createRoot(booted, project);
  await writeThread(booted, head, (row) => {
    row.lead = "head";
    row.featureBranch = "canopy/feat-matrix";
  });
  fixtures.set("feature_head", head);
  const subHead = await addBranch(booted, head, { title: "Lead", mode: "discuss" });
  await writeThread(booted, subHead, (row) => {
    row.planId = "plan-matrix";
  });
  fixtures.set("sub_head", subHead);
  fixtures.set("helper", await addBranch(booted, head, { title: "Help", mode: "discuss" }));
  fixtures.set("feature_build", await addBranch(booted, head, { title: "Do", mode: "build" }));

  const improve = await createRoot(booted, project);
  await writeThread(booted, improve, (row) => {
    row.system = "improve";
  });
  fixtures.set("improve_head", improve);
  const driver = await addBranch(booted, improve, { title: "Drive", mode: "discuss" });
  await writeThread(booted, driver, (row) => {
    row.kind = "side_quest";
  });
  fixtures.set("driver", driver);
  fixtures.set("plain_build", await addBranch(booted, improve, { title: "Fix", mode: "build" }));
}, 60_000);

afterAll(async () => {
  await booted.server.close();
  await removeDir(dir);
});

/** Stores the role's agent state for `run`, runs one turn, and returns the request it sent. */
async function offered(role: ThreadRole, run: AgentRun): Promise<CapturedRequest> {
  const threadId = fixtures.get(role);
  if (threadId === undefined) throw new Error(`no fixture for ${role}`);
  return turnOf(threadId, run);
}

/** Stores the thread's agent state for `run`, runs one turn, and returns the request it sent. */
async function turnOf(threadId: string, run: AgentRun): Promise<CapturedRequest> {
  const projection = booted.threads.projection();
  const thread = threadOf(booted, threadId);
  await booted.server.harness.commit(async (tx) => {
    await applyAgentFor(tx, thread.conversationId, {
      ...agentRole(thread.doc, (id) => projection.thread(id)?.doc),
      run,
    });
  }, ctx);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation for ${threadId}`);
  const before = provider.requests.length;
  provider.enqueue(answer("ok"));
  const submission = await conversation.submit({ type: "input", content: "go" }, ctx);
  await submission.wait(ctx);
  const request = provider.requests[before];
  if (request === undefined) throw new Error(`${threadId} sent no request`);
  return request;
}

/** The `canopy_context` section the request's turn ran with: the role-dependent prompt text. */
function canopyContext(messages: readonly Message[]): string {
  const sections = messages.flatMap((message) => {
    const section: unknown = Reflect.get(message, "sections");
    const text: unknown =
      typeof section === "object" && section !== null
        ? Reflect.get(section, "canopy_context")
        : undefined;
    return typeof text === "string" ? [text] : [];
  });
  return sections.at(-1) ?? "";
}

/**
 * The tools the prompt tells the model about. Names with an underscore, plus `ls`, `grep` and
 * `bash`, are unambiguous; `read`, `run`, `write`, `edit`, `finish`, `ask`, `send`, `reply` and
 * `recall` are also English words, so they count only in backticks.
 */
function namedTools(prompt: string, known: ReadonlySet<string>): string[] {
  const plain = new Set(["ls", "grep", "bash"]);
  return [...known]
    .filter((name) =>
      name.includes("_") || plain.has(name)
        ? new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(prompt)
        : prompt.includes(`\`${name}\``),
    )
    .sort();
}

const CANOPY = ["read", "ls", "grep", "run", "ask_user", "ask_user_question", "record_decision"];
const MESSAGING = ["tree_recall", "ask", "send", "reply"];
const THREADS = ["propose_threads", "suggest_tags"];
const TASKS = ["search_tasks", "file_task", "link_blocker", "update_task", "take_task"];
const ECONOMY = ["recall", "vcc_recall"];
const BUILD = ["read", "write", "edit", "bash", "run_check", "todo_write", "finish", "ask_user"];
const TREE_LEAD = ["list_nodes", "remove_node", "move_node", "update_node", "reopen_child"];
const FEATURE_HEAD = ["mark_feature_done", "merge_feature", "cleanup_feature"];
const DRIVER = ["launch_plan", "propose_complete", "split_request"];
/** FR-DE1: `canopy-discuss-edit`. */
const DISCUSS_EDIT = ["write", "edit", "bash"];

const EVERY_RUN = [...MESSAGING, ...THREADS, ...TASKS, ...ECONOMY];
/** A `feature_build` leaf reports to its parent: no `propose_threads`, no `suggest_tags`. */
const LEAF_RUN = [...MESSAGING, ...TASKS, ...ECONOMY];
const DISCUSS = [...CANOPY, ...EVERY_RUN];
const BUILD_RUN = [...BUILD, "ask_user_question", "record_decision", ...EVERY_RUN];

/**
 * FR-T1 and FR-T2: the tools each role is offered per run. A Build run exists only for roles
 * whose row can be in Build mode: a plain root promotes first (FR-RL3), and the Improve root and
 * Discuss roles take `feature_build` or `plain_build` when their mode changes (FR-RL2).
 */
const ALLOWED: Readonly<Record<ThreadRole, Partial<Record<AgentRun, readonly string[]>>>> = {
  improve_head: { discuss: DISCUSS },
  driver: { discuss: [...DISCUSS, ...DRIVER] },
  feature_head: {
    discuss: [...DISCUSS, ...DISCUSS_EDIT, ...TREE_LEAD, ...FEATURE_HEAD],
    build: [...BUILD_RUN, ...TREE_LEAD, ...FEATURE_HEAD],
  },
  plain_root: { discuss: [...DISCUSS, ...DISCUSS_EDIT] },
  sub_head: { discuss: [...DISCUSS, ...DISCUSS_EDIT, ...TREE_LEAD] },
  helper: { discuss: [...DISCUSS, ...DISCUSS_EDIT] },
  feature_build: {
    discuss: [...CANOPY, ...LEAF_RUN],
    build: [...BUILD, "ask_user_question", "record_decision", ...LEAF_RUN, "tree_sync"],
  },
  // The fixture's plain_discuss is under a plain root, so it edits (FR-DE10).
  plain_discuss: { discuss: [...DISCUSS, ...DISCUSS_EDIT] },
  plain_build: { discuss: DISCUSS, build: BUILD_RUN },
};

const CELLS = THREAD_ROLES.flatMap((role) =>
  (["discuss", "build"] as const).flatMap((run) => {
    const allowed = ALLOWED[role][run];
    return allowed === undefined ? [] : [{ role, run, allowed: [...new Set(allowed)].sort() }];
  }),
);
const KNOWN = new Set(CELLS.flatMap((cell) => cell.allowed));

describe("role matrix (tree-roles AC-2)", () => {
  it("each fixture has its role", () => {
    const projection = booted.threads.projection();
    for (const role of THREAD_ROLES) {
      const doc = threadOf(booted, fixtures.get(role) ?? "").doc;
      expect({ role, actual: threadRole(doc, (id) => projection.thread(id)?.doc) }).toEqual({
        role,
        actual: role,
      });
    }
  });

  it.each(CELLS)(
    "$role in a $run run is offered exactly its tools",
    async ({ role, run, allowed }) => {
      const request = await offered(role, run);
      const tools = [...request.toolNames].sort();
      expect({ role, run, tools }).toEqual({ role, run, tools: allowed });

      // Every tool the prompt names is offered.
      const named = namedTools(canopyContext(request.messages), KNOWN);
      expect({ role, run, notOffered: named.filter((name) => !tools.includes(name)) }).toEqual({
        role,
        run,
        notOffered: [],
      });

      // The role gates agree with the offer: a tree-lead or driver tool is offered only where its
      // gate passes, and its gate passes only where it is offered.
      const projection = booted.threads.projection();
      const threadId = fixtures.get(role) ?? "";
      expect({ role, treeEdit: treeEditor(projection, threadId).ok }).toEqual({
        role,
        treeEdit: tools.includes("list_nodes"),
      });
      expect({ role, driver: isDriver(projection, threadId) }).toEqual({
        role,
        driver: tools.includes("launch_plan"),
      });
    },
  );
});

/** Tree-roles G6: the prompt text each role gets matches what it may do. */
describe("prompt text per role (tree-roles FR-P1..FR-P8)", () => {
  const promptOf = async (role: ThreadRole, run: "discuss" | "build" = "discuss") =>
    canopyContext((await offered(role, run)).messages);

  it("says finish runs accept commands only to a Build node whose plan has them (FR-P6)", async () => {
    const head = fixtures.get("feature_head") ?? "";
    const planned = await addBranch(booted, head, { title: "Planned", mode: "build" });
    await writeThread(booted, planned, (row) => {
      row.planId = "plan-accept";
    });
    await booted.server.harness.commit(async (tx) => {
      await tx.doc(PlanDocs, "plan-accept", {
        plan: {
          id: "plan-accept",
          threadId: head,
          toolCallId: "call-0",
          taskId: "task-0",
          state: "launched",
          branches: [
            {
              key: "b1",
              title: "Planned",
              brief: "Build it.",
              mode: "build",
              dependsOn: [],
              tags: [],
              owns: [],
              accept: ["pnpm test"],
            },
          ],
          launched: { requestId: "r1", threadIds: { b1: planned } },
          createdAt: 1,
          updatedAt: 1,
        } satisfies Plan,
      });
    }, ctx);
    expect(canopyContext((await turnOf(planned, "build")).messages)).toContain(
      "finish runs your plan's accept commands",
    );
    expect(await promptOf("feature_build", "build")).not.toContain("accept commands");
  });

  it("tells no role on another repository that it is pi-canopy's source (FR-P1)", async () => {
    for (const role of ["driver", "improve_head", "feature_head"] as const) {
      expect({ role, prompt: await promptOf(role) }).not.toEqual({
        role,
        prompt: expect.stringContaining("own source code"),
      });
    }
  });
});
