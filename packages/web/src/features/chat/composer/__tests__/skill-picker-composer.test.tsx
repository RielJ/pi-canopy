// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import { createMockApi } from "@/mocks/handlers";
import { createSettingsMockState } from "@/mocks/settings-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatDropzone } from "../composer";
import { threadChatSource } from "../../chat-source";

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

/** A composer in `p-ship`, where `design` is switched off for the project. */
function renderComposer() {
  const settings = createSettingsMockState();
  const shop = settings.projectSettings.get("p-ship");
  if (shop === undefined) throw new Error("no p-ship in the settings mock");
  settings.projectSettings.set("p-ship", { ...shop, skills: { design: "off" } });
  const mock = createMockApi({ signedIn: true, settings });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries: [userEntry(1, "question")] }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDropzone
        source={threadChatSource({ threadId: "t1" })}
        store={sync.store}
        projectId="p-ship"
      >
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

// CP3a-2: retype to contract rows
describe.skip("the / skill picker (FR-S6, AC-S2)", () => {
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

  it("picks with the keyboard: arrows move, Enter inserts /skill:name (F26)", async () => {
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
    expect(textbox).toHaveValue("/skill:systematic-debugging ");
    // The pick did not send; the message goes out on the next Enter with the short reference.
    expect(mock.state.sentMessages).toHaveLength(0);
    await user.type(textbox, "Fix the flaky test{Enter}");
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe("/skill:systematic-debugging Fix the flaky test");
  });

  it("picks with a tap, and Esc closes the list without clearing the draft", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "/td");
    await user.click(await screen.findByRole("option", { name: /tdd/ }));
    expect(textbox).toHaveValue("/skill:tdd ");
    expect(textbox).toHaveFocus();

    await user.clear(textbox);
    await user.type(textbox, "/sys");
    await screen.findByRole("listbox", { name: "Skills" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(textbox).toHaveValue("/sys");
  });

  it("opens on a slash after words and keeps them when it picks (F54)", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "Fix the flaky test /td");
    await user.click(await screen.findByRole("option", { name: /tdd/ }));
    expect(textbox).toHaveValue("Fix the flaky test /skill:tdd ");
  });

  it("opens on a slash typed at the start of a draft and puts the caret after the pick (F54)", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "fix it");
    await user.type(textbox, "/td", { initialSelectionStart: 0, initialSelectionEnd: 0 });
    await screen.findByRole("listbox", { name: "Skills" });
    await user.keyboard("{Enter}");
    expect(textbox).toHaveValue("/skill:tdd fix it");
    await waitFor(() => expect(textbox).toHaveProperty("selectionStart", 11));
  });

  it("puts the caret after the ref in the same event, so a fast keystroke lands there (F57)", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer();
    await user.type(textbox, "fix it");
    await user.type(textbox, "/td", { initialSelectionStart: 0, initialSelectionEnd: 0 });
    await screen.findByRole("listbox", { name: "Skills" });
    await user.keyboard("{Enter}");
    // No waitFor: a key typed before the next frame must land after the ref, not at the end.
    expect(textbox).toHaveProperty("selectionStart", 11);
    await user.keyboard("now ");
    expect(textbox).toHaveValue("/skill:tdd now fix it");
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
