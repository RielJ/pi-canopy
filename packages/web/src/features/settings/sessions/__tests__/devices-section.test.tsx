import { createMockApi, type MockApi } from "@/mocks/handlers";
import { MOCK_CURRENT_SESSION_ID, type MockDeviceSession } from "@/mocks/device-sessions-mock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer, type SetupServer } from "msw/node";
import { PAIRING_SESSION_MS } from "@pi-canopy/shared/devices/pairing";
import type { ThisDevice } from "@pi-canopy/shared/devices/shell-access";
import { afterEach, describe, expect, it } from "vitest";
import { DevicesSection } from "../devices-section";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  android:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
};

function session(
  id: string,
  userAgent: string,
  {
    createdAgo = 60_000,
    activeAgo = 60_000,
    expiresIn = 24 * 60 * 60 * 1000,
    tailscaleDeviceName = null,
  }: {
    createdAgo?: number;
    activeAgo?: number;
    expiresIn?: number;
    tailscaleDeviceName?: string | null;
  } = {},
): MockDeviceSession {
  const now = Date.now();
  return {
    id,
    token: `token-${id}`,
    userId: "owner",
    createdAt: new Date(now - createdAgo).toISOString(),
    updatedAt: new Date(now - activeAgo).toISOString(),
    expiresAt: new Date(now + expiresIn).toISOString(),
    userAgent,
    ipAddress: null,
    tailscaleDeviceName,
  };
}

const SESSIONS: MockDeviceSession[] = [
  session("s-phone", UA.iphone, {
    createdAgo: 10 * DAY,
    activeAgo: 2 * 60 * MINUTE,
    expiresIn: 20 * DAY,
  }),
  session(MOCK_CURRENT_SESSION_ID, UA.mac, {
    createdAgo: 3 * DAY,
    activeAgo: MINUTE,
    expiresIn: 27 * DAY,
  }),
  session("s-android", UA.android, {
    createdAgo: 5 * DAY,
    activeAgo: 3 * DAY,
    expiresIn: 25 * DAY,
  }),
];

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** Every request to `/api/auth/list-sessions`, counted so a refetch is visible. */
function renderSection(
  sessions: MockDeviceSession[],
  extra: ReturnType<typeof http.get>[] = [],
  thisDevice?: ThisDevice,
) {
  const api: MockApi = createMockApi({ signedIn: true, deviceSessions: sessions });
  if (thisDevice !== undefined) api.state.thisDevice = thisDevice;
  let listCalls = 0;
  server = setupServer(...extra, ...api.handlers);
  server.events.on("request:start", ({ request }) => {
    if (new URL(request.url).pathname === "/api/auth/list-sessions") listCalls += 1;
  });
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DevicesSection />
    </QueryClientProvider>,
  );
  return { state: api.state, listCalls: () => listCalls };
}

async function rows() {
  const list = await screen.findByRole("list", { name: "Devices" });
  return within(list).getAllByRole("listitem");
}

describe("DevicesSection", () => {
  it("renders one row per session, this device first, then by last activity", async () => {
    renderSection(SESSIONS);
    const items = await rows();
    expect(items.map((item) => item.querySelector(".font-medium")?.textContent)).toEqual([
      "Chrome on Mac",
      "Safari on iPhone",
      "Chrome on Android phone",
    ]);
    expect(items[1]).toHaveTextContent("Active 2h ago");
    expect(items[2]).toHaveTextContent("Active 3d ago");
    expect(items[1]).toHaveTextContent(/Signed in \w+/);
  });

  it("says how many shells a device shows now", async () => {
    const { state } = renderSection(SESSIONS);
    state.shellsByDevice = { "s-phone": 1, "s-android": 2 };
    expect(await screen.findByText("1 open shell")).toBeVisible();
    const items = await rows();
    expect(items[0]).not.toHaveTextContent("open shell");
    expect(items[1]).toHaveTextContent("1 open shell");
    expect(items[2]).toHaveTextContent("2 open shells");
  });

  it("leads with the Tailscale device name of a session from Tailscale sign-in", async () => {
    renderSection([
      session(MOCK_CURRENT_SESSION_ID, UA.mac),
      session("s-phone", UA.iphone, { tailscaleDeviceName: "riel-iphone" }),
    ]);
    const items = await rows();
    expect(items[1]?.querySelector(".font-medium")?.textContent).toBe(
      "riel-iphone · Safari on iPhone",
    );
  });

  it("marks the current session and offers no Revoke on it", async () => {
    renderSection(SESSIONS);
    const [current, ...others] = await rows();
    expect(within(current!).getByText("This device")).toBeInTheDocument();
    expect(within(current!).queryByRole("button", { name: /Revoke/ })).not.toBeInTheDocument();
    for (const row of others) {
      expect(within(row).queryByText("This device")).not.toBeInTheDocument();
      expect(within(row).getByRole("button", { name: /Revoke/ })).toBeInTheDocument();
    }
  });

  it("hides expired sessions, like the PAIRING_SESSION_MS session an unused pair link leaves", async () => {
    const lapsedPairing = session("s-pair", UA.windows, {
      createdAgo: PAIRING_SESSION_MS + MINUTE,
      activeAgo: PAIRING_SESSION_MS + MINUTE,
      expiresIn: -MINUTE,
    });
    // Serve the raw list, expired row included, to prove the client filters too.
    const raw = http.get("/api/auth/list-sessions", () =>
      HttpResponse.json([...SESSIONS, lapsedPairing]),
    );
    renderSection(SESSIONS, [raw]);
    const items = await rows();
    expect(items).toHaveLength(3);
    expect(screen.queryByText(/Firefox on Windows/)).not.toBeInTheDocument();
  });

  it("revokes another device through revoke-session with its token, then refetches", async () => {
    const { state, listCalls } = renderSection(SESSIONS);
    await rows();
    const before = listCalls();
    await userEvent.click(screen.getByRole("button", { name: "Revoke Safari on iPhone" }));
    await waitFor(() => expect(screen.queryByText("Safari on iPhone")).not.toBeInTheDocument());
    expect(state.deviceSessionRevokes).toEqual([
      { route: "revoke-session", token: "token-s-phone" },
    ]);
    expect(listCalls()).toBeGreaterThan(before);
    expect(await rows()).toHaveLength(2);
  });

  it("allows and stops shells on another device from the machine canopy runs on", async () => {
    const { state } = renderSection(SESSIONS);
    const own = await screen.findByRole("switch", { name: "Shells on Chrome on Mac" });
    expect(own).toBeChecked();
    expect(own).toBeDisabled();
    expect((await rows())[0]).toHaveTextContent("Runs canopy");

    const phone = () => screen.getByRole("switch", { name: "Shells on Safari on iPhone" });
    const allowed = () => state.deviceSessions.find((s) => s.id === "s-phone")?.shellAccess;
    expect(phone()).not.toBeChecked();
    await userEvent.click(phone());
    await waitFor(() => expect(allowed()).toBe(true));
    await waitFor(() => expect(phone()).toBeEnabled());
    expect(phone()).toBeChecked();

    await userEvent.click(phone());
    await waitFor(() => expect(allowed()).toBe(false));
    await waitFor(() => expect(phone()).toBeEnabled());
    expect(phone()).not.toBeChecked();
  });

  it("shows a paired device only its own shell access, locked, and where to change it", async () => {
    renderSection(SESSIONS, [], { local: false, shells: false });
    const own = await screen.findByRole("switch");
    expect(own).toHaveAccessibleName("Shells on Chrome on Mac");
    expect(own).not.toBeChecked();
    expect(own).toBeDisabled();
    expect(screen.getByText(/open Settings on the machine canopy runs on/)).toBeInTheDocument();
  });

  it("asks to confirm before signing out all other devices", async () => {
    const { state, listCalls } = renderSection(SESSIONS);
    await rows();
    await userEvent.click(screen.getByRole("button", { name: "Sign out all other devices" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 other devices will need to pair again.");
    expect(state.deviceSessionRevokes).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(state.deviceSessionRevokes).toEqual([]);

    const before = listCalls();
    await userEvent.click(screen.getByRole("button", { name: "Sign out all other devices" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Sign out others",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(state.deviceSessionRevokes).toEqual([{ route: "revoke-other-sessions" }]);
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    const remaining = await rows();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toHaveTextContent("This device");
    expect(
      screen.queryByRole("button", { name: "Sign out all other devices" }),
    ).not.toBeInTheDocument();
  });

  it("opens Pair a device from the header and refetches the list when it closes", async () => {
    const { state, listCalls } = renderSection(SESSIONS);
    await rows();
    await userEvent.click(screen.getByRole("button", { name: "Pair a device" }));
    const dialog = await screen.findByRole("dialog", { name: "Pair a device" });
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(state.pairLink.mints).toBe(1);

    // A phone opens the link while the dialog shows it: its session becomes a 30-day one. Another
    // mint's session was never used and stays at PAIRING_SESSION_MS.
    state.deviceSessions.push(
      session("s-new-phone", UA.android, { createdAgo: MINUTE, activeAgo: 0, expiresIn: 30 * DAY }),
      session("s-unused", UA.windows, {
        createdAgo: MINUTE,
        activeAgo: MINUTE,
        expiresIn: PAIRING_SESSION_MS - MINUTE,
      }),
    );
    const before = listCalls();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    await waitFor(async () => expect(await rows()).toHaveLength(4));
    expect(screen.queryByText(/Firefox on Windows/)).not.toBeInTheDocument();
  });

  it("explains the 403 better-auth sends once this session is older than a day", async () => {
    const stale = http.get("/api/auth/list-sessions", () =>
      HttpResponse.json(
        { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
        { status: 403 },
      ),
    );
    renderSection(SESSIONS, [stale]);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Pair this device again/);
  });
});
