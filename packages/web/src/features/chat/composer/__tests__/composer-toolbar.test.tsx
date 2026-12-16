// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { threadView } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatDropzone } from "../composer";
import { threadChatSource } from "../../chat-source";
import { ComposerActionsContext } from "../composer-actions";
import { BuildButton, ForkCountChip, openBranchCount } from "../composer-toolbar";

describe("openBranchCount", () => {
  it("counts the unsettled branches of open groups only", () => {
    const open = forkGroup({
      anchorEntryId: "1",
      id: "g1",
      state: "open",
      branches: [
        forkBranch("b1", { status: { kind: "done" }, canComplete: false }),
        forkBranch("b2"),
        forkBranch("b3"),
      ],
    });
    const cancelled = forkGroup({
      anchorEntryId: "1",
      id: "g2",
      state: "cancelled",
      branches: [forkBranch("b4")],
    });
    expect(openBranchCount([open, cancelled])).toBe(2);
    expect(openBranchCount([])).toBe(0);
  });
});

describe("ForkCountChip", () => {
  it("renders nothing without open branches", () => {
    const { container } = render(<ForkCountChip count={0} onOpen={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is a button that hands itself to onOpen", async () => {
    const onOpen = vi.fn<(chip: HTMLElement) => void>();
    render(<ForkCountChip count={2} onOpen={onOpen} />);
    const chip = screen.getByRole("button", { name: "2 open branches: show lineage" });
    await userEvent.click(chip);
    expect(onOpen).toHaveBeenCalledWith(chip);
  });
});

describe("BuildButton", () => {
  it("calls build on click", async () => {
    const build = vi.fn<() => void>();
    render(
      <ComposerActionsContext value={{ build, sending: false, building: false, queued: false }}>
        <BuildButton />
      </ComposerActionsContext>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Build" }));
    expect(build).toHaveBeenCalledOnce();
  });

  it("is disabled while any send is in flight", () => {
    render(
      <ComposerActionsContext
        value={{ build: () => {}, sending: true, building: false, queued: false }}
      >
        <BuildButton />
      </ComposerActionsContext>,
    );
    expect(screen.getByRole("button", { name: "Build" })).toBeDisabled();
  });

  it("renders nothing while the thread's build is queued", () => {
    const { container } = render(
      <ComposerActionsContext
        value={{ build: () => {}, sending: false, building: false, queued: true }}
      >
        <BuildButton />
      </ComposerActionsContext>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing outside a composer", () => {
    const { container } = render(<BuildButton />);
    expect(container).toBeEmptyDOMElement();
  });
});

// CP3a-2: retype to contract rows
describe.skip("composer toolbar on a queued build (W7.2)", () => {
  function renderComposer(queued: boolean) {
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [] }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDropzone
          source={threadChatSource({ threadId: "t1" })}
          store={sync.store}
          queued={queued}
          slots={{ trailing: <BuildButton /> }}
        >
          {null}
        </ChatDropzone>
      </QueryClientProvider>,
    );
    return within(screen.getByRole("form", { name: "Message" }));
  }

  it("shows Build and the dimmed Send when not queued", () => {
    const form = renderComposer(false);
    expect(form.getByRole("button", { name: "Build" })).toBeEnabled();
    expect(form.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("hides Build and the empty Send, and keeps the input", async () => {
    const form = renderComposer(true);
    expect(form.queryByRole("button", { name: "Build" })).toBeNull();
    expect(form.queryByRole("button", { name: "Send" })).toBeNull();

    const input = form.getByRole("textbox", { name: "Message text" });
    expect(input).toBeEnabled();
    await userEvent.type(input, "also do X");
    expect(form.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(form.queryByRole("button", { name: "Build" })).toBeNull();
  });
});
