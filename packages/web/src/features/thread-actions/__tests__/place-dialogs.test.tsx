import { createGraphSync, type GraphSync } from "@/features/sync/graph-store";
import { ApiRequestError } from "@/lib/api/errors";
import { graphNode, graphPatch } from "@/mocks/graph-mock";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { beforeEach, expect, it, vi } from "vitest";
import { DropDialog } from "../confirm-dialogs";
import { AddBranchDialog } from "../create-branch-dialogs";
import { MoveAfterDialog } from "../move-dialog";

const { graph, request } = vi.hoisted(() => ({
  graph: { current: undefined as GraphSync | undefined },
  request: vi.fn<(route: string, options: unknown) => Promise<unknown>>(),
}));

vi.mock("@/lib/api/client", () => ({ contractRequest: request }));
vi.mock("sonner", () => {
  const show = () => vi.fn<(text: string, options?: unknown) => void>();
  return { toast: Object.assign(show(), { success: show(), error: show() }) };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => undefined }));
vi.mock("@/features/shells/ending-shells", () => ({ EndingShells: () => null }));
vi.mock("@/features/sync/sync-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/sync/sync-provider")>()),
  useGraphSubscription: () => graph.current,
}));

const node = (id: string, values: Partial<TreeNode> = {}) =>
  graphNode(id, {
    rootId: "head",
    parentId: "head",
    kind: "fork",
    title: `Title ${id}`,
    nodeLabel: id,
    lifecycle: "draft",
    status: { kind: "waiting_on_sibling" },
    ...values,
  });

function show(nodes: readonly TreeNode[], dialog: ReactNode) {
  const sync = createGraphSync("head");
  const head = node("head", { parentId: null, kind: "head", lifecycle: "active" });
  sync.applyPatch(graphPatch({ reset: true, upsertNodes: [head, ...nodes] }));
  graph.current = sync;
  render(<QueryClientProvider client={new QueryClient()}>{dialog}</QueryClientProvider>);
}

const onOpenChange = vi.fn<(open: boolean) => void>();
const props = { open: true, onOpenChange, rootId: "head", branch: { id: "1A", title: "Parser" } };

beforeEach(() => {
  vi.clearAllMocks();
  request.mockResolvedValue({ ok: true });
});

it("sends what happens to the nodes after a dropped one, and names the one that stays", async () => {
  show(
    [
      node("1A"),
      node("2A", { afterId: "1A" }),
      node("3A", { afterId: "2A" }),
      node("2B", { afterId: "1A", lifecycle: "active" }),
    ],
    <DropDialog {...props} />,
  );
  expect(screen.getByText("2 nodes that have not started come after it")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Leave them where they are" })).toBeChecked();
  await userEvent.click(screen.getByRole("radio", { name: "Drop all 2 too" }));
  await userEvent.click(screen.getByRole("button", { name: "Drop branch" }));

  expect(request).toHaveBeenCalledWith(
    "drop",
    expect.objectContaining({ params: { id: "1A" }, body: { after: "drop" } }),
  );
  expect(toast).toHaveBeenCalledWith("Dropped “Parser”", {
    description: "2B Title 2B already started, so it stays.",
  });
});

it("asks nothing about a drop when no waiting node comes after it", async () => {
  show([node("1A"), node("2B", { afterId: "1A", lifecycle: "active" })], <DropDialog {...props} />);
  expect(screen.queryByRole("radio")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Drop branch" }));
  expect(request).toHaveBeenCalledWith("drop", expect.objectContaining({ body: {} }));
});

it("keeps the move dialog and its choice when the server refuses", async () => {
  request.mockRejectedValue(
    new ApiRequestError({ kind: "api", status: 409, code: "conflict", message: "They get stuck." }),
  );
  show(
    [
      node("1A"),
      node("1B"),
      node("2A", { afterId: "1A" }),
      node("1C", { lifecycle: "dropped" }),
      node("9A", { parentId: "1B" }),
    ],
    <MoveAfterDialog {...props} />,
  );
  // Same lead only, not dropped, and not one that would move along.
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  expect(screen.getByRole("radio", { name: "2A Title 2A" })).toBeDisabled();

  await userEvent.click(screen.getByRole("checkbox", { name: "Leave 2A Title 2A where it is" }));
  await userEvent.click(screen.getByRole("radio", { name: "2A Title 2A" }));
  await userEvent.click(screen.getByRole("button", { name: "Move" }));

  expect(request).toHaveBeenCalledWith(
    "moveThread",
    expect.objectContaining({ params: { id: "1A" }, body: { to: { afterId: "2A" }, only: true } }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("They get stuck.");
  expect(screen.getByRole("radio", { name: "2A Title 2A" })).toBeChecked();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it("does not send a picked node that is dropped while the move dialog is open", async () => {
  show([node("1A"), node("1B"), node("1C")], <MoveAfterDialog {...props} />);
  await userEvent.click(screen.getByRole("radio", { name: "1B Title 1B" }));
  expect(screen.getByRole("button", { name: "Move" })).toBeEnabled();

  act(() =>
    graph.current?.applyPatch(graphPatch({ upsertNodes: [node("1B", { lifecycle: "dropped" })] })),
  );
  expect(screen.queryByRole("radio", { name: "1B Title 1B" })).toBeNull();
  expect(screen.getByRole("button", { name: "Move" })).toBeDisabled();
});

it("adds a branch in the place of another one, and keeps the text after a refusal", async () => {
  request.mockRejectedValue(
    new ApiRequestError({ kind: "api", status: 409, code: "conflict", message: "It started." }),
  );
  show(
    [node("1A")],
    <AddBranchDialog
      open
      onOpenChange={onOpenChange}
      threadId="head"
      rootId="head"
      spot={{ before: props.branch }}
    />,
  );
  await userEvent.type(screen.getByLabelText("Title"), "Lexer");
  await userEvent.type(screen.getByLabelText("Brief"), "Write it");
  await userEvent.click(screen.getByRole("button", { name: "Add branch" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("It started.");
  expect(request).toHaveBeenCalledWith(
    "addBranch",
    expect.objectContaining({
      params: { id: "head" },
      body: { title: "Lexer", brief: "Write it", mode: "discuss", beforeId: "1A" },
    }),
  );
  expect(screen.getByLabelText("Title")).toHaveValue("Lexer");
});
