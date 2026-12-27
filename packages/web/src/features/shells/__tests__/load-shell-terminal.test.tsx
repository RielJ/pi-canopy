import { expect, it, vi } from "vitest";
import { loadedShellTerminal, loadShellTerminal } from "../load-shell-terminal";

// xterm needs a canvas, which jsdom has not.
vi.mock("../shell-terminal", () => ({ ShellTerminal: () => null }));

it("hands out the terminal without a wait once its code is here", async () => {
  expect(loadedShellTerminal()).toBeUndefined();
  const module = await loadShellTerminal();
  expect(loadedShellTerminal()).toBe(module);
});
