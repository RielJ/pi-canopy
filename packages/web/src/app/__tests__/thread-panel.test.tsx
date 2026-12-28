import { mockContractRoute } from "@/mocks/mock-route";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { toolCall } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { PreviewCommand, PreviewView } from "@pi-canopy/shared/previews/preview";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ThreadOverview } from "@pi-canopy/shared/side-panel/side-panel";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HttpHandler } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
let router: ReturnType<typeof renderApp>["router"] | undefined;
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query === "(min-width: 1024px)" || query === "(min-width: 1280px)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  localStorage.removeItem(`pi-canopy.thread-panel.checklist-collapsed.${HEAD.id}`);
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const HEAD: ChatListItem = {
  id: "head-1",
  rootId: "head-1",
  parentId: null,
  kind: "head",
  title: "Side panel",
  mode: "build",
  lifecycle: "active",
  archived: false,
  messageCount: 1,
  status: { kind: "idle" },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: 1_700_000_000_000,
};

const STATS: ThreadOverview = {
  context: {
    tokens: 124_000,
    model: "anthropic/claude-opus-5-5",
    window: 200_000,
    compactAt: 147_232,
  },
  usage: {
    requests: 3,
    input: 1_000,
    output: 2_000,
    cacheRead: 7_000,
    cacheWrite: 2_000,
    cost: 1.5,
  },
  toolCalls: [
    { name: "rg", count: 18 },
    { name: "read", count: 12 },
  ],
  turns: 2,
  workingMs: 5 * 60_000,
  lastRunAt: 1_700_000_000_000,
  owns: ["packages/web/src/features/thread-panel/**"],
  todos: null,
  access: { kind: "shell", run: "build" },
  skills: {
    picked: [
      { name: "tdd", bytes: 2_048, runFirst: true },
      { name: "design", bytes: 500, runFirst: false },
    ],
    read: ["pi-durable"],
    missing: [{ name: "react-flow", reason: "missing" }],
  },
};

function seed(fields: Partial<Task> & Pick<Task, "id" | "title">): Task {
  return {
    projectId: MOCK_PROJECT_ID,
    slug: fields.id,
    body: "",
    kind: "feature",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

/** Opens one of the Overview's folds, which all start closed, and returns its toggle. */
async function openFold(panel: ReturnType<typeof within>, name: RegExp): Promise<HTMLElement> {
  const toggle = await panel.findByRole("button", { name });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(toggle);
  return toggle;
}

async function openHead(
  tasks: Task[] = [],
  stats: ThreadOverview = STATS,
  entries: TranscriptRow[] = [userEntry(1, "Hi")],
  /** The build node's diff; served from the first request, since the Files tab count loads it. */
  patch = "",
  /** More handlers, installed before the panel's first requests. */
  extra: readonly HttpHandler[] = [],
) {
  const app = renderApp({
    path: `/r/${HEAD.id}/t/${HEAD.id}`,
    api: {
      signedIn: true,
      threads: [HEAD],
      threadViews: { [HEAD.id]: threadView({ entries }) },
      tasks,
    },
  });
  server = app.server;
  router = app.router;
  app.server.use(
    mockContractRoute("overview", () => stats),
    mockContractRoute("diff", () => ({ patch })),
    ...extra,
  );
  await screen.findByRole("form", { name: "Message" });
  return within(await screen.findByRole("navigation", { name: "Tree" }));
}

/** The Collapsible root around a checklist's toggle. */
function checklistOf(toggle: HTMLElement): HTMLElement {
  const root = toggle.parentElement;
  if (!(root instanceof HTMLElement)) throw new Error("the checklist toggle has no parent");
  return root;
}

function child(id: string, parentId: string, title: string): ChatListItem {
  return { ...HEAD, id, parentId, kind: "fork", title, mode: "build" };
}

/** A Discuss head with build children: A changed (and its child C), B unchanged. */
async function openDiscussHead() {
  const head: ChatListItem = { ...HEAD, mode: "discuss" };
  const threads = [
    head,
    child("node-a", head.id, "Contract"),
    child("node-b", head.id, "Docs"),
    child("node-c", "node-a", "Adapters"),
  ];
  const patches: Record<string, string> = {
    "node-a":
      "diff --git a/src/api.ts b/src/api.ts\n--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1 +1 @@\n-old\n+new\n",
    "node-c":
      "diff --git a/src/adapter.ts b/src/adapter.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/adapter.ts\n@@ -0,0 +1 @@\n+hi\n",
  };
  const app = renderApp({
    path: `/r/${head.id}/t/${head.id}`,
    api: {
      signedIn: true,
      threads,
      threadViews: { [head.id]: threadView({ entries: [userEntry(1, "Hi")] }) },
    },
  });
  server = app.server;
  router = app.router;
  app.server.use(
    mockContractRoute("overview", () => STATS),
    mockContractRoute("diff", ({ params }) => ({ patch: patches[String(params.id)] ?? "" })),
  );
  await screen.findByRole("form", { name: "Message" });
  return within(await screen.findByRole("navigation", { name: "Tree" }));
}

describe("a session's outline", () => {
  it("is a sheet, because the session list has the left column", async () => {
    await openHead();
    expect(screen.getByRole("navigation", { name: "Sessions" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Outline" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show outline" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Outline" }));
    expect(screen.getByRole("dialog", { name: "Outline" })).toBeInTheDocument();
  });

  it("shows the brief while a build turn has nothing to list", async () => {
    const working = assistantEntry(1, {
      parts: [toolCall({ id: "c1", name: "bash", args: { command: "ls" } })],
    });
    const brief = [
      "Fix the **pin drag** check.",
      "",
      "## Attached files: 1, stored for recall",
      '- `docs/spec.md`, lines 1-9 of 40: the rules. REQUIRED: recall({ "id": "abc" }) before you start.',
    ].join("\n");
    const app = renderApp({
      path: `/r/${HEAD.id}/t/${HEAD.id}`,
      api: {
        signedIn: true,
        threads: [{ ...HEAD, brief }],
        threadViews: { [HEAD.id]: threadView({ entries: [working] }) },
      },
    });
    server = app.server;
    router = app.router;
    app.server.use(mockContractRoute("overview", () => STATS));
    await userEvent.click(await screen.findByRole("button", { name: "Outline" }));
    const outline = within(await screen.findByRole("dialog", { name: "Outline" }));
    const section = within(outline.getByRole("group", { name: "Brief" }));
    expect(section.getByText("pin drag")).toBeVisible();
    // The attached files fold under one line, as on the plan card.
    expect(section.getByRole("button", { name: "1 attached file" })).toBeVisible();
    expect(section.queryByText(/REQUIRED/)).toBeNull();
  });
});

describe("thread side panel", () => {
  it("shows a build node's checklist from the transcript's latest todo_write", async () => {
    const call = assistantEntry(2, {
      parts: [
        toolCall({
          id: "call-2",
          name: "todo_write",
          args: {
            items: [
              { content: "Parse the patch", status: "done" },
              { content: "Draw the tree", status: "in_progress" },
              { content: "Test it", status: "pending" },
            ],
          },
        }),
      ],
    });
    // The stats have no list, so what shows came over the thread's sync topic.
    const panel = await openHead([], STATS, [userEntry(1, "Go"), call]);
    const toggle = await openFold(panel, /Checklist\s*1\/3/);
    const list = within(checklistOf(toggle)).getAllByRole("listitem");
    expect(list.map((item) => item.textContent)).toEqual([
      "Parse the patchDone",
      "Draw the treeIn progress",
      "Test itPending",
    ]);
  });

  it("falls back to the stats' list and remembers the checklist's fold", async () => {
    const user = userEvent.setup();
    const stats = { ...STATS, todos: [{ content: "Older step", status: "done" as const }] };
    const panel = await openHead([], stats);
    const toggle = await openFold(panel, /Checklist\s*1\/1/);
    expect(panel.getByText("Older step")).toBeInTheDocument();
    expect(localStorage.getItem(`pi-canopy.thread-panel.fold.checklist.${HEAD.id}`)).toBe("1");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem(`pi-canopy.thread-panel.fold.checklist.${HEAD.id}`)).toBe("0");
  });

  it("hides a build node's checklist while it has no list", async () => {
    const panel = await openHead();
    await panel.findByRole("button", { name: /Context & usage/ });
    expect(panel.queryByRole("button", { name: /Checklist/ })).not.toBeInTheDocument();
  });

  it("lists a head's children with their status chips as its checklist", async () => {
    const panel = await openDiscussHead();
    const toggle = await openFold(panel, /Checklist\s*0\/2/);
    const items = within(checklistOf(toggle)).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Contract"),
      expect.stringContaining("Docs"),
    ]);
  });

  it("lists a head's changes grouped by child, nested, without unchanged children", async () => {
    const user = userEvent.setup();
    const panel = await openDiscussHead();
    // Before the tab opens, it already counts the descendants' changed files.
    const tab = await panel.findByRole("tab", { name: "Files, 2 changed" });
    expect(tab).toHaveTextContent(/^Files2/);
    await user.click(tab);
    const contract = await panel.findByRole("button", { name: /Contract\s*2 files/ });
    expect(panel.queryByRole("button", { name: /Docs/ })).not.toBeInTheDocument();
    if (contract.getAttribute("aria-expanded") !== "true") await user.click(contract);
    const adapters = await panel.findByRole("button", { name: /Adapters\s*1 file/ });
    if (adapters.getAttribute("aria-expanded") !== "true") await user.click(adapters);
    await user.click(await panel.findByRole("button", { name: /adapter\.ts/ }));
    await waitFor(() =>
      expect(router?.state.location.search).toMatchObject({
        diff: "src/adapter.ts",
        node: "node-c",
      }),
    );
    expect(await screen.findByRole("region", { name: /src\/adapter\.ts/ })).toHaveTextContent(
      "Adapters",
    );
  });

  it("opens on Overview with every fold closed, each showing its contents when opened", async () => {
    const panel = await openHead();
    expect(panel.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    // Closed, a fold still reads its summary.
    await openFold(panel, /Context & usage\s*62% · \$1\.50/);
    expect(await panel.findByRole("meter", { name: "Context used" })).toHaveAttribute(
      "aria-valuenow",
      "62",
    );
    const context = within(panel.getByRole("region", { name: "Context & usage" }));
    expect(context.getByText("124k")).toHaveTextContent("124k of 200k");
    expect(context.getByText("Compacts at 147.2k")).toBeInTheDocument();
    expect(context.getByText("23.2k left")).toBeInTheDocument();
    expect(context.getByText("$1.50")).toBeInTheDocument();
    expect(context.getByText("70%").parentElement).toHaveTextContent("70% from cache");
    expect(context.getByText("Cache read").nextSibling).toHaveTextContent("7k");
    expect(context.getByText("Turns").nextSibling).toHaveTextContent("2");
    await openFold(panel, /Tool calls\s*30/);
    const tools = within(panel.getByRole("region", { name: "Tool calls" }));
    expect(tools.getByText("rg").nextSibling).toHaveTextContent("18");
    await openFold(panel, /Owns\s*1 path/);
    const owns = within(panel.getByRole("region", { name: "Owns" }));
    expect(owns.getByTitle("packages/web/src/features/thread-panel/**")).toHaveTextContent(
      "thread-panel/",
    );
    expect(owns.getByText("web")).toBeInTheDocument();
  });

  it("lists picked, read and missing skills behind a fold, and opens a skill's file", async () => {
    const user = userEvent.setup();
    const panel = await openHead();
    const toggle = await panel.findByRole("button", { name: /Skills\s*2 picked · 1 read · 1 off/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    const skills = within(panel.getByRole("region", { name: "Skills" }));
    const rows = skills.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "tddRun first2.0 KB",
      "design0.5 KB",
      "pi-durableRead",
      "react-flowNot on disk",
    ]);
    await user.click(skills.getByRole("button", { name: "View tdd" }));
    expect(await screen.findByRole("dialog", { name: "tdd" })).toBeVisible();
  });

  it("remembers the last tab chosen on this device", async () => {
    const panel = await openHead();
    await userEvent.click(panel.getByRole("tab", { name: "Lineage" }));
    expect(panel.getByRole("tab", { name: "Lineage" })).toHaveAttribute("aria-selected", "true");
    expect(localStorage.getItem("pi-canopy.thread-panel.tab")).toBe("lineage");
    server?.close();
    const again = await openHead();
    expect(again.getByRole("tab", { name: "Lineage" })).toHaveAttribute("aria-selected", "true");
  });

  it("switches tabs from the keyboard", async () => {
    const panel = await openHead();
    panel.getByRole("tab", { name: "Overview" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(panel.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowRight}");
    expect(panel.getByRole("tab", { name: "Lineage" })).toHaveAttribute("aria-selected", "true");
  });

  it("lists a build node's changed files as a tree", async () => {
    const panel = await openHead(
      [],
      { ...STATS, owns: ["src/app"] },
      [userEntry(1, "Hi")],
      [
        "diff --git a/src/app/one.ts b/src/app/one.ts\n--- a/src/app/one.ts\n+++ b/src/app/one.ts\n@@ -1 +1,2 @@\n-x\n+y\n+z\n",
        "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-x\n+y\n",
      ].join(""),
    );
    await userEvent.click(await panel.findByRole("tab", { name: "Files, 2 changed" }));
    expect(await panel.findByText("2 files changed")).toBeVisible();
    const folder = panel.getByRole("button", { name: "src/app" });
    expect(folder).toHaveAttribute("aria-expanded", "true");
    expect(panel.getByText("README.md")).toBeVisible();
    expect(panel.queryByText("outside owns")).toBeNull();
    await userEvent.click(folder);
    expect(panel.queryByText("one.ts")).toBeNull();
    // A closed folder shows how many changed files it hides.
    expect(folder).toHaveTextContent("src/app1");
  });

  it("opens a changed file's diff over the chat, toggles the full file, and Esc or Back return", async () => {
    const panel = await openHead(
      [],
      STATS,
      [userEntry(1, "Hi")],
      [
        "diff --git a/src/app/one.ts b/src/app/one.ts\n--- a/src/app/one.ts\n+++ b/src/app/one.ts\n@@ -1 +1,2 @@\n-x\n+y\n+z\n",
        "diff --git a/img.png b/img.png\nnew file mode 100644\nindex 0000000..5555555\nBinary files /dev/null and b/img.png differ\n",
      ].join(""),
    );
    server?.use(
      mockContractRoute("file", () => ({
        path: "src/app/one.ts",
        source: "worktree",
        content: "y\nz\nkept\n",
        truncated: false,
        binary: false,
        size: 9,
      })),
    );
    await userEvent.click(panel.getByRole("tab", { name: /^Files/ }));
    const open = async (name: string) => {
      const row = (await panel.findByText(name)).closest("button");
      if (row === null) throw new Error(`no row for ${name}`);
      await userEvent.click(row);
    };

    await open("one.ts");
    const diff = within(await screen.findByRole("region", { name: "Changes in src/app/one.ts" }));
    expect(router?.state.location.search).toMatchObject({ diff: "src/app/one.ts" });
    expect(diff.getAllByTestId("diff-line").map((row) => row.dataset.kind)).toEqual([
      "removed",
      "added",
      "added",
    ]);
    await userEvent.click(diff.getByRole("button", { name: "Full file" }));
    const lines = await diff.findAllByTestId("file-line");
    expect(lines.map((row) => row.dataset.changed ?? "")).toEqual(["true", "true", ""]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Changes in/ })).toBeNull());
    expect(router?.state.location.search).not.toHaveProperty("diff", expect.anything());
    expect(screen.getByRole("form", { name: "Message" })).toBeVisible();

    await open("img.png");
    const binary = within(await screen.findByRole("region", { name: "Changes in img.png" }));
    expect(binary.getByText("Binary file changed")).toBeVisible();
    expect(binary.queryByRole("button", { name: "Full file" })).toBeNull();
    router?.history.back();
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Changes in/ })).toBeNull());
  });

  it("shows No changes yet for a build node without a build", async () => {
    const panel = await openHead();
    await userEvent.click(panel.getByRole("tab", { name: /^Files/ }));
    expect(await panel.findByText("No changes yet")).toBeVisible();
    // No changes, no count.
    expect(panel.getByRole("tab", { name: "Files" })).toHaveTextContent(/^Files$/);
  });

  it("lists the thread's linked seeds, each linking to the tracker", async () => {
    const panel = await openHead([
      seed({ id: "t-1", title: "Side panel stats", takenBy: HEAD.id, threads: [HEAD.id] }),
      seed({ id: "t-2", title: "Somebody else's seed", takenBy: "other", threads: ["other"] }),
    ]);
    await userEvent.click(await panel.findByRole("button", { name: /Tasks\s*1 linked/ }));
    const seeds = within(panel.getByRole("region", { name: "Tasks" }));
    const link = seeds.getByRole("link", { name: /Side panel stats/ });
    expect(link).toHaveAttribute("href", expect.stringContaining("/tracker?task=t-1"));
    expect(link).toHaveTextContent("Working on");
    expect(seeds.queryByText("Somebody else's seed")).toBeNull();
  });

  it("links a task to a thread that has none, and unlinks it", async () => {
    const panel = await openHead([seed({ id: "t-1", title: "Own font" })]);
    await userEvent.click(await panel.findByRole("button", { name: /Tasks\s*none/ }));
    await userEvent.click(panel.getByRole("button", { name: "Link a task" }));
    const dialog = await screen.findByRole("dialog", { name: "Link a task" });
    await userEvent.click(await within(dialog).findByRole("button", { name: /^Own font/ }));

    const unlink = await panel.findByRole("button", { name: "Unlink Own font" });
    expect(panel.getByRole("link", { name: /Own font/ })).toHaveTextContent("Working on");
    expect(panel.queryByRole("button", { name: "Link a task" })).toBeNull();
    await userEvent.click(unlink);
    await panel.findByRole("button", { name: "Link a task" });
    expect(panel.getByRole("link", { name: /Own font/ })).toHaveTextContent("Worked on");
  });

  it("says a Build node has a shell with no allowlist, not zero allowed commands", async () => {
    const panel = await openHead();
    const toggle = await panel.findByRole("button", { name: /Commands\s*Shell/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(panel.getByText(/There is no allowlist/)).toBeInTheDocument();
    expect(panel.queryByRole("link", { name: "Edit saved commands" })).toBeNull();
  });

  it("lists a read-only Discuss node's repo scripts and saved commands", async () => {
    const panel = await openHead([], {
      ...STATS,
      access: {
        kind: "allowlist",
        repo: [{ name: "test", argv: ["pnpm", "test"], extraArgs: "append" }],
        saved: [["just", "check"]],
      },
    });
    await userEvent.click(await panel.findByRole("button", { name: /Commands\s*2 allowed/ }));
    const scripts = within(panel.getByRole("region", { name: "Repo scripts" }));
    expect(scripts.getByText("pnpm test")).toBeInTheDocument();
    expect(scripts.getByText("+ args")).toBeInTheDocument();
    const saved = within(panel.getByRole("region", { name: "Saved" }));
    expect(saved.getByText("just check")).toBeInTheDocument();
    expect(panel.getByRole("link", { name: "Edit saved commands" })).toHaveAttribute(
      "href",
      expect.stringContaining("/settings#allowed-commands"),
    );
  });

  it("hides Commands for a thread with no repository", async () => {
    const panel = await openHead([], { ...STATS, access: { kind: "none" } });
    await panel.findByRole("button", { name: /Owns/ });
    expect(panel.queryByRole("button", { name: /Commands/ })).toBeNull();
  });
});

/** A ready preview of `dev` on port 7431, published on the tailnet. */
function readyPreview(overrides: Partial<PreviewView> = {}): PreviewView {
  return {
    id: "pv-1",
    threadId: HEAD.id,
    name: "dev",
    command: "pnpm dev --port 7431",
    state: "ready",
    source: { kind: "worktree", path: "/tmp/head-1" },
    url: "https://mac.tail1.ts.net:7431/",
    localUrl: "http://127.0.0.1:7431/",
    startedAt: 1_700_000_000_000,
    exit: null,
    error: null,
    ...overrides,
  };
}

/** Handlers serving `GET /threads/:id/previews` from `state`; Start and Stop change it. */
function previewHandlers(state: {
  entries: PreviewCommand[];
  previews: PreviewView[];
  available?: boolean;
}): HttpHandler[] {
  return [
    mockContractRoute("threadPreviews", () => ({
      entries: state.entries,
      previews: state.previews,
      available: state.available ?? true,
    })),
    mockContractRoute("startPreview", ({ body }) => {
      const preview = readyPreview({ name: body.name });
      state.previews = [preview];
      return preview;
    }),
    mockContractRoute("stopPreview", () => {
      const preview = readyPreview({ state: "stopped", exit: { code: null, signal: "SIGTERM" } });
      state.previews = [preview];
      return preview;
    }),
    mockContractRoute("previewLog", () => ({ lines: ["> vite", "  ready in 812 ms"] })),
  ];
}

function openWithPreviews(state: Parameters<typeof previewHandlers>[0]) {
  return openHead([], STATS, undefined, undefined, previewHandlers(state));
}

describe("Previews fold", () => {
  it("starts a preview, links its tailnet URL, shows its log, and stops it", async () => {
    const panel = await openWithPreviews({
      entries: [{ name: "dev", command: "pnpm dev --port {port}" }],
      previews: [],
    });
    const toggle = await panel.findByRole("button", { name: /Previews\s*None/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await userEvent.click(await panel.findByRole("button", { name: "Start dev" }));

    const link = await panel.findByRole("link", { name: /mac:7431/ });
    expect(link).toHaveAttribute("href", "https://mac.tail1.ts.net:7431/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(panel.getByText("Live worktree: edits show as they land")).toBeInTheDocument();
    expect(panel.getByRole("button", { name: /Previews\s*1 running/ })).toBeInTheDocument();

    await userEvent.click(panel.getByRole("button", { name: "Log" }));
    expect(await panel.findByLabelText("dev log")).toHaveTextContent("ready in 812 ms");

    await userEvent.click(panel.getByRole("button", { name: "Stop dev" }));
    expect(await panel.findByRole("button", { name: "Start dev" })).toBeInTheDocument();
    expect(panel.queryByRole("link", { name: /mac:7431/ })).toBeNull();
  });

  it("offers Refresh when a commit preview is behind, and says when it is local only", async () => {
    const panel = await openWithPreviews({
      entries: [{ name: "dev", command: "pnpm dev --port {port}" }],
      previews: [
        readyPreview({ url: null, source: { kind: "commit", commit: "abcdef1234", behind: 2 } }),
      ],
    });
    await userEvent.click(await panel.findByRole("button", { name: /Previews\s*1 running/ }));
    expect(await panel.findByText(/2 commits behind/)).toBeInTheDocument();
    expect(panel.getByText("abcdef1")).toBeInTheDocument();
    expect(panel.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(panel.getByText("this Mac only")).toBeInTheDocument();
    expect(panel.getByRole("link", { name: /127:7431|127\.0\.0\.1|^127/ })).toHaveAttribute(
      "href",
      "http://127.0.0.1:7431/",
    );
  });

  it("points to Settings when the project has no preview commands", async () => {
    const panel = await openWithPreviews({ entries: [], previews: [] });
    await userEvent.click(await panel.findByRole("button", { name: /Previews/ }));
    expect(await panel.findByRole("link", { name: "Add one in Settings" })).toHaveAttribute(
      "href",
      expect.stringContaining("/settings#previews"),
    );
  });

  it("says a thread with no repository has nothing to run", async () => {
    const panel = await openWithPreviews({ entries: [], previews: [], available: false });
    await userEvent.click(await panel.findByRole("button", { name: /Previews/ }));
    expect(await panel.findByText("This thread has no repository to run.")).toBeInTheDocument();
  });
});
