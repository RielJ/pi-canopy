import { Toaster } from "@/components/ui/sonner";
import { sampleData } from "@/mocks/fixtures";
import { type Shell, ShellSchema } from "@pi-canopy/shared/shells/shell";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellStatus } from "@/features/shells/shell-status";
import { inProject, renderApp } from "../render-app";

// xterm draws on a canvas and measures fonts, which jsdom has not. The `shell` journey covers it.
let report: (status: ShellStatus) => void = () => {};
vi.mock("@/features/shells/shell-terminal", () => ({
  ShellTerminal: ({
    label,
    onStatus,
  }: {
    label: string;
    onStatus: (status: ShellStatus) => void;
  }) => {
    report = onStatus;
    return <textarea aria-label={label} />;
  },
}));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const SHELL: Shell = ShellSchema.parse({
  id: "dev",
  projectId: "p-canopy",
  threadId: null,
  title: null,
  program: "zsh",
  folder: "/Users/you/pi-canopy",
  endsWith: [],
  state: { kind: "running", command: "pnpm dev" },
  attachCommand: "tmux -L pi-canopy attach -t dev",
});

function open(path: string, shells: Shell[] = []) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1024px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { roots, threads } = sampleData(Date.now());
  const app = renderApp({ path: inProject(path), api: { signedIn: true, roots, threads, shells } });
  server = app.server;
  return app;
}

const list = () => screen.findByRole("navigation", { name: "Sessions" });

describe("shells", () => {
  it("opens one from an agent's title menu, beside the chat and below the agent (SH-1)", async () => {
    const user = userEvent.setup();
    const app = open("/r/root-canopy/t/t-router");
    const title = sampleData(Date.now()).threads.find(({ id }) => id === "t-router")?.title ?? "";
    await user.click(await screen.findByRole("button", { name: title }));
    await user.click(await screen.findByRole("menuitem", { name: "New shell here" }));

    expect(await screen.findByText(`Shell in the ${title} worktree`)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(app.router.state.location.pathname).toBe(inProject("/terminal/shell/shell-1"));
    expect(within(await list()).getByRole("link", { current: "page" })).toHaveTextContent("zsh");
    expect(app.mock.state.shells[0]?.threadId).toBe("t-router");
  });

  it("opens one from the session menu, in that session's folder", async () => {
    const user = userEvent.setup();
    const app = open("/r/root-canopy/t/t-router");
    await user.click(await screen.findByRole("button", { name: "Thread actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open a shell here" }));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/terminal/shell/shell-1")),
    );
    expect(app.mock.state.shells[0]?.threadId).toBe("t-router");
  });

  it("says why the session menu could not open one, and stays on the session", async () => {
    const user = userEvent.setup();
    const app = open("/r/root-canopy/t/t-router");
    render(<Toaster />);
    app.mock.state.thisDevice = { local: false, shells: false };
    await user.click(await screen.findByRole("button", { name: "Thread actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open a shell here" }));
    expect(await screen.findByText("Couldn't open a shell")).toBeInTheDocument();
    expect(app.router.state.location.pathname).toBe(inProject("/r/root-canopy/t/t-router"));
  });

  it("starts nothing by itself, and says how to install tmux (SH-2, SH-8)", async () => {
    open("/terminal/shell/dev", [{ ...SHELL, state: { kind: "not_started" } }]);
    await screen.findByRole("textbox", { name: "zsh terminal" });
    report({ kind: "not_started" });
    expect(await screen.findByText("Press any key to start zsh")).toBeInTheDocument();
    report({ kind: "no_tmux" });
    expect(await screen.findByRole("button", { name: /brew install tmux/ })).toBeInTheDocument();
  });

  it("shows what a sleeping shell left, with nothing over it (SH-5)", async () => {
    open("/terminal/shell/dev", [{ ...SHELL, state: { kind: "asleep" } }]);
    await screen.findByRole("textbox", { name: "zsh terminal" });
    report({ kind: "asleep" });
    expect(within(await list()).getByRole("link", { name: "zsh, shell, asleep" })).toBeVisible();
    expect(screen.queryByText(/Press any key to start/)).not.toBeInTheDocument();
  });

  it("opens no terminal on a device without shell access (SH-7)", async () => {
    const app = open("/terminal", [SHELL]);
    app.mock.state.thisDevice = { local: false, shells: false };
    await app.router.navigate({ to: inProject("/terminal/shell/dev") });
    expect(await screen.findByText("Shells are off on this device")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /terminal$/ })).not.toBeInTheDocument();
  });

  it("renames one", async () => {
    const user = userEvent.setup();
    open("/terminal/shell/dev", [SHELL]);
    await user.click(await screen.findByRole("button", { name: "Shell actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "Shell name" });
    await user.clear(field);
    await user.type(field, "server{Enter}");
    expect(await within(await list()).findByRole("link", { name: /^server/ })).toBeInTheDocument();
  });

  it("asks before it closes one with a running command, then leaves the page", async () => {
    const user = userEvent.setup();
    const app = open("/terminal/shell/dev", [SHELL]);
    await user.click(await screen.findByRole("button", { name: "Shell actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Close shell" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Close this shell?" });
    expect(dialog).toHaveTextContent("This stops pnpm dev.");
    expect(app.mock.state.shells).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Close shell" }));
    await waitFor(() => expect(app.router.state.location.pathname).not.toContain("/shell/"));
    expect(within(await list()).queryByRole("link", { name: /pnpm dev/ })).not.toBeInTheDocument();
  });
});
