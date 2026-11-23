import { render, screen, waitFor } from "@testing-library/react";
import type { CodeHighlighterPlugin, HighlightResult } from "streamdown";
import { describe, expect, it, vi } from "vitest";
import { holdUntilClosed, lazyCodePlugin, plainResult } from "./code-plugin";
import { Markdown } from "./markdown";

function fakeBase(
  answer: (
    ...args: Parameters<CodeHighlighterPlugin["highlight"]>
  ) => HighlightResult | null = () => null,
): CodeHighlighterPlugin {
  return {
    name: "shiki",
    type: "code-highlighter",
    getSupportedLanguages: () => ["ts"],
    getThemes: () => ["github-light", "github-dark"],
    supportsLanguage: () => true,
    highlight: vi.fn<CodeHighlighterPlugin["highlight"]>(answer),
  };
}

describe("holdUntilClosed", () => {
  it("answers an open fence with plain text and never calls Shiki", () => {
    const base = fakeBase();
    const result = holdUntilClosed(base).highlight({
      code: "const a = 1;\nconst b",
      isIncomplete: true,
      language: "ts",
      themes: ["github-light", "github-dark"],
    });
    expect(base.highlight).not.toHaveBeenCalled();
    expect(result).toEqual(plainResult("const a = 1;\nconst b"));
    expect(result?.tokens.map((line) => line[0]?.content)).toEqual(["const a = 1;", "const b"]);
  });

  it("passes a closed fence to Shiki", () => {
    const base = fakeBase();
    const callback = vi.fn<(result: HighlightResult) => void>();
    holdUntilClosed(base).highlight(
      { code: "x", isIncomplete: false, language: "ts", themes: ["github-light", "github-dark"] },
      callback,
    );
    expect(base.highlight).toHaveBeenCalledWith(
      expect.objectContaining({ code: "x", isIncomplete: false }),
      callback,
    );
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

describe("lazyCodePlugin", () => {
  const options = () => ({
    code: "x",
    language: "ts" as const,
    themes: ["github-light", "github-dark"] satisfies [string, string],
  });

  it("loads Shiki once, on the first highlight, and hands the result to the callback", async () => {
    const result = plainResult("x");
    const real = fakeBase(() => result);
    const load = vi.fn<() => Promise<CodeHighlighterPlugin>>(async () => real);
    const plugin = lazyCodePlugin(load);
    expect(plugin.getThemes()).toEqual(["github-light", "github-dark"]);
    expect(load).not.toHaveBeenCalled();

    const callback = vi.fn<(result: HighlightResult) => void>();
    expect(plugin.highlight(options(), callback)).toBeNull();
    plugin.highlight(options(), callback);
    await waitFor(() => expect(callback).toHaveBeenCalledWith(result));
    expect(load).toHaveBeenCalledTimes(1);

    expect(plugin.highlight(options(), callback)).toBe(result);
  });

  it("leaves code plain when the load fails", async () => {
    const plugin = lazyCodePlugin(async () => {
      throw new Error("chunk failed");
    });
    const callback = vi.fn<(result: HighlightResult) => void>();
    expect(plugin.highlight(options(), callback)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(callback).not.toHaveBeenCalled();
  });
});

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
