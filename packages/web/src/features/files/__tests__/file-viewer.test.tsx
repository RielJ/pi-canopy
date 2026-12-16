import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FileLink } from "../file-link";
import { FileViewerProvider } from "../file-viewer-provider";
import type { FileRef } from "../parse-file-ref";

const APP_TS = [
  "export function app() {",
  "  const a = 1;",
  "  const b = 2;",
  "  return a + b;",
  "}",
].join("\n");

function fileBody(path: string, overrides: Record<string, unknown> = {}) {
  return {
    path,
    content: APP_TS,
    truncated: false,
    binary: false,
    size: APP_TS.length,
    source: "worktree",
    ...overrides,
  };
}

/** Files whose names say how they end, served as `trail/<name>.<ts|txt>`. */
const TRAILING: Record<string, string> = {
  "no-newline": "const a = 1;",
  newline: "const a = 1;\n",
  "blank-line": "const a = 1;\n\n",
};

/** `slow.ts` answers only once the test resolves this, so the loading state can't race it. */
let slowGate: Promise<void> = Promise.resolve();

/** The files route for thread `t1`, keyed by the `path` query exactly as the link sends it. */
const handlers = [
  http.get("/api/threads/:id/files", async ({ request, params }) => {
    if (params.id !== "t1") return HttpResponse.json({}, { status: 500 });
    const path = new URL(request.url).searchParams.get("path") ?? "";
    const trailing = /^trail\/([a-z-]+)\.(?:ts|txt)$/.exec(path)?.[1];
    if (trailing !== undefined && Object.hasOwn(TRAILING, trailing)) {
      return HttpResponse.json(fileBody(path, { content: TRAILING[trailing] }));
    }
    switch (path) {
      case "src/app.ts":
      case "/repo/src/app.ts":
        return HttpResponse.json(fileBody("src/app.ts"));
      case "src/other.ts":
        return HttpResponse.json(fileBody("src/other.ts", { content: "export const other = 1;" }));
      case "src/newline.ts":
        return HttpResponse.json(fileBody("src/newline.ts", { content: `${APP_TS}\n` }));
      case "slow.ts":
        await slowGate;
        return HttpResponse.json(fileBody("slow.ts"));
      case "missing.ts":
        return HttpResponse.json(
          { error: { code: "not_found", message: "No file matches missing.ts" } },
          { status: 404 },
        );
      case "../etc/passwd.txt":
        return HttpResponse.json(
          { error: { code: "invalid", message: "The path leaves the thread's directory" } },
          { status: 400 },
        );
      case "app.ts":
        return HttpResponse.json(
          {
            error: {
              code: "ambiguous",
              message: "2 files match app.ts",
              candidates: ["src/app.ts", "src/other.ts"],
            },
          },
          { status: 409 },
        );
      case "logo.png":
        return HttpResponse.json(
          fileBody("assets/logo.png", { content: "", binary: true, size: 2048 }),
        );
      case "shot.png":
        return HttpResponse.json(
          fileBody("docs/shot.png", {
            content: "",
            binary: true,
            size: 70,
            image: { mimeType: "image/png", data: "iVBORw0KGgo=" },
          }),
        );
      case "big.log":
        return HttpResponse.json(fileBody("big.log", { truncated: true, size: 1_048_576 }));
      case "deploy/server.pem":
        return HttpResponse.json(
          { error: { code: "secret", message: "deploy/server.pem may contain secrets." } },
          { status: 403 },
        );
      case "gone/root.ts":
        return HttpResponse.json(fileBody("gone/root.ts", { source: "root" }));
      case "done/branch.ts":
        return HttpResponse.json(fileBody("done/branch.ts", { source: "branch" }));
      default:
        return HttpResponse.json({ error: { code: "internal", message: "boom" } }, { status: 500 });
    }
  }),
];

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

beforeEach(() => {
  server = setupServer(...handlers);
  server.listen({ onUnhandledFrame: "error" });
});

function link(fileRef: FileRef, label = fileRef.path) {
  return (
    <FileLink key={label} fileRef={fileRef} fallback={<code>{label}</code>}>
      {label}
    </FileLink>
  );
}

function renderLinks(...refs: FileRef[]) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <FileViewerProvider threadId="t1">
        <p>{refs.map((ref) => link(ref))}</p>
      </FileViewerProvider>
    </QueryClientProvider>,
  );
}

async function openLink(path: string) {
  await userEvent.click(screen.getByRole("button", { name: path }));
  return screen.findByRole("complementary", { name: "File viewer" });
}

describe("FileViewer", () => {
  it("does not number the empty line after a final newline once highlighted", async () => {
    renderLinks({ path: "src/newline.ts" });
    const viewer = await openLink("src/newline.ts");

    // Shiki's result replaces the plain lines (colour `inherit`); wait for a real colour.
    await waitFor(
      () => {
        const spans = viewer.querySelectorAll<HTMLElement>('[data-testid="file-line"] span[style]');
        const colours = [...spans].map((span) => span.style.getPropertyValue("--sdm-c"));
        expect(colours.some((colour) => colour !== "" && colour !== "inherit")).toBe(true);
      },
      { timeout: 5000 },
    );
    const lines = within(viewer).getAllByTestId("file-line");
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toHaveTextContent("5}");
  });

  // One rule on both paths: a single final newline ends the last line and adds no row; any
  // further newline is a real, empty line that a `:N` link can select.
  describe.each([
    { view: "highlighted", ext: "ts" },
    { view: "plain", ext: "txt" },
  ])("trailing newlines, $view", ({ view, ext }) => {
    async function openLines(name: string, lines?: { start: number; end: number }) {
      const path = `trail/${name}.${ext}`;
      renderLinks({ path, lines });
      const viewer = await openLink(path);
      await within(viewer).findAllByTestId("file-line");
      // Shiki's result replaces the plain lines (colour `inherit`); wait for a real colour.
      const coloured = () =>
        [...viewer.querySelectorAll<HTMLElement>('[data-testid="file-line"] span[style]')]
          .map((span) => span.style.getPropertyValue("--sdm-c"))
          .some((colour) => colour !== "" && colour !== "inherit");
      if (view === "highlighted") {
        await waitFor(
          () => {
            if (!coloured()) throw new Error("not highlighted yet");
          },
          { timeout: 5000 },
        );
      }
      return { viewer, rows: within(viewer).getAllByTestId("file-line") };
    }

    it("shows one row for a file without a final newline", async () => {
      const { rows } = await openLines("no-newline");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent("1const a = 1;");
    });

    it("shows one row for a file with a single final newline", async () => {
      const { rows } = await openLines("newline");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent("1const a = 1;");
    });

    it("shows a blank line after the final newline as a selectable row", async () => {
      const { viewer, rows } = await openLines("blank-line", { start: 2, end: 2 });
      expect(rows).toHaveLength(2);
      expect(rows[1]).toHaveTextContent(/^2$/);
      expect(rows.map((row) => row.dataset.selected === "true")).toEqual([false, true]);
      expect(within(viewer).getByText("Line 2")).toBeInTheDocument();
    });
  });

  it("shows the file with line numbers and marks and scrolls to the selected lines", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    renderLinks({ path: "src/app.ts", lines: { start: 2, end: 3 } });
    const viewer = await openLink("src/app.ts");

    const lines = await within(viewer).findAllByTestId("file-line");
    expect(lines).toHaveLength(5);
    expect(lines[0]).toHaveTextContent("1export function app() {");
    expect(lines.map((line) => line.dataset.selected === "true")).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    expect(within(viewer).getByRole("heading", { name: "src/app.ts" })).toBeInTheDocument();
    expect(within(viewer).getByText("Lines 2–3")).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(lines[1]));
  });

  it("clamps a range that runs past the end of the file", async () => {
    renderLinks({ path: "src/app.ts", lines: { start: 4, end: 9 } });
    const viewer = await openLink("src/app.ts");

    const lines = await within(viewer).findAllByTestId("file-line");
    expect(lines.map((line) => line.dataset.selected === "true")).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(within(viewer).getByText("Lines 4–5")).toBeInTheDocument();
    expect(within(viewer).queryByText("Lines 4–9")).not.toBeInTheDocument();
  });

  it("shows no range when it starts past the end of the file", async () => {
    renderLinks({ path: "src/app.ts", lines: { start: 6, end: 8 } });
    const viewer = await openLink("src/app.ts");

    const lines = await within(viewer).findAllByTestId("file-line");
    expect(lines.filter((line) => line.dataset.selected === "true")).toEqual([]);
    expect(within(viewer).queryByText(/^Lines? /)).not.toBeInTheDocument();
  });

  it("scrolls long lines sideways under fixed line numbers", async () => {
    renderLinks({ path: "src/app.ts", lines: { start: 2, end: 2 } });
    const viewer = await openLink("src/app.ts");

    const lines = await within(viewer).findAllByTestId("file-line");
    // The code area scrolls on both axes; lines never wrap.
    expect(lines[0]?.closest(".overflow-auto")).not.toBeNull();
    // Each line number sticks to the left edge on an opaque background, and carries the range
    // marker, so both stay in view while the code scrolls under them.
    const gutter = within(lines[1]!).getByText("2");
    expect(gutter).toHaveClass("sticky", "left-0", "bg-background");
    expect(gutter.className).toContain("var(--color-primary)");
    expect(within(lines[0]!).getByText("1").className).not.toContain("var(--color-primary)");
  });

  it("colours the file with the transcript's Shiki highlighter", async () => {
    renderLinks({ path: "src/app.ts" });
    const viewer = await openLink("src/app.ts");
    const [first] = await within(viewer).findAllByTestId("file-line");
    await waitFor(
      () => {
        const coloured = [...first!.querySelectorAll<HTMLElement>("span[style]")].filter((span) =>
          span.style.getPropertyValue("--shiki-dark").startsWith("#"),
        );
        expect(coloured.map((span) => span.textContent)).toContain("export");
      },
      { timeout: 5000 },
    );
  });

  it("shows a loading skeleton until the file arrives", async () => {
    let release = () => {};
    slowGate = new Promise((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    renderLinks({ path: "slow.ts" });
    const viewer = await openLink("slow.ts");
    expect(within(viewer).getByRole("status", { name: "Loading file" })).toBeInTheDocument();
    release();
    expect(await within(viewer).findAllByTestId("file-line")).toHaveLength(5);
    expect(within(viewer).queryByRole("status", { name: "Loading file" })).not.toBeInTheDocument();
  });

  it("says when the file does not exist", async () => {
    renderLinks({ path: "missing.ts" });
    const viewer = await openLink("missing.ts");
    expect(await within(viewer).findByText("File not found")).toBeInTheDocument();
    expect(within(viewer).getByText("No file matches missing.ts")).toBeInTheDocument();
  });

  it("says when the path is not allowed", async () => {
    renderLinks({ path: "../etc/passwd.txt" });
    const viewer = await openLink("../etc/passwd.txt");
    expect(await within(viewer).findByText("Can't open this path")).toBeInTheDocument();
    expect(within(viewer).getByText("The path leaves the thread's directory")).toBeInTheDocument();
  });

  it("hides a file that may contain secrets", async () => {
    renderLinks({ path: "deploy/server.pem" });
    const viewer = await openLink("deploy/server.pem");
    expect(
      await within(viewer).findByText("Hidden: this file may contain secrets."),
    ).toBeInTheDocument();
    expect(within(viewer).queryByText("Couldn't load the file")).not.toBeInTheDocument();
    expect(within(viewer).queryAllByTestId("file-line")).toHaveLength(0);
  });

  it("says the root's current version is shown when the thread's branch is gone", async () => {
    renderLinks({ path: "gone/root.ts" });
    const viewer = await openLink("gone/root.ts");
    expect(await within(viewer).findAllByTestId("file-line")).toHaveLength(5);
    expect(
      within(viewer).getByText(
        "Showing the current version; this thread's branch no longer exists.",
      ),
    ).toBeInTheDocument();
  });

  it("shows no notice for a file read from the thread's branch or worktree", async () => {
    renderLinks({ path: "done/branch.ts" }, { path: "src/app.ts" });
    for (const path of ["done/branch.ts", "src/app.ts"]) {
      const viewer = await openLink(path);
      await within(viewer).findByRole("heading", { name: path });
      expect(await within(viewer).findAllByTestId("file-line")).toHaveLength(5);
      expect(within(viewer).queryByText(/Showing the current version/)).not.toBeInTheDocument();
    }
  });

  it("lists the candidates of an ambiguous path, and each opens its file", async () => {
    renderLinks({ path: "app.ts", lines: { start: 4, end: 4 } });
    const viewer = await openLink("app.ts");
    const list = await within(viewer).findByRole("list", { name: "Matching files" });
    const candidates = within(list).getAllByRole("button");
    expect(candidates.map((c) => c.textContent)).toEqual(["src/app.ts", "src/other.ts"]);

    await userEvent.click(candidates[0]!);
    const lines = await within(viewer).findAllByTestId("file-line");
    expect(lines).toHaveLength(5);
    expect(lines[3]).toHaveAttribute("data-selected", "true");
    expect(within(viewer).getByRole("heading", { name: "src/app.ts" })).toBeInTheDocument();
  });

  it("shows the size of a binary file instead of its content", async () => {
    renderLinks({ path: "logo.png" });
    const viewer = await openLink("logo.png");
    expect(await within(viewer).findByText("Binary file, 2 KB")).toBeInTheDocument();
    expect(within(viewer).queryAllByTestId("file-line")).toHaveLength(0);
  });

  it("shows an image file as an image that opens full size", async () => {
    renderLinks({ path: "shot.png" });
    const viewer = await openLink("shot.png");
    const image = await within(viewer).findByRole("img", { name: "docs/shot.png" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
    expect(within(viewer).getByText("PNG image, 1 KB")).toBeInTheDocument();
    expect(within(viewer).queryByText(/^Binary file/)).not.toBeInTheDocument();
    await userEvent.click(
      within(viewer).getByRole("button", { name: "Open docs/shot.png full size" }),
    );
    expect(await screen.findByRole("dialog", { name: "docs/shot.png" })).toBeInTheDocument();
  });

  it("notes a truncated file", async () => {
    renderLinks({ path: "big.log" });
    const viewer = await openLink("big.log");
    expect(
      await within(viewer).findByText("Showing the first 512 KB of 1,024 KB."),
    ).toBeInTheDocument();
  });

  it("shows a failed request with a retry", async () => {
    renderLinks({ path: "boom.ts" });
    const viewer = await openLink("boom.ts");
    expect(await within(viewer).findByText("Couldn't load the file")).toBeInTheDocument();
    expect(within(viewer).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("closes on Escape and gives focus back to the link", async () => {
    renderLinks({ path: "src/app.ts" });
    const viewer = await openLink("src/app.ts");
    await within(viewer).findAllByTestId("file-line");
    expect(viewer).toContainElement(
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "File viewer" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "src/app.ts" })).toHaveFocus();
  });

  it("closes from the close button and gives focus back to the link", async () => {
    renderLinks({ path: "src/app.ts" });
    const viewer = await openLink("src/app.ts");
    await userEvent.click(within(viewer).getByRole("button", { name: "Close file" }));
    expect(screen.queryByRole("complementary", { name: "File viewer" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "src/app.ts" })).toHaveFocus();
  });

  it("replaces the content when another link opens", async () => {
    renderLinks({ path: "src/app.ts" }, { path: "src/other.ts" });
    const viewer = await openLink("src/app.ts");
    expect(await within(viewer).findAllByTestId("file-line")).toHaveLength(5);

    await userEvent.click(screen.getByRole("button", { name: "src/other.ts" }));
    await waitFor(() =>
      expect(within(viewer).getByRole("heading", { name: "src/other.ts" })).toBeInTheDocument(),
    );
    expect(await within(viewer).findAllByTestId("file-line")).toHaveLength(1);
    expect(screen.getAllByRole("complementary", { name: "File viewer" })).toHaveLength(1);
  });

  it("copies the repo-relative path", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    renderLinks({ path: "/repo/src/app.ts" });
    const viewer = await openLink("/repo/src/app.ts");
    await within(viewer).findAllByTestId("file-line");
    await userEvent.click(within(viewer).getByRole("button", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("src/app.ts");
  });
});
