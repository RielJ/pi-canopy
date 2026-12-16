// @ts-nocheck CP3a-2d: convert to contract rows
import {
  assistantEntry,
  assistantMessage,
  threadView,
  TINY_PNG,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE } from "@pi-canopy/shared/api/image-attachment";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "thread-1";
const PATH = `/r/root-1/t/${THREAD}`;
const UUID = /^[0-9a-f-]{36}$/;

function png(name: string, size?: number): File {
  const bytes = Uint8Array.from(atob(TINY_PNG), (char) => char.charCodeAt(0));
  return new File(size === undefined ? [bytes] : [new Uint8Array(size)], name, {
    type: "image/png",
  });
}

/** The parts of a `DataTransfer` that dropzone reads; jsdom has no `DataTransfer`. */
function fileTransfer(files: readonly File[]) {
  return {
    files,
    types: ["Files"],
    items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
  };
}

async function openThread(view: unknown = threadView({ entries: [userEntry(1, "hi")] })) {
  const app = renderApp({
    path: PATH,
    api: { signedIn: true, threadViews: { [THREAD]: view } },
  });
  server = app.server;
  const textbox = await screen.findByRole("textbox", { name: "Message text" });
  await inTranscript("hi");
  return { app, textbox };
}

/** `text` in a transcript row; the outline lists the same message, outside the drop area. */
function inTranscript(text: string | RegExp) {
  return screen.findByText(text, { selector: "[data-row-key] *" });
}

describe("mock mode fake replies", () => {
  it("streams a canned reply after a send, then keeps both messages", async () => {
    const user = userEvent.setup();
    const app = renderApp({
      path: PATH,
      api: {
        signedIn: true,
        threadViews: { [THREAD]: threadView({ entries: [userEntry(1, "hi")] }) },
        fakeReplies: { stepMs: 0 },
      },
    });
    server = app.server;
    const textbox = await screen.findByRole("textbox", { name: "Message text" });
    await inTranscript("hi");

    await user.type(textbox, "ping{Enter}");
    await inTranscript("ping");
    await inTranscript(/canned reply/);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
  });

  it("lets a deterministic demo scenario choose the reply and update mock state", async () => {
    const afterReply = vi.fn<(threadId: string) => void>();
    const user = userEvent.setup();
    const app = renderApp({
      path: PATH,
      api: {
        signedIn: true,
        threadViews: { [THREAD]: threadView({ entries: [userEntry(1, "hi")] }) },
        fakeReplies: { stepMs: 0 },
        scenario: {
          replyText: (threadId) =>
            threadId === THREAD
              ? "Mock decision recorded and shared with the scheduler."
              : undefined,
          afterReply,
        },
      },
    });
    server = app.server;
    const textbox = await screen.findByRole("textbox", { name: "Message text" });
    await inTranscript("hi");

    await user.type(textbox, "Independent per display{Enter}");
    await inTranscript("Mock decision recorded and shared with the scheduler.");
    await waitFor(() => expect(afterReply).toHaveBeenCalledWith(THREAD, app.mock.state));
  });
});

const runningView = threadView({
  entries: [userEntry(1, "hi")],
  docs: { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } },
});

describe("composer", () => {
  it("sends on Enter with a requestId, adds a newline on Shift+Enter, then clears", async () => {
    const user = userEvent.setup();
    const { app, textbox } = await openThread();

    await user.type(textbox, "first line{Shift>}{Enter}{/Shift}second");
    expect(textbox).toHaveValue("first line\nsecond");
    expect(app.mock.state.sentMessages).toHaveLength(0);

    await user.keyboard("{Enter}");
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    const [sent] = app.mock.state.sentMessages;
    expect(sent).toMatchObject({ threadId: THREAD, text: "first line\nsecond" });
    expect(sent?.requestId).toMatch(UUID);
    expect(sent?.images).toBeUndefined();
    await waitFor(() => expect(textbox).toHaveValue(""));
  });

  it("disables Send while sending, keeps the text when the send fails, and retries with the same requestId", async () => {
    const user = userEvent.setup();
    const { app, textbox } = await openThread();
    app.mock.state.failSends = true;

    await user.type(textbox, "please work");
    const send = screen.getByRole("button", { name: "Send" });
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Not sent: .*unavailable/);
    expect(textbox).toHaveValue("please work");

    app.mock.state.failSends = false;
    await user.click(send);
    await waitFor(() => expect(textbox).toHaveValue(""));
    const [first, retry] = app.mock.state.sentMessages;
    expect(retry?.requestId).toBe(first?.requestId);

    await user.type(textbox, "next");
    await user.click(send);
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(3));
    expect(app.mock.state.sentMessages[2]?.requestId).not.toBe(first?.requestId);
  });

  it("shows Send as busy and disabled while the request is in flight", async () => {
    const app = renderApp({
      path: PATH,
      api: {
        signedIn: true,
        latencyMs: 150,
        threadViews: { [THREAD]: threadView({ entries: [] }) },
      },
    });
    server = app.server;
    const user = userEvent.setup();
    const textbox = await screen.findByRole("textbox", { name: "Message text" }, { timeout: 2000 });
    await user.type(textbox, "slow");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await waitFor(() => expect(textbox).toHaveValue(""), { timeout: 2000 });
  });

  it("aborts the running run with Esc, and only while a run is active", async () => {
    const user = userEvent.setup();
    const idle = await openThread();
    await user.click(idle.textbox);
    await user.keyboard("{Escape}");
    expect(idle.app.mock.state.aborts).toHaveLength(0);
    server?.close();
    document.body.innerHTML = "";

    const { app, textbox } = await openThread(runningView);
    await user.click(textbox);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(app.mock.state.aborts).toHaveLength(1));
    expect(app.mock.state.aborts[0]).toMatchObject({ threadId: THREAD });
    expect(app.mock.state.aborts[0]?.requestId).toMatch(UUID);
    expect(screen.getByRole("button", { name: "Stop the run (Esc)" })).toBeInTheDocument();
  });
});

describe("composer images", () => {
  it("adds pasted images as thumbnails, removes one, and sends the rest", async () => {
    const user = userEvent.setup();
    const { app, textbox } = await openThread();

    const files = [png("one.png"), png("two.png")];
    fireEvent.paste(textbox, { clipboardData: fileTransfer(files) });
    const thumbs = await screen.findByRole("list", { name: "Attached images" });
    expect(
      within(thumbs)
        .getAllByRole("img")
        .map((img) => img.getAttribute("alt")),
    ).toEqual(["one.png", "two.png"]);

    await user.click(screen.getByRole("button", { name: "Remove one.png" }));
    expect(within(thumbs).getAllByRole("img")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toMatchObject({
      text: "",
      images: [{ mimeType: "image/png", data: TINY_PNG }],
    });
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Attached images" })).not.toBeInTheDocument(),
    );
  });

  it("adds images from the file picker", async () => {
    const user = userEvent.setup();
    await openThread();
    await user.upload(screen.getByLabelText("Image files"), png("picked.png"));
    const thumbs = await screen.findByRole("list", { name: "Attached images" });
    expect(within(thumbs).getByRole("img", { name: "picked.png" })).toBeInTheDocument();
  });

  it("opens an attached image full size before it is sent", async () => {
    const user = userEvent.setup();
    await openThread();
    await user.upload(screen.getByLabelText("Image files"), png("picked.png"));
    await user.click(await screen.findByRole("button", { name: "Open picked.png full size" }));
    const dialog = await screen.findByRole("dialog", { name: "picked.png" });
    expect(within(dialog).getByRole("img", { name: "picked.png" })).toBeInTheDocument();
  });

  it("adds images dropped anywhere on the chat", async () => {
    await openThread();
    const dataTransfer = fileTransfer([png("dropped.png")]);
    const target = await inTranscript("hi");
    await act(async () => {
      fireEvent.dragEnter(target, { dataTransfer });
      fireEvent.drop(target, { dataTransfer });
    });
    const thumbs = await screen.findByRole("list", { name: "Attached images" });
    expect(within(thumbs).getByRole("img", { name: "dropped.png" })).toBeInTheDocument();
  });

  it("rejects a wrong type and an oversize image with an inline reason", async () => {
    const user = userEvent.setup({ applyAccept: false });
    await openThread();
    const input = screen.getByLabelText("Image files");

    await user.upload(input, new File(["hello"], "notes.txt", { type: "text/plain" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "notes.txt isn't a PNG, JPEG, GIF or WebP image.",
    );

    await user.upload(input, png("huge.png", MAX_IMAGE_BYTES + 1));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /huge\.png is 5\.0 MB; images can be at most 5 MB\./,
    );
    expect(screen.queryByRole("list", { name: "Attached images" })).not.toBeInTheDocument();
  });

  it(`stops at ${MAX_IMAGES_PER_MESSAGE} images per message`, async () => {
    const user = userEvent.setup();
    await openThread();
    const files = Array.from({ length: MAX_IMAGES_PER_MESSAGE + 2 }, (_, i) => png(`${i}.png`));
    await user.upload(screen.getByLabelText("Image files"), files);
    const thumbs = await screen.findByRole("list", { name: "Attached images" });
    expect(within(thumbs).getAllByRole("img")).toHaveLength(MAX_IMAGES_PER_MESSAGE);
    expect(screen.getByRole("alert")).toHaveTextContent(
      `A message can carry at most ${MAX_IMAGES_PER_MESSAGE} images; 2 not added.`,
    );
  });
});

describe("images in the transcript", () => {
  it("opens a user image and a tool result image full size", async () => {
    const user = userEvent.setup();
    const call = assistantMessage({
      content: [{ type: "toolCall", id: "c1", name: "screenshot", arguments: {} }],
    });
    await openThread(
      threadView({
        entries: [
          userEntry(1, "hi", [{ data: TINY_PNG, mimeType: "image/png" }]),
          assistantEntry(2, call),
          toolResultEntry(3, {
            toolCallId: "c1",
            toolName: "screenshot",
            text: "captured",
            images: [{ data: TINY_PNG, mimeType: "image/png" }],
          }),
        ],
      }),
    );

    await user.click(screen.getByLabelText("Open image 1 from you full size"));
    const dialog = await screen.findByRole("dialog", { name: "Image 1 from you" });
    expect(within(dialog).getByRole("img", { name: "Image 1 from you" })).toHaveAttribute(
      "src",
      `data:image/png;base64,${TINY_PNG}`,
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByText("screenshot").closest("button") ?? document.body);
    await user.click(screen.getByLabelText("Open image 1 from screenshot full size"));
    expect(await screen.findByRole("dialog", { name: "Image 1 from screenshot" })).toBeVisible();
  });
});
