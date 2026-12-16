import { FileViewerContext, type FileViewerApi } from "@/features/files/file-viewer-context";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MARKDOWN_HEADINGS } from "../../transcript/scroll/transcript-nav";
import { Markdown } from "../markdown";

function withViewer(children: ReactNode) {
  const open = vi.fn<FileViewerApi["open"]>();
  const view = render(
    <FileViewerContext.Provider value={{ open }}>{children}</FileViewerContext.Provider>,
  );
  return { open, view };
}

// A pnpm store path: GFM reads `types+node@24.3.0_typescript` as an e-mail address.
const STORE_PATH =
  "node_modules/.pnpm/@acme-labs+conversation-store@1.6.0_@types+node@24.3.0_typescript@5.9.3/dist";

describe("Markdown", () => {
  it("sets card size unless a transcript row asks for the reading size", () => {
    const card = render(<Markdown text="brief" />).container.firstElementChild;
    expect(card).toHaveClass("chat-markdown", "chat-markdown-card");
    expect(card).not.toHaveClass("chat-markdown-transcript");
    const row = render(<Markdown text="reply" variant="transcript" />).container.firstElementChild;
    expect(row).toHaveClass("chat-markdown", "chat-markdown-transcript");
    expect(row).not.toHaveClass("chat-markdown-card");
  });

  it("renders an empty header cell as a plain cell, so no <th> is empty (axe empty-table-header)", async () => {
    const { container } = render(
      <Markdown text={"| | Router A | Router B |\n|---|---|---|\n| Typed | Yes | No |\n"} />,
    );
    await screen.findByText("Router A");
    const headerCells = [...container.querySelectorAll("thead tr > *")];
    expect(headerCells.map((cell) => cell.tagName)).toEqual(["TD", "TH", "TH"]);
    for (const th of container.querySelectorAll("th")) expect(th.textContent?.trim()).not.toBe("");
  });

  it("marks a bold-only title paragraph for the outline, in the same order the outline counts", async () => {
    const { container } = render(
      <Markdown
        text={
          "## Real\n\n**Bold lead** and more.\n\n**Why it is weak**\n\n- **accept**\n\n**Options:**"
        }
      />,
    );
    await screen.findByText("Why it is weak");
    const marked = [...container.querySelectorAll("[data-outline-heading]")];
    expect(marked.map((node) => [node.tagName, node.textContent])).toEqual([
      ["P", "Why it is weak"],
      ["P", "Options:"],
    ]);
    const counted = [...container.querySelectorAll(MARKDOWN_HEADINGS)];
    expect(counted.map((node) => node.textContent)).toEqual(["Real", "Why it is weak", "Options:"]);
  });

  it("keeps a bare-text address as text in what the user typed", async () => {
    const { container } = render(
      <Markdown text={`See ${STORE_PATH} and [the docs](https://example.com/docs).`} typed />,
    );
    // The marked-up link stays a link (streamdown renders links as buttons behind a confirm).
    expect(await screen.findByRole("button", { name: "the docs" })).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(container).toHaveTextContent(STORE_PATH);
  });

  it("keeps a mailto link the writer marked up", async () => {
    render(<Markdown text="[write to us](mailto:team@example.com)" typed />);
    expect(await screen.findByRole("button", { name: "write to us" })).toBeVisible();
  });

  it("autolinks bare addresses in model text, as GFM does", async () => {
    render(<Markdown text={`See ${STORE_PATH}.`} />);
    expect(
      await screen.findByRole("button", { name: "types+node@24.3.0_typescript" }),
    ).toBeVisible();
  });

  describe("file links (W10.7)", () => {
    it("opens a path in model text in the viewer, with its lines", async () => {
      const { open } = withViewer(
        <Markdown text="Added `crates/ship/std/01-core.sexp` and `auth.ts:12-20` (`Meta.MapPart`)." />,
      );
      const link = await screen.findByRole("button", { name: "crates/ship/std/01-core.sexp" });
      expect(screen.queryByRole("button", { name: "Meta.MapPart" })).not.toBeInTheDocument();
      expect(screen.getByText("Meta.MapPart").tagName).toBe("CODE");

      await userEvent.click(link);
      expect(open).toHaveBeenCalledWith({
        fileRef: { path: "crates/ship/std/01-core.sexp" },
        trigger: link,
      });
      await userEvent.click(screen.getByRole("button", { name: "auth.ts:12-20" }));
      expect(open).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileRef: { path: "auth.ts", lines: { start: 12, end: 20 } } }),
      );
    });

    it("keeps paths in code blocks and in what the user typed as text", async () => {
      withViewer(
        <>
          <Markdown text={"I typed `src/app.ts`."} typed />
          <Markdown text={"```ts\nsrc/app.ts\n```"} />
        </>,
      );
      expect(await screen.findAllByText(/src\/app\.ts/)).not.toHaveLength(0);
      expect(screen.queryByRole("button", { name: "src/app.ts" })).not.toBeInTheDocument();
    });

    it("renders plain inline code when no viewer is mounted", async () => {
      render(<Markdown text="See `src/app.ts`." />);
      expect((await screen.findByText("src/app.ts")).tagName).toBe("CODE");
      expect(screen.queryByRole("button", { name: "src/app.ts" })).not.toBeInTheDocument();
    });
  });
});

/** Token spans Shiki coloured: streamdown writes a colour to `--sdm-c` (plain tokens get `inherit`). */
function colouredSpans(block: Element | undefined): Element[] {
  if (block === undefined) return [];
  return [...block.querySelectorAll("span[style]")].filter((span) => {
    const colour = /--sdm-c:\s*([^;]+)/.exec(span.getAttribute("style") ?? "")?.[1]?.trim();
    return colour !== undefined && colour !== "inherit";
  });
}

describe("Markdown code blocks", () => {
  it("shows an open fence as plain text, then highlights it once the fence closes", async () => {
    const open =
      "```ts\nconst done = 1;\n```\n\nThen:\n\n```ts\nconst answer: number = 42;\nconst more";
    const { container, rerender } = render(<Markdown text={open} streaming />);
    const blocks = () => [...container.querySelectorAll("[data-streamdown='code-block']")];

    await screen.findByText(/const more/);
    // The closed block is highlighted, so Shiki and the grammar have loaded...
    await waitFor(() => expect(colouredSpans(blocks()[0]).length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    // ...and the open one is still plain.
    expect(blocks()[1]).toHaveAttribute("data-incomplete", "true");
    expect(colouredSpans(blocks()[1])).toEqual([]);

    rerender(<Markdown text={`${open} = 1;\n\`\`\`\n`} streaming />);
    await waitFor(() => expect(colouredSpans(blocks()[1]).length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    expect(blocks()[1]).not.toHaveAttribute("data-incomplete");
  }, 20_000);
});

describe("Markdown copy and download (W10 item 8)", () => {
  class FakeClipboardItem {
    constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
  }

  it("copies a code block's raw code from the header button", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    const { container } = render(<Markdown text={"```ts\nconst a = 1;\nconst b = `x`;\n```"} />);
    const header = container.querySelector<HTMLElement>('[data-streamdown="code-block"]');
    if (header === null) throw new Error("no code block");
    // fireEvent, not userEvent: userEvent swaps in its own clipboard stub.
    await act(async () => {
      fireEvent.click(within(header).getByRole("button", { name: "Copy Code" }));
    });
    expect(writeText).toHaveBeenCalledWith("const a = 1;\nconst b = `x`;\n");
  });

  it("offers Copy image and Download on a Markdown image", () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      value: { write: vi.fn<() => Promise<void>>() },
      configurable: true,
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, "clipboard");
    });
    render(<Markdown text={"![chart](https://example.com/chart.png)"} />);
    expect(screen.getByRole("img", { name: "chart" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy image" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download image" })).toBeInTheDocument();
  });

  it("opens a Markdown image full size on click", async () => {
    render(<Markdown text={"![chart](https://example.com/chart.png)"} />);
    await userEvent.click(screen.getByRole("button", { name: "Open chart full size" }));
    const dialog = await screen.findByRole("dialog", { name: "chart" });
    expect(within(dialog).getByRole("img", { name: "chart" })).toHaveAttribute(
      "src",
      "https://example.com/chart.png",
    );
  });
});
