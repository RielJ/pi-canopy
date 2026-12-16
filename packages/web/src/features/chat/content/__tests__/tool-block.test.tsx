import { FileViewerContext, type FileViewerApi } from "@/features/files/file-viewer-context";
import { createThreadSync } from "@/features/sync/thread-store";
import { finishedCall, toolCall } from "@/mocks/row-builder";
import type { JsonObject } from "@pi-canopy/shared/contract/json";
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ThreadStoreContext } from "../../thread-context";
import { ToolBlock } from "../tool-block";

/** A call that finished with `text` (what the server joined to it); no result when undefined. */
function call(
  name: string,
  args: JsonObject,
  result?: { text: string; isError?: boolean },
  extra: Partial<ToolCallView> = {},
): ToolCallView {
  const base = toolCall({ id: `${name}-1`, name, args, ...extra });
  return result === undefined ? base : finishedCall(base, result);
}

function renderBlock(part: ToolCallView, viewer?: FileViewerApi) {
  const block = (
    <ThreadStoreContext value={createThreadSync("t1").store}>
      <ToolBlock call={part} />
    </ThreadStoreContext>
  );
  return render(
    viewer === undefined ? (
      block
    ) : (
      <FileViewerContext.Provider value={viewer}>{block}</FileViewerContext.Provider>
    ),
  );
}

describe("ToolBlock file links (W10.7)", () => {
  it.each([
    ["read", "Read"],
    ["edit", "Edited"],
    ["write", "Wrote"],
  ])("opens the path a %s call names, without toggling the block", async (name, verb) => {
    const open = vi.fn<FileViewerApi["open"]>();
    renderBlock(call(name, { path: "packages/server/src/features/auth/auth.ts" }, { text: "ok" }), {
      open,
    });

    const link = screen.getByRole("button", {
      name: "packages/server/src/features/auth/auth.ts",
    });
    await userEvent.click(link);
    expect(open).toHaveBeenCalledWith({
      fileRef: { path: "packages/server/src/features/auth/auth.ts" },
      trigger: link,
    });
    const toggle = screen.getByRole("button", {
      expanded: false,
      name: verb,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The link is not nested inside the toggle button.
    expect(toggle).not.toContainElement(link);
  });

  it("selects the lines a read call's offset and limit cover", async () => {
    const open = vi.fn<FileViewerApi["open"]>();
    renderBlock(call("read", { path: "src/app.ts", offset: 10, limit: 5 }, { text: "ok" }), {
      open,
    });
    await userEvent.click(screen.getByRole("button", { name: "src/app.ts" }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ fileRef: { path: "src/app.ts", lines: { start: 10, end: 14 } } }),
    );
  });

  it("keeps other tools' arguments and shell commands as text", () => {
    const open = vi.fn<FileViewerApi["open"]>();
    renderBlock(call("grep", { pattern: "src/app.ts" }, { text: "ok" }), { open });
    renderBlock(call("bash", { command: "cat src/app.ts" }, { text: "ok" }), { open });
    expect(screen.queryByRole("button", { name: "src/app.ts" })).not.toBeInTheDocument();
  });

  it("keeps the path as text when no viewer is mounted", () => {
    renderBlock(call("read", { path: "src/app.ts" }, { text: "ok" }));
    expect(screen.getByText("src/app.ts").closest("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("ToolBlock copy (W10 item 8)", () => {
  it("copies a shell call's command and its output once expanded", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock
          call={call(
            "bash",
            { command: "git log --oneline -3" },
            { text: "abc123 first\ndef456 second" },
          )}
        />
      </ThreadStoreContext>,
    );
    await userEvent.click(screen.getByRole("button", { expanded: false }));

    // Two buttons in one corner: the command's shows a terminal, so it doesn't read as a duplicate.
    const commandIcon = screen.getByRole("button", { name: "Copy command" }).querySelector("svg");
    const outputIcon = screen.getByRole("button", { name: "Copy output" }).querySelector("svg");
    expect(commandIcon).toHaveClass("lucide-square-terminal");
    expect(outputIcon).toHaveClass("lucide-copy");

    await userEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith("git log --oneline -3");
    await userEvent.click(screen.getByRole("button", { name: "Copy output" }));
    expect(writeText).toHaveBeenLastCalledWith("abc123 first\ndef456 second");
  });

  it("has no Copy command button on a non-shell call, but copies its output", async () => {
    const writeText = stubClipboard();
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock call={call("grep", { pattern: "auth" }, { text: "auth.ts:1" })} />
      </ThreadStoreContext>,
    );
    await userEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.queryByRole("button", { name: "Copy command" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Copy output" }));
    expect(writeText).toHaveBeenLastCalledWith("auth.ts:1");
  });

  it("copies an unknown tool's arguments and its error from the corner of each block", async () => {
    const writeText = stubClipboard();
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock
          call={call(
            "run_check",
            { command: "pnpm test", timeoutSeconds: 300 },
            { text: "fail: pnpm test", isError: true },
          )}
        />
      </ThreadStoreContext>,
    );
    // A failed call starts open.

    await userEvent.click(screen.getByRole("button", { name: "Copy arguments" }));
    expect(writeText).toHaveBeenLastCalledWith(
      JSON.stringify({ command: "pnpm test", timeoutSeconds: 300 }, null, 2),
    );
    await userEvent.click(screen.getByRole("button", { name: "Copy error" }));
    expect(writeText).toHaveBeenLastCalledWith("fail: pnpm test");
    expect(screen.queryByRole("button", { name: "Copy output" })).not.toBeInTheDocument();
  });
});

describe("ToolBlock edit preview", () => {
  const PATCH = [
    "--- src/app.ts",
    "+++ src/app.ts",
    "@@ -10,4 +10,10 @@",
    " const rows = useRows();",
    "-return rows;",
    ...Array.from({ length: 7 }, (_, i) => `+added ${i}`),
    " }",
    "",
  ].join("\n");

  /** The edit call: running, finished with the patch, or failed. */
  function edit(state: "running" | "done" | "failed"): ToolCallView {
    const args = { path: "src/app.ts" };
    if (state === "running") return call("edit", args);
    if (state === "failed") return call("edit", args, { text: "oldText not found", isError: true });
    return call("edit", args, { text: "ok" }, { patch: PATCH });
  }

  function renderEdit(part: ToolCallView) {
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock call={part} />
      </ThreadStoreContext>,
    );
  }

  it("shows the first changed lines under a closed edit, numbered", () => {
    renderEdit(edit("done"));
    const preview = screen.getByRole("figure", { name: "Changes in src/app.ts" });
    expect(preview).toHaveTextContent("10");
    expect(preview).toHaveTextContent("return rows;");
    expect(preview).toHaveTextContent("added 2");
    expect(preview).not.toHaveTextContent("added 3");
    expect(screen.getByRole("button", { expanded: false, name: /^Edited/ })).toBeInTheDocument();
  });

  it("opens the full diff from Show N more lines, and hides the preview", async () => {
    renderEdit(edit("done"));
    await userEvent.click(screen.getByRole("button", { name: "Show 5 more lines" }));
    expect(screen.queryByRole("figure", { name: /^Changes in/ })).not.toBeInTheDocument();
    const full = screen.getByRole("figure", { name: "All changes in src/app.ts" });
    expect(full).toHaveTextContent("added 6");
    // Numbered like the preview, without the patch's file and hunk headers.
    expect(full).toHaveTextContent("16");
    expect(full).not.toHaveTextContent("@@");
  });

  it("collapses the full diff back to the preview with Show less", async () => {
    renderEdit(edit("done"));
    await userEvent.click(screen.getByRole("button", { name: "Show 5 more lines" }));
    await userEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByRole("figure", { name: /^All changes in/ })).not.toBeInTheDocument();
    expect(screen.getByRole("figure", { name: "Changes in src/app.ts" })).toBeInTheDocument();
  });

  it("has no preview while the edit runs or when it failed", () => {
    renderEdit(edit("running"));
    renderEdit(edit("failed"));
    expect(screen.queryByRole("figure", { name: /^Changes in/ })).not.toBeInTheDocument();
  });
});

function stubClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });
  return writeText;
}
