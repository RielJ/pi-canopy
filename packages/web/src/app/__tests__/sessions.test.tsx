import { sampleData, sampleTasks } from "@/mocks/fixtures";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

function open(path: string, data: Partial<ReturnType<typeof sampleData>> = {}) {
  const { roots, threads } = { ...sampleData(Date.now()), ...data };
  const app = renderApp({ path: inProject(path), api: { signedIn: true, roots, threads } });
  server = app.server;
  return app;
}

/** From 1024 px up the list and the page show together. */
const wideScreen = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1024px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));

const sessionList = () => screen.findByRole("navigation", { name: "Sessions" });

describe("Terminals", () => {
  it("lists the open sessions, and opens an agent from its session's row (SE-3)", async () => {
    const user = userEvent.setup();
    const app = open("/terminal");
    const list = await sessionList();
    const { threads } = sampleData(Date.now());
    const session = threads.find(({ id }) => id === "root-canopy");
    const agent = threads.find(({ id }) => id === "t-router");
    await user.click(
      await within(list).findByRole("button", { name: `Agents of ${session?.title}` }),
    );
    await user.click(
      await within(list).findByRole("link", { name: new RegExp(`^${agent?.title}`) }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/r/root-canopy/t/t-router")),
    );
    const current = within(await sessionList()).getByRole("link", { current: "page" });
    expect(current).toHaveTextContent(agent?.title ?? "");
  });

  it("marks the row of a session that works on a task, and opens the task", async () => {
    const user = userEvent.setup();
    const { roots, threads } = sampleData(Date.now());
    const tasks = sampleTasks(Date.now()).map((task) =>
      task.id === "task-1" ? { ...task, takenBy: "root-canopy", threads: ["root-canopy"] } : task,
    );
    const app = renderApp({
      path: inProject("/terminal"),
      api: { signedIn: true, roots, threads, tasks },
    });
    server = app.server;
    const title = tasks.find(({ id }) => id === "task-1")?.title;
    await user.click(
      await within(await sessionList()).findByRole("link", { name: `Task: ${title}` }),
    );
    await waitFor(() => expect(app.router.state.location.pathname).toBe(inProject("/tracker")));
    expect(app.router.state.location.search).toMatchObject({ task: "task-1" });
  });

  it("counts and names the other tasks of a row", async () => {
    const { roots, threads } = sampleData(Date.now());
    const [first, second, ...rest] = sampleTasks(Date.now());
    if (first === undefined || second === undefined) throw new Error("two sample tasks");
    const takenBy = "root-canopy";
    const tasks = [
      { ...first, takenBy, closed: null },
      { ...second, takenBy, closed: "done" as const },
      ...rest,
    ];
    server = renderApp({
      path: inProject("/terminal"),
      api: { signedIn: true, roots, threads, tasks },
    }).server;
    const name = `Task: ${first.title}, Done task: ${second.title}`;
    const mark = await within(await sessionList()).findByRole("link", { name });
    expect(mark).toHaveTextContent("+1");
  });

  it("stays on the list on a phone, and opens the newest session beside it on a wide screen", async () => {
    const phone = open("/terminal");
    await within(await sessionList()).findAllByRole("link", { name: /, / });
    expect(phone.router.state.location.pathname).toBe(inProject("/terminal"));
    phone.unmount();
    phone.server.close();

    wideScreen();
    const wide = open("/terminal");
    await waitFor(() => expect(wide.router.state.location.pathname).toMatch(/\/r\/.+\/t\//));
  });

  it("starts a session from its first message and opens it (SE-1)", async () => {
    const user = userEvent.setup();
    const app = open("/terminal");
    await user.click(within(await sessionList()).getByRole("button", { name: "New" }));
    await user.click(await screen.findByRole("menuitem", { name: "New session" }));
    const form = await screen.findByRole("form", { name: "New session" });
    await user.type(
      within(form).getByRole("textbox", { name: "First message" }),
      "Why is it slow?",
    );
    await user.click(within(form).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(app.router.state.location.pathname).toMatch(/\/r\/(.+)\/t\/\1$/));
    expect(
      await within(await sessionList()).findByRole("link", { name: /^Why is it slow\?/ }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("keeps a merged session behind Done", async () => {
    const user = userEvent.setup();
    const { roots } = sampleData(Date.now());
    open("/terminal", {
      roots: roots.map((root) =>
        root.id === "root-canopy"
          ? {
              ...root,
              feature: {
                branch: "canopy/web",
                mergeState: "merged",
                progress: { done: 1, total: 1, needsYou: 0 },
              },
            }
          : root,
      ),
      threads: sampleData(Date.now()).threads.map((thread) =>
        thread.rootId === "root-canopy" ? { ...thread, status: { kind: "idle" } } : thread,
      ),
    });
    const title = sampleData(Date.now()).threads.find(({ id }) => id === "root-canopy")?.title;
    const list = within(await sessionList());
    const merged = () => list.queryByRole("link", { name: new RegExp(`^${title}`) });

    await user.click(await list.findByRole("radio", { name: /^Done/ }));
    expect(merged()).toBeInTheDocument();
    await user.click(list.getByRole("radio", { name: "Active" }));
    expect(merged()).not.toBeInTheDocument();
  });

  it("nests a started session below its starter, and moves it to Done alone", async () => {
    const user = userEvent.setup();
    const { roots, threads } = sampleData(Date.now());
    const starter = roots.find(({ id }) => id === "root-canopy");
    const started = roots.find(({ id }) => id === "status-gallery");
    if (starter === undefined || started === undefined) throw new Error("needs two sessions");
    const show = (mergeState: "none" | "merged") =>
      open("/terminal", {
        roots: roots.map((root) =>
          root.id === started.id
            ? {
                ...root,
                feature: {
                  branch: "canopy/started",
                  mergeState,
                  of: starter.id,
                  progress: { done: 1, total: 1, needsYou: 0 },
                },
              }
            : root,
        ),
        threads: threads.map((thread) =>
          thread.rootId === started.id ? { ...thread, status: { kind: "idle" } } : thread,
        ),
      });
    const nested = { name: /, session$/ };

    const active = show("none");
    const row = await within(await sessionList()).findByRole("link", nested);
    expect(row).toHaveAttribute("href", inProject(`/r/${started.id}/t/${started.id}`));
    active.unmount();
    active.server.close();

    show("merged");
    const list = within(await sessionList());
    await user.click(await list.findByRole("radio", { name: /^Done ?1$/ }));
    expect(list.getAllByRole("link", { name: /, / })).toHaveLength(1);
    expect(list.queryByRole("link", nested)).not.toBeInTheDocument();
  });

  it("offers a new session when none is open", async () => {
    wideScreen();
    open("/terminal", { roots: [], threads: [] });
    expect(await screen.findByRole("form", { name: "New session" })).toBeInTheDocument();
    expect(screen.getByText("No open sessions.")).toBeInTheDocument();
  });
});
