import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HeaderSlot, HeaderSlotProvider, HeaderSlotTarget } from "../header-slot";

describe("HeaderSlot", () => {
  it("renders its children in the header target", async () => {
    render(
      <HeaderSlotProvider>
        <header data-testid="header">
          <HeaderSlotTarget />
        </header>
        <main data-testid="main">
          <HeaderSlot>
            <button type="button">New root</button>
          </HeaderSlot>
        </main>
      </HeaderSlotProvider>,
    );
    const button = await screen.findByRole("button", { name: "New root" });
    expect(screen.getByTestId("header")).toContainElement(button);
    expect(screen.getByTestId("main")).not.toContainElement(button);
  });

  it("renders its children in place without a provider", () => {
    render(
      <main data-testid="main">
        <HeaderSlot>
          <button type="button">New root</button>
        </HeaderSlot>
      </main>,
    );
    expect(screen.getByTestId("main")).toContainElement(
      screen.getByRole("button", { name: "New root" }),
    );
  });
});
