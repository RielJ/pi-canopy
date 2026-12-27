import { inProject, renderApp } from "@/app/render-app";
import { sampleData } from "@/mocks/fixtures";
import { readLastProjectId } from "@/features/projects/active-project";
import { screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  localStorage.clear();
});

/**
 * Holds `GET /roots` without `projectId` (the every-project list the redirect reads) until
 * `release`. Falls through to the mock's handler afterwards.
 */
function holdAllRoots(app: { server: SetupServer }) {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  app.server.use(
    http.get("/api/roots", async ({ request }) => {
      if (!new URL(request.url).searchParams.has("projectId")) await held;
    }),
  );
  return () => release();
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("AC-P1 wrong-project redirect (F47)", () => {
  it("never renders the root's page under the wrong project", async () => {
    const app = renderApp({
      path: "/p/p-ship/r/root-canopy/t/root-canopy",
      api: { signedIn: true, ...sampleData(Date.now()) },
    });
    server = app.server;
    const release = holdAllRoots(app);

    // While the root's project is unknown, the page waits instead of showing p-ship's view.
    await pause(300);
    expect(screen.queryByRole("heading", { level: 1, name: "pi-canopy web shell" })).toBeNull();
    expect(app.router.state.location.pathname).toBe("/p/p-ship/r/root-canopy/t/root-canopy");

    release();
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject("/r/root-canopy/t/root-canopy")),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "pi-canopy web shell" }),
    ).toBeInTheDocument();
    // The wrong project never became this device's last project.
    expect(readLastProjectId()).toBe("p-canopy");
  });

  it("opens a session from this project's list at once, without the every-project list", async () => {
    const app = renderApp({
      path: inProject("/terminal/all"),
      api: { signedIn: true, ...sampleData(Date.now()) },
    });
    server = app.server;
    holdAllRoots(app);
    await screen.findByRole("list", { name: "All sessions" });
    await app.router.navigate({ to: inProject("/r/root-canopy/t/root-canopy") });
    expect(
      await screen.findByRole("heading", { level: 1, name: "pi-canopy web shell" }),
    ).toBeInTheDocument();
  });

  it("renders pages without a root at once, without the every-project list", async () => {
    const app = renderApp({
      path: inProject("/terminal/all"),
      api: { signedIn: true, ...sampleData(Date.now()) },
    });
    server = app.server;
    holdAllRoots(app);
    expect(await screen.findByRole("list", { name: "All sessions" })).toBeInTheDocument();
  });
});
