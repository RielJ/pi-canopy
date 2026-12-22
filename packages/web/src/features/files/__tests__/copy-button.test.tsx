import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COPIED_RESET_MS, CopyButton, copyText } from "../copy-button";

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
});

function stubClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

describe("CopyButton", () => {
  it("copies, says Copied with a check and announces it, then resets after 2 s", async () => {
    vi.useFakeTimers();
    const writeText = stubClipboard();
    render(<CopyButton label="Copy command" showLabel copy={() => copyText("pnpm test")} />);

    const button = screen.getByRole("button", { name: "Copy command" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith("pnpm test");
    expect(button).toHaveTextContent("Copied");
    expect(button).toHaveAttribute("data-copied", "true");
    expect(screen.getByText("Copied", { selector: "[aria-live]" })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(COPIED_RESET_MS - 1);
    });
    expect(button).toHaveTextContent("Copied");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button).toHaveTextContent("Copy command");
    expect(button).not.toHaveAttribute("data-copied");
  });

  it("stays a copy button when the clipboard refuses", async () => {
    render(<CopyButton label="Copy path" copy={() => Promise.reject(new Error("denied"))} />);
    const button = screen.getByRole("button", { name: "Copy path" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).not.toHaveAttribute("data-copied");
  });
});
