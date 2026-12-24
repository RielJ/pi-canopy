import { sampleData } from "@/mocks/fixtures";
import { LAST_PROJECT_KEY } from "@/features/projects/active-project";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { inProject, renderApp } from "../render-app";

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
  it("strips the fragment, verifies the token once, and opens the project's sessions", async () => {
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

    expect(await screen.findByRole("heading", { name: "All sessions" })).toBeInTheDocument();
    expect(hashAtVerify).toEqual([""]);
    expect(window.location.href).not.toContain("secret-ott-123");
    expect(app.router.state.location.pathname).toBe(inProject("/terminal/all"));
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
    const app = renderApp({ path: "/terminal/all", api: { signedIn: false } });
    server = app.server;

    expect(await screen.findByText("Pair this device")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "All sessions" })).not.toBeInTheDocument();
  });

  it("signs in through Tailscale without the pair screen", async () => {
    const app = renderApp({
      path: "/terminal/all",
      api: { signedIn: false, tailscaleSignIn: "signs-in", ...sampleData(Date.now()) },
    });
    server = app.server;

    expect(await screen.findByRole("heading", { name: "All sessions" })).toBeInTheDocument();
    expect(screen.queryByText("Pair this device")).not.toBeInTheDocument();
    expect(app.mock.state.tailscaleSignInCalls).toBe(1);
  });

  it("tells a signed-out Tailscale device to pair again", async () => {
    const app = renderApp({
      path: "/terminal/all",
      api: { signedIn: false, tailscaleSignIn: "device-signed-out" },
    });
    server = app.server;

    expect(await screen.findByText(/This device was signed out\./)).toBeInTheDocument();
    expect(screen.getByText("Pair this device")).toBeInTheDocument();
  });

  it("asks for the PIN on canopy's machine, and opens the app once it is right", async () => {
    const app = renderApp({
      path: "/terminal/all",
      api: { signedIn: false, pin: "246810", ...sampleData(Date.now()) },
    });
    server = app.server;
    const user = userEvent.setup();

    const box = await screen.findByLabelText("PIN");
    // A focused password field turns on macOS Secure Input, which blocks AeroSpace's shortcuts.
    expect(box).toHaveAttribute("type", "text");
    expect(screen.queryByText("Pair this device")).not.toBeInTheDocument();
    await user.type(box, "111111{Enter}");
    expect(await screen.findByText("Wrong PIN.")).toBeInTheDocument();
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();

    await user.type(box, "246810{Enter}");
    expect(await screen.findByRole("heading", { name: "All sessions" })).toBeInTheDocument();
    expect(storedValues().join("|")).not.toContain("246810");
  });

  it("names the dev server's own commands, so the PIN lands in its data", async () => {
    const page = renderApp({
      path: "/terminal/all",
      api: { signedIn: false, pin: null, canopyCommand: "just dev-canopy" },
    });
    server = page.server;
    expect(await screen.findByText("just dev-canopy pin")).toBeInTheDocument();
    expect(screen.getByText("just dev-canopy pair")).toBeInTheDocument();
  });

  it("says how to set a PIN on canopy's machine, and nowhere else", async () => {
    const here = renderApp({ path: "/terminal/all", api: { signedIn: false, pin: null } });
    server = here.server;
    expect(await screen.findByText("bun canopy pin")).toBeInTheDocument();
    here.unmount();
    here.server.close();

    const phone = renderApp({ path: "/terminal/all", api: { signedIn: false } });
    server = phone.server;
    expect(await screen.findByText("Pair this device")).toBeInTheDocument();
    expect(screen.queryByText("bun canopy pin")).not.toBeInTheDocument();
  });

  it("does not try Tailscale when the device already has a session", async () => {
    const app = renderApp({
      path: "/terminal/all",
      api: { signedIn: true, tailscaleSignIn: "signs-in", ...sampleData(Date.now()) },
    });
    server = app.server;

    expect(await screen.findByRole("heading", { name: "All sessions" })).toBeInTheDocument();
    expect(app.mock.state.tailscaleSignInCalls).toBe(0);
  });

  it("shows the pair screen after a 401 from the API", async () => {
    const app = renderApp({ path: "/terminal/all", api: { signedIn: true } });
    server = app.server;
    // The session cookie expired on the server after get-session answered.
    app.server.use(
      http.get("/api/chats", () =>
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
