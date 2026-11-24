import { createThreadSync } from "@/features/sync/thread-store";
import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState } from "@/mocks/settings-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatDropzone } from "./composer";

vi.mock("react-textarea-autosize", () => ({
  default: ({ minRows: _min, maxRows: _max, ...props }: Record<string, unknown>) => (
    <textarea {...props} />
  ),
}));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** A composer in `proj-shop`, where `design` is switched off for the project. */
function renderComposer() {
  const settings = createSettingsMockState();
  const shop = settings.projectSettings.get("proj-shop");
  if (shop === undefined) throw new Error("no proj-shop in the settings mock");
  settings.projectSettings.set("proj-shop", { ...shop, skills: { design: false } });
  const mock = createMockApi({ signedIn: true, settings });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries: [userEntry(1, "question")] }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDropzone threadId="t1" store={sync.store} projectId="proj-shop">
        <div />
      </ChatDropzone>
    </QueryClientProvider>,
  );
  return { mock, textbox: screen.getByRole("textbox", { name: "Message text" }) };
}

function optionNames() {
  const list = screen.getByRole("listbox", { name: "Skills" });
  return within(list)
    .getAllByRole("option")
    .map((option) => option.querySelector(".font-mono")?.textContent);
}

describe("the / skill picker (FR-S6, AC-S2)", () => {
  it("lists only the project's enabled skills, and typing filters them", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/");
    await screen.findByRole("listbox", { name: "Skills" });
    // `design` is off for the project and `release-notes` is missing from disk.
    expect(optionNames()).toEqual(["tdd", "systematic-debugging", "pi-durable"]);
    expect(textbox).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0]?.id);

    await user.type(textbox, "pi");
    expect(optionNames()).toEqual(["pi-durable"]);
  });

  it("picks with the keyboard: arrows move, Enter inserts the skill block", async () => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer();
    await user.type(textbox, "/");
    await screen.findByRole("listbox", { name: "Skills" });
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /systematic-debugging/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(textbox).toHaveValue(
      '<skill name="systematic-debugging" location="/Users/dev/.pi/agent/skills/systematic-debugging/SKILL.md">\n' +
        "References are relative to /Users/dev/.pi/agent/skills/systematic-debugging.\n</skill>\n\n",
    );
    // The pick did not send; the message goes out on the next Enter, block first.
    expect(mock.state.sentMessages).toHaveLength(0);
    await user.type(textbox, "Fix the flaky test{Enter}");
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toMatch(
      /^<skill name="systematic-debugging" location="[^"]+">[\s\S]*<\/skill>\n\nFix the flaky test$/,
    );
  });

  it("picks with a tap, and Esc closes the list without clearing the draft", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/td");
    await user.click(await screen.findByRole("option", { name: /tdd/ }));
    expect(textbox).toHaveDisplayValue(/^<skill name="tdd" /);
    expect(textbox).toHaveFocus();

    await user.clear(textbox);
    await user.type(textbox, "/sys");
    await screen.findByRole("listbox", { name: "Skills" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(textbox).toHaveValue("/sys");
  });

  it("closes once the draft is more than a slash word", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/tdd");
    await screen.findByRole("listbox", { name: "Skills" });
    await user.type(textbox, " now");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
