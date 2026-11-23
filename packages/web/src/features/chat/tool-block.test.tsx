import { FileViewerContext, type FileViewerApi } from "@/features/files";
import { createThreadSync } from "@/features/sync";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ThreadStoreContext } from "./thread-context";
import { ToolBlock } from "./tool-block";
import type { ToolCallPart } from "./transcript-model";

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
