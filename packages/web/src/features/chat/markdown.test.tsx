import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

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
});
