import { useThreadFacts } from "@/features/chat/header/thread-facts";
import { SyncProvider } from "@/features/sync/sync-provider";
import { threadView } from "@/mocks/thread-fixtures";
import { sampleData } from "@/mocks/fixtures";
import { createMockApi } from "@/mocks/handlers";
import { renderInProject, TEST_PROJECT_ID } from "@/test/project-router";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { TagEditor } from "../tag-editor";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "t-router";
const EXISTING = ["web", "routing", "auth", "server", "web-perf", "design"];

/** The editor on the thread's header, as the chat header mounts it. */
function Harness() {
  const thread = useThreadFacts(THREAD);
  if (thread === undefined) return null;
  return (
    <TagEditor
      threadId={THREAD}
      tags={thread.tags}
      suggestedTags={thread.suggestedTags}
      existing={EXISTING}
    />
  );
}

async function renderEditor(patch: Partial<ChatListItem> = {}) {
  const { roots, threads } = sampleData(Date.now());
  const mock = createMockApi({
    signedIn: true,
    roots,
    rootProjects: Object.fromEntries(roots.map((root) => [root.id, TEST_PROJECT_ID])),
    threads: threads.map((t) => (t.id === THREAD ? { ...t, ...patch } : t)),
    threadViews: { [THREAD]: threadView({ entries: [] }) },
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  renderInProject(
    <SyncProvider>
      <Harness />
    </SyncProvider>,
  );
  const input = await screen.findByRole("combobox", { name: "Tags" });
  return { mock, input, user: userEvent.setup() };
}

const chips = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

describe("TagEditor", () => {
  it("adds a typed tag, normalised, and saves the list with PATCH", async () => {
    const { mock, input, user } = await renderEditor();
    expect(chips("Tags")).toEqual(["web", "routing"]);
    await user.type(input, "  Router Spike {Enter}");
    await waitFor(() => expect(chips("Tags")).toEqual(["web", "routing", "router-spike"]));
    expect(mock.state.patches).toEqual([
      expect.objectContaining({ threadId: THREAD, tags: ["web", "routing", "router-spike"] }),
    ]);
    expect(input).toHaveValue("");
  });

  it("removes a tag with its ×, and the last one with Backspace in the empty input", async () => {
    const { mock, input, user } = await renderEditor();
    await user.click(screen.getByRole("button", { name: "Remove tag web" }));
    await waitFor(() => expect(chips("Tags")).toEqual(["routing"]));
    await user.click(input);
    await user.keyboard("{Backspace}");
    await waitFor(() => expect(screen.queryByRole("list", { name: "Tags" })).toBeNull());
    expect(mock.state.patches.map((p) => p.tags)).toEqual([["routing"], []]);
  });

  it("shows an inline error for an invalid tag and saves nothing", async () => {
    const { mock, input, user } = await renderEditor();
    await user.type(input, "-oops{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/letters, digits and "-"/);
    expect(input).toHaveAttribute("aria-invalid", "true");
    await user.clear(input);
    await user.type(input, "x".repeat(25) + "{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("A tag is at most 24 characters.");
    // Typing again clears the error.
    await user.type(input, "{Backspace}");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mock.state.patches).toEqual([]);
  });

  it("disables the input at 8 tags", async () => {
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const { input, user } = await renderEditor({ tags: eight.slice(0, 7) });
    expect(input).toBeEnabled();
    await user.type(input, "h{Enter}");
    await waitFor(() => expect(input).toBeDisabled());
    expect(screen.getByText(/at most 8 tags/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove tag a" }));
    await waitFor(() => expect(input).toBeEnabled());
  });

  it("autocompletes from existing tags; arrows and Enter, or a click, pick one", async () => {
    const { mock, input, user } = await renderEditor();
    await user.type(input, "WE");
    const list = screen.getByRole("listbox", { name: "Existing tags" });
    // "web" is already on the thread; prefix matches come before substring ones.
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["web-perf"]);
    await user.clear(input);
    await user.type(input, "e");
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["design", "server", "web-perf"]);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      within(list).getByRole("option", { name: "server" }).id,
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(chips("Tags")).toEqual(["web", "routing", "server"]));
    await user.type(input, "des");
    await user.click(screen.getByRole("option", { name: "design" }));
    await waitFor(() => expect(chips("Tags")).toEqual(["web", "routing", "server", "design"]));
    expect(mock.state.patches.map((p) => p.tags?.at(-1))).toEqual(["server", "design"]);
  });

  it("accepts a suggestion with + (acceptTag), which moves it to the tags", async () => {
    const { mock, user } = await renderEditor();
    expect(chips("Suggested tags")).toEqual(["tanstack", "spike"]);
    await user.click(screen.getByRole("button", { name: "Add suggested tag tanstack" }));
    await waitFor(() => expect(chips("Tags")).toEqual(["web", "routing", "tanstack"]));
    expect(chips("Suggested tags")).toEqual(["spike"]);
    expect(mock.state.tagActions).toEqual([
      { threadId: THREAD, action: "accept", tag: "tanstack", requestId: expect.any(String) },
    ]);
  });

  it("dismisses a suggestion with × (dismissTag)", async () => {
    const { mock, user } = await renderEditor();
    await user.click(screen.getByRole("button", { name: "Dismiss suggested tag spike" }));
    await waitFor(() => expect(chips("Suggested tags")).toEqual(["tanstack"]));
    expect(chips("Tags")).toEqual(["web", "routing"]);
    expect(mock.state.tagActions).toEqual([
      { threadId: THREAD, action: "dismiss", tag: "spike", requestId: expect.any(String) },
    ]);
  });
});
