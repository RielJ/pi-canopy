import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SelectOptions } from "../select-answer";

const PROMPT = {
  kind: "select" as const,
  title: "Which checks?",
  options: [
    { label: "Types", description: "Runs the type checker." },
    { label: "Lint" },
    { label: "Tests" },
  ],
};

it("sends a single choice on click, and shows each option's description", async () => {
  const onSend = vi.fn<(choices: string[]) => void>();
  render(<SelectOptions prompt={{ ...PROMPT, multiSelect: false }} busy={false} onSend={onSend} />);
  expect(screen.getByText("Runs the type checker.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Lint" }));
  expect(onSend).toHaveBeenCalledExactlyOnceWith(["Lint"]);
});

it("sends several choices together, in the card's order", async () => {
  const onSend = vi.fn<(choices: string[]) => void>();
  render(<SelectOptions prompt={{ ...PROMPT, multiSelect: true }} busy={false} onSend={onSend} />);
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Tests" }));
  await userEvent.click(screen.getByRole("button", { name: /^Types/ }));
  expect(onSend).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Send 2 choices" }));
  expect(onSend).toHaveBeenCalledExactlyOnceWith(["Types", "Tests"]);
});
