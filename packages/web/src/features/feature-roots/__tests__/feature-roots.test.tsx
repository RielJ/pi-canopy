import { inProject, renderApp } from "@/app/render-app";
import { sampleData } from "@/mocks/fixtures";
import { graphNode, graphPatch } from "@/mocks/graph-mock";
import { pendingPlan } from "@/mocks/plans-mock";
import {
  MOCK_CONFLICT_NODE_ID,
  MOCK_FEATURE_ROOT_IDS,
  seedFeatureRoots,
} from "@/mocks/feature-roots-mock";
import type { MockApiOptions } from "@/mocks/handlers";
import { ShellSchema } from "@pi-canopy/shared/shells/shell";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http } from "msw";
import type { SetupServer } from "msw/node";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { underProject } from "../wrong-project-redirect";

vi.mock("sonner", () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.mocked(toast.success).mockClear();
});

/** The sample app plus the three feature roots, signed in. */
function featureApi(): MockApiOptions {
  const now = Date.now();
  const data = sampleData(now);
  seedFeatureRoots(data, now);
  return { signedIn: true, ...data };
}

function open(path: string) {
  const app = renderApp({ path, api: featureApi() });
  server = app.server;
  return app;
}

const headPath = (rootId: string) => inProject(`/r/${rootId}/t/${rootId}`);

async function strip() {
  return within(await screen.findByRole("region", { name: "Feature branch" }));
}

/** The sample features are not approved, so Graft asks first (pi-kit RS-4). */
async function graftAnyway(bar: Awaited<ReturnType<typeof strip>>) {
  await userEvent.click(await bar.findByRole("button", { name: "Graft into main" }));
  const question = await screen.findByRole("alertdialog", {
    name: "The changes are not approved. Graft anyway?",
  });
  await userEvent.click(within(question).getByRole("button", { name: "Graft anyway" }));
}

describe("feature root bar on the HEAD chat", () => {
  it("names the branch and the session that started it, then merges after a refused first try", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.ready));
    const bar = await strip();
    expect(bar.getByText("canopy/feat-tooltips")).toBeInTheDocument();
    expect(await bar.findByRole("link", { name: /Started by:/ })).toHaveAttribute(
      "href",
      inProject("/r/root-canopy/t/root-canopy"),
    );

    await graftAnyway(bar);
    const refusal = await bar.findByRole("alert");
    expect(refusal).toHaveTextContent("uncommitted changes");
    // F42: the 409's `details.files` as a list, under the message.
    expect(
      within(within(refusal).getByRole("list", { name: "Files" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["README.md", ".env"]);
    // F55: the message does not name the files a second time.
    expect(refusal.textContent?.match(/README\.md/g)).toHaveLength(1);

    await graftAnyway(bar);
    expect(await bar.findByRole("button", { name: "Clean up" })).toBeEnabled();
    expect(bar.getByRole("button", { name: "Keep" })).toBeEnabled();
    expect(bar.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says the feature is merged into main and offers Clean up and Keep", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.merged));
    const bar = await strip();
    expect(
      await bar.findByText(
        "Merged into main. Clean up removes the feature's worktrees and merged branches.",
      ),
    ).toBeVisible();
    expect(bar.getByRole("button", { name: "Clean up" })).toBeEnabled();
    expect(bar.getByRole("button", { name: "Keep" })).toBeEnabled();
    expect(bar.queryByRole("button", { name: "Graft into main" })).not.toBeInTheDocument();
  });

  it("cleans up and lists the branches it kept", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.merged));
    const bar = await strip();
    await userEvent.click(await bar.findByRole("button", { name: "Clean up" }));
    expect(
      await bar.findByText(
        "Merged into main and cleaned up: removed 1 worktree, deleted 1 branch.",
      ),
    ).toBeVisible();
    expect(
      within(bar.getByRole("list", { name: "Kept branches" })).getByRole("listitem"),
    ).toHaveTextContent("canopy/feat-dark-mode-spike");
  });

  it("asks before a cleanup that ends a shell, and names its command (SH-9)", async () => {
    const root = MOCK_FEATURE_ROOT_IDS.merged;
    const shell = ShellSchema.parse({
      id: "dev",
      projectId: "p-canopy",
      threadId: root,
      title: null,
      program: "zsh",
      folder: "/w",
      endsWith: [root],
      state: { kind: "running", command: "pnpm dev" },
      attachCommand: "tmux",
    });
    const app = renderApp({ path: headPath(root), api: { ...featureApi(), shells: [shell] } });
    server = app.server;
    const bar = await strip();
    await screen.findByRole("link", { name: /pnpm dev, shell/ });
    await userEvent.click(await bar.findByRole("button", { name: "Clean up" }));
    const question = await screen.findByRole("alertdialog", { name: "Clean up this feature?" });
    expect(question).toHaveTextContent("1 open shell closes, which stops pnpm dev.");
    expect(bar.queryByText(/and cleaned up/)).not.toBeInTheDocument();
    await userEvent.click(within(question).getByRole("button", { name: "Clean up" }));
    expect(await bar.findByText(/and cleaned up/)).toBeVisible();
  });

  it("keeps the worktrees and branches", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.merged));
    const bar = await strip();
    await userEvent.click(await bar.findByRole("button", { name: "Keep" }));
    expect(await bar.findByText("Merged into main. Worktrees and branches kept.")).toBeVisible();
    expect(bar.queryByRole("button", { name: "Clean up" })).not.toBeInTheDocument();
  });

  it("lists the conflicting files and offers Merge again", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.conflict));
    const bar = await strip();
    expect(bar.getByText(/stopped on a conflict in 2 files/)).toBeInTheDocument();
    expect(
      within(bar.getByRole("list", { name: "Conflicting files" })).getAllByRole("listitem"),
    ).toHaveLength(2);
    expect(bar.getByRole("button", { name: "Merge again" })).toBeEnabled();
  });

  it("shows a base conflict and a conflicting tree from tree upkeep (U4b)", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.ready));
    const bar = await strip();
    expect(bar.getByText(/main changed and no longer merges cleanly/)).toBeInTheDocument();
    expect(
      within(bar.getByRole("list", { name: "Files conflicting with main" })).getByText(
        "packages/web/src/app/app.tsx",
      ),
    ).toBeInTheDocument();
    expect(await bar.findByText(/changes the same lines \(1 file\)/)).toBeInTheDocument();
    expect(bar.getByText("packages/web/src/features/graph/search.ts")).toBeInTheDocument();
  });

  it("shows no tree upkeep notes when nothing was found", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.merged));
    const bar = await strip();
    await bar.findByText(/Merged into main/);
    expect(bar.queryByText(/changes the same lines/)).not.toBeInTheDocument();
    expect(bar.queryByText(/no longer merges cleanly/)).not.toBeInTheDocument();
  });

  it("shows spend past the estimate with no pause and no Raise button (K10)", async () => {
    open(headPath(MOCK_FEATURE_ROOT_IDS.conflict));
    const bar = await strip();
    expect(bar.getByText("Spend $12.50 (estimate $5.90)")).toBeInTheDocument();
    expect(bar.queryByText(/Paused/)).not.toBeInTheDocument();
    expect(bar.queryByRole("button", { name: /Raise/ })).not.toBeInTheDocument();
  });

  it("does not show on a root that is not a feature root", async () => {
    open(headPath("root-canopy"));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Feature branch" })).not.toBeInTheDocument();
  });
});

describe("HEAD-led feature root bar (thread-structure FR-L4)", () => {
  const SUMMARY = "1. Tooltips shipped.\n2. canopy/feat-tooltips: abc1234 Add tooltips.\n3. None.";

  /**
   * The ready root, HEAD-led; `doneSummary` when its HEAD marked it done, `progress` when not
   * every node is completed.
   */
  function openHeadLed({
    doneSummary,
    progress,
    isEmpty,
    proposing = false,
  }: {
    isEmpty?: true;
    doneSummary?: string;
    progress?: { done: number; total: number; needsYou: number };
    /** The HEAD has a proposal waiting on Launch or Discard. */
    proposing?: boolean;
  } = {}) {
    const api = featureApi();
    if (proposing) {
      const head = MOCK_FEATURE_ROOT_IDS.ready;
      api.threadPlans = { [head]: [pendingPlan({ threadId: head })] };
    }
    const root = api.roots?.find((r) => r.id === MOCK_FEATURE_ROOT_IDS.ready);
    if (root?.feature === undefined) throw new Error("no ready feature root");
    root.feature = {
      ...root.feature,
      lead: "head",
      ...(doneSummary === undefined ? {} : { doneSummary }),
      ...(progress === undefined ? {} : { progress }),
      ...(isEmpty === undefined ? {} : { isEmpty }),
    };
    const app = renderApp({ path: headPath(MOCK_FEATURE_ROOT_IDS.ready), api });
    server = app.server;
    return app;
  }

  it("shows the summary when the HEAD marks the feature done while the chat is open", async () => {
    const app = openHeadLed();
    const bar = await strip();
    await bar.findByText(
      "Every node is completed. Graft into main here, or ask the HEAD to merge.",
    );
    const id = MOCK_FEATURE_ROOT_IDS.ready;
    await waitFor(() =>
      expect(
        app.mock.state.sockets.some((socket) =>
          socket.received.some((message) =>
            JSON.stringify(message).includes(JSON.stringify({ topic: "graph", rootId: id })),
          ),
        ),
      ).toBe(true),
    );

    // mark_feature_done runs in the HEAD's turn; the turn ending patches the root's graph node.
    const root = app.mock.state.roots.find((r) => r.id === id);
    if (root?.feature === undefined) throw new Error("no ready feature root");
    root.feature = { ...root.feature, doneSummary: SUMMARY };
    act(() =>
      app.mock.state.sockets.forEach((socket) =>
        socket.send(
          graphPatch({
            rootId: id,
            upsertNodes: [graphNode(id, { rootId: id, status: { kind: "idle" } })],
          }),
        ),
      ),
    );
    expect(await bar.findByText("The HEAD marked the feature done.")).toBeInTheDocument();
  });

  it.each([
    [{ done: 1, total: 2, needsYou: 0 }, "1 of 2 nodes completed."],
    [{ done: 1, total: 2, needsYou: 1 }, "1 node needs you."],
    [{ done: 0, total: 0, needsYou: 0 }, "The feature has no nodes yet."],
  ])("offers no merge while a node blocks it (%o)", async (progress, blocker) => {
    openHeadLed({ doneSummary: SUMMARY, progress });
    const bar = await strip();
    expect(
      await bar.findByText(
        `Not merged into main. Merge waits until every node is completed: ${blocker}`,
      ),
    ).toBeInTheDocument();
    expect(bar.queryByRole("button", { name: "Graft into main" })).not.toBeInTheDocument();
  });

  it("says a branch has no commits instead of not merged", async () => {
    openHeadLed({ isEmpty: true, progress: { done: 0, total: 1, needsYou: 0 } });
    const bar = await strip();
    expect(
      await bar.findByText(
        "No commits on this branch yet. Merge waits until every node is completed: 0 of 1 node completed.",
      ),
    ).toBeInTheDocument();
  });

  it("offers no Graft and calls nothing completed on a branch without commits", async () => {
    openHeadLed({ isEmpty: true });
    const bar = await strip();
    expect(await bar.findByText("This branch has no commits yet.")).toBeInTheDocument();
    expect(bar.queryByText(/Every node is completed/)).not.toBeInTheDocument();
    expect(bar.queryByRole("button", { name: /Graft/ })).not.toBeInTheDocument();
  });

  it("keeps the HEAD's summary when a finished feature has no commits", async () => {
    openHeadLed({ isEmpty: true, doneSummary: SUMMARY });
    const bar = await strip();
    expect(await bar.findByText("This branch has no commits yet.")).toBeInTheDocument();
    expect(bar.getByText("The HEAD marked the feature done.")).toBeInTheDocument();
    expect(bar.queryByRole("button", { name: /Graft/ })).not.toBeInTheDocument();
  });

  it("shows the HEAD's summary next to Graft into main once it is done", async () => {
    openHeadLed({ doneSummary: SUMMARY });
    const bar = await strip();
    expect(await bar.findByText("The HEAD marked the feature done.")).toBeInTheDocument();
    expect(bar.getByText("Tooltips shipped.")).toBeInTheDocument();
    expect(bar.getByText("canopy/feat-tooltips: abc1234 Add tooltips.")).toBeInTheDocument();

    await graftAnyway(bar);
    expect(await bar.findByRole("alert")).toHaveTextContent("uncommitted changes");
  });

  it("hides Graft into main while the HEAD's proposal waits, and says why", async () => {
    openHeadLed({ doneSummary: SUMMARY, proposing: true });
    const bar = await strip();
    expect(await bar.findByText("The HEAD marked the feature done.")).toBeInTheDocument();
    expect(
      await bar.findByText(
        "The HEAD proposed more threads. Launch or discard the proposal before you graft.",
      ),
    ).toBeInTheDocument();
    expect(bar.queryByRole("button", { name: "Graft into main" })).not.toBeInTheDocument();
  });

  it("renders the HEAD's summary as markdown: headings, lists and inline code", async () => {
    openHeadLed({
      doneSummary: "## What shipped\n\n- `POST /api/pair-links` mints a link\n- a QR dialog",
    });
    const bar = await strip();
    expect(await bar.findByRole("heading", { name: "What shipped" })).toBeInTheDocument();
    const summary = document.querySelector("[data-feature-summary]");
    expect(summary?.querySelectorAll("ul > li")).toHaveLength(2);
    expect(summary?.querySelector("code")).toHaveTextContent("POST /api/pair-links");
    expect(summary).not.toHaveTextContent("`");
  });
});

describe("I resolved it", () => {
  it("shows the 409 reason, then commits the merge and leaves Needs you", async () => {
    open(inProject(`/r/${MOCK_FEATURE_ROOT_IDS.ready}/t/${MOCK_CONFLICT_NODE_ID}`));
    const button = await screen.findByRole("button", { name: "I resolved it" });
    await userEvent.click(button);
    const refusal = await screen.findByRole("alert");
    expect(refusal).toHaveTextContent("Still unmerged");
    expect(
      within(within(refusal).getByRole("list", { name: "Unmerged files" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "packages/web/src/features/graph/tooltip.tsx",
      "packages/web/src/features/graph/graph-canvas.tsx",
    ]);
    expect(refusal.textContent?.match(/tooltip\.tsx/g)).toHaveLength(1);

    expect(toast.success).not.toHaveBeenCalled();

    await userEvent.click(button);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Integration conflict" }),
      ).not.toBeInTheDocument(),
    );
    expect(toast.success).toHaveBeenCalledWith("Merged into the feature branch");
  });
});

describe("Let agent resolve", () => {
  it("starts the agent, toasts, and keeps both buttons off while it works", async () => {
    const app = open(inProject(`/r/${MOCK_FEATURE_ROOT_IDS.ready}/t/${MOCK_CONFLICT_NODE_ID}`));
    // Hold the start (then fall through to the mock), so it is still in flight when `click`
    // returns; at 0 ms latency the reply can land first.
    app.server.use(
      http.post("/api/threads/:id/agent-resolve-integration", async () => {
        await delay(100);
      }),
    );
    const notice = within(await screen.findByRole("region", { name: "Integration conflict" }));
    const agent = notice.getByRole("button", { name: "Let agent resolve" });
    const resolved = notice.getByRole("button", { name: "I resolved it" });
    await userEvent.click(agent);
    // While pending, both buttons are off.
    expect(agent).toBeDisabled();
    expect(resolved).toBeDisabled();
    expect(agent).toHaveAttribute("aria-busy", "true");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Agent started on the conflict"),
    );
    expect(notice.getByText(/The agent is resolving the conflict/)).toBeVisible();
    expect(agent).toBeDisabled();
    expect(resolved).toBeEnabled();
    expect(notice.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("AC-P1 wrong-project redirect", () => {
  it("moves a root link under its own project", async () => {
    const { router } = open("/p/p-ship/r/root-canopy/t/root-canopy");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(inProject("/r/root-canopy/t/root-canopy")),
    );
  });

  it("leaves a root link under its own project alone", async () => {
    const { router } = open("/p/p-ship/r/root-docs/t/root-docs");
    await screen.findByRole("heading", { level: 1 });
    expect(router.state.location.pathname).toBe("/p/p-ship/r/root-docs/t/root-docs");
  });

  it("keeps the rest of the path, the search and the hash", () => {
    expect(
      underProject("p-canopy", { pathname: "/p/p-ship/r/x/t/y", searchStr: "?a=1", hash: "m-3" }),
    ).toBe("/p/p-canopy/r/x/t/y?a=1#m-3");
  });
});
