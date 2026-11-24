import { FileViewerContext, type FileViewerApi } from "@/features/files/file-viewer-context";
import { createThreadSync } from "@/features/sync/thread-store";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ThreadStoreContext } from "../thread-context";
import { ToolBlock } from "./tool-block";
import type { ToolCallPart, ToolResultMessage } from "../transcript/transcript-model";

function call(name: string, args: ToolCallPart["arguments"]): ToolCallPart {
  return { type: "toolCall", id: `${name}-1`, name, arguments: args };
}

function renderBlock(part: ToolCallPart, viewer?: FileViewerApi) {
  const block = (
    <ThreadStoreContext value={createThreadSync("t1").store}>
      <ToolBlock call={part} result={undefined} />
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
  it.each(["read", "edit", "write"])(
    "opens the path a %s call names, without toggling the block",
    async (name) => {
      const open = vi.fn<FileViewerApi["open"]>();
      renderBlock(call(name, { path: "packages/server/src/features/auth/auth.ts" }), { open });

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
        name: (label) => label.startsWith(name),
      });
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      // The link is not nested inside the toggle button.
      expect(toggle).not.toContainElement(link);
    },
  );

  it("selects the lines a read call's offset and limit cover", async () => {
    const open = vi.fn<FileViewerApi["open"]>();
    renderBlock(call("read", { path: "src/app.ts", offset: 10, limit: 5 }), { open });
    await userEvent.click(screen.getByRole("button", { name: "src/app.ts" }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ fileRef: { path: "src/app.ts", lines: { start: 10, end: 14 } } }),
    );
  });

  it("keeps other tools' arguments and shell commands as text", () => {
    const open = vi.fn<FileViewerApi["open"]>();
    renderBlock(call("grep", { pattern: "src/app.ts" }), { open });
    renderBlock(call("bash", { command: "cat src/app.ts" }), { open });
    expect(screen.queryByRole("button", { name: "src/app.ts" })).not.toBeInTheDocument();
  });

  it("keeps the path as text when no viewer is mounted", () => {
    renderBlock(call("read", { path: "src/app.ts" }));
    expect(screen.getByText("src/app.ts").closest("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("ToolBlock copy (W10 item 8)", () => {
  function result(text: string): ToolResultMessage {
    return {
      role: "toolResult",
      toolCallId: "bash-1",
      toolName: "bash",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 0,
    };
  }

  it("copies a shell call's command and its output once expanded", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock
          call={call("bash", { command: "git log --oneline -3" })}
          result={result("abc123 first\ndef456 second")}
        />
      </ThreadStoreContext>,
    );
    await userEvent.click(screen.getByRole("button", { expanded: false }));

    await userEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith("git log --oneline -3");
    await userEvent.click(screen.getByRole("button", { name: "Copy output" }));
    expect(writeText).toHaveBeenLastCalledWith("abc123 first\ndef456 second");
  });

  it("has no copy buttons on a non-shell call", async () => {
    render(
      <ThreadStoreContext value={createThreadSync("t1").store}>
        <ToolBlock call={call("grep", { pattern: "auth" })} result={result("auth.ts:1")} />
      </ThreadStoreContext>,
    );
    await userEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.queryByRole("button", { name: "Copy command" })).not.toBeInTheDocument();
  });
});
