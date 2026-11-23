import { FileViewerContext, type FileViewerApi } from "@/features/files";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown";

function withViewer(children: ReactNode) {
  const open = vi.fn<FileViewerApi["open"]>();
  const view = render(
    <FileViewerContext.Provider value={{ open }}>{children}</FileViewerContext.Provider>,
  );
  return { open, view };
}

// A pnpm store path: GFM reads `types+node@24.3.0_typescript` as an e-mail address.
const STORE_PATH =
  "node_modules/.pnpm/@earendil-works+pi-durable@1.6.0_@types+node@24.3.0_typescript@5.9.3/dist";

describe("Markdown", () => {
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
