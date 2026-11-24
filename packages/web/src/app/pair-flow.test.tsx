import { sampleData } from "@/mocks/fixtures";
import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "./render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function storedValues(): string[] {
  const values: string[] = [];
  for (const storage of [localStorage, sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key !== null) values.push(key, storage.getItem(key) ?? "");
    }
  }
  return values;
}

describe("pair flow", () => {
  it("strips the fragment, verifies the token once, and opens the project's chats", async () => {
    const app = renderApp({
      path: "/pair#ott=secret-ott-123",
      api: { oneTimeTokens: ["secret-ott-123"], ...sampleData(Date.now()) },
    });
    server = app.server;
    // Runs before the mock's verify handler and falls through to it.
    const hashAtVerify: string[] = [];
    app.server.use(
      http.post("/api/auth/one-time-token/verify", () => {
        hashAtVerify.push(window.location.hash);
        return undefined;
      }),
    );

    expect(await screen.findByRole("heading", { name: "Chats" })).toBeInTheDocument();
    expect(hashAtVerify).toEqual([""]);
    expect(window.location.href).not.toContain("secret-ott-123");
    expect(app.router.state.location.pathname).toBe(inProject("/chats"));
    expect(app.mock.state.verifyCalls).toEqual(["secret-ott-123"]);
    expect(storedValues().join("|")).not.toContain("secret-ott-123");
    // The only thing kept on the device is the last opened project (FR-P4).
    expect(Object.keys(localStorage)).toEqual([LAST_PROJECT_KEY]);
  });

  it("shows the pair instructions and the error for a used token", async () => {
    const app = renderApp({ path: "/pair#ott=already-used", api: { oneTimeTokens: [] } });
    server = app.server;

    expect(await screen.findByText("This pair link didn't work")).toBeInTheDocument();
    expect(screen.getByText("Pair this device")).toBeInTheDocument();
    expect(app.mock.state.verifyCalls).toEqual(["already-used"]);
    expect(window.location.hash).toBe("");
  });

  it("shows the pair screen at /pair with no token", async () => {
    const app = renderApp({ path: "/pair" });
    server = app.server;

    expect(await screen.findByText("Pair this device")).toBeInTheDocument();
    expect(app.mock.state.verifyCalls).toEqual([]);
  });

  it("shows the pair screen when the device has no session", async () => {
    const app = renderApp({ path: "/chats", api: { signedIn: false } });
    server = app.server;

    expect(await screen.findByText("Pair this device")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Chats" })).not.toBeInTheDocument();
  });

  it("shows the pair screen after a 401 from the API", async () => {
    const app = renderApp({ path: "/chats", api: { signedIn: true } });
    server = app.server;
    // The session cookie expired on the server after get-session answered.
    app.server.use(
      http.get("/api/threads", () =>
        HttpResponse.json(
          { error: { code: "unauthorized", message: "Session expired." } },
          { status: 401 },
        ),
      ),
    );

    expect(await screen.findByText("Pair this device")).toBeInTheDocument();
    await waitFor(() => expect(app.queryClient.getQueryData(["auth", "session"])).toBeNull());
    expect(localStorage.length).toBe(0);
  });
});
