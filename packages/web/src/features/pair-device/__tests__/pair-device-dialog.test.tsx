import { createMockApi, type MockApiOptions } from "@/mocks/handlers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PairDeviceDialog } from "../pair-device-dialog";
import { usePairDevice } from "../use-pair-device";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.useRealTimers();
});

function Harness() {
  const pair = usePairDevice();
  return (
    <>
      <button type="button" onClick={(event) => pair.openFrom(event.currentTarget)}>
        Open
      </button>
      <PairDeviceDialog pair={pair} />
    </>
  );
}

function renderDialog(options: MockApiOptions = {}) {
  const api = createMockApi({ signedIn: true, ...options });
  server = setupServer(...api.handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <Harness />
    </QueryClientProvider>,
  );
  return api.state;
}

async function open() {
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  return screen.findByRole("dialog", { name: "Pair a device" });
}

const link = (n: number) => `${window.location.origin}/pair#ott=mock-pair-${n}`;

describe("PairDeviceDialog", () => {
  it("mints a link on open and shows its QR code, the link, and the time left", async () => {
    const state = renderDialog();
    expect(state.pairLink.mints).toBe(0);
    const dialog = await open();
    const qr = await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(qr.tagName.toLowerCase()).toBe("svg");
    expect(state.pairLink.mints).toBe(1);
    expect(within(dialog).getByLabelText("Or open this link on the device")).toHaveValue(link(1));
    expect(dialog).toHaveTextContent("Works once. Scan with the phone's camera.");
    expect(dialog).toHaveTextContent(/Expires in [45]:\d\d/);
  });

  it("copies the link", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Open" }));
    const dialog = await screen.findByRole("dialog", { name: "Pair a device" });
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(link(1));
  });

  it("warns instead of showing a QR code when the phone cannot reach the server", async () => {
    renderDialog({ pairLink: { reachable: false, localOrigin: "http://127.0.0.1:7555" } });
    const dialog = await open();
    const warning = await within(dialog).findByRole("alert");
    expect(warning).toHaveTextContent("Your phone can't reach this server yet.");
    expect(warning).toHaveTextContent("tailscale serve --bg http://127.0.0.1:7555");
    expect(warning).toHaveTextContent(
      "Set publicUrl in ~/.config/pi-canopy/config.json and restart.",
    );
    expect(within(warning).getByRole("link", { name: "Connect over Tailscale" })).toHaveAttribute(
      "href",
      "https://canopy.rielj.xyz/phone/tailscale/",
    );
    expect(within(dialog).queryByRole("img")).toBeNull();
    expect(within(dialog).getByLabelText("Link for a device on this network")).toHaveValue(link(1));
    expect(within(dialog).getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  it.each([
    ["no_answer", "Nothing answered."],
    ["other_server", "Something answered, but it wasn't this server."],
  ] as const)("warns below the QR code when the address check says %s", async (address, found) => {
    renderDialog({ pairLink: { address, localOrigin: "http://127.0.0.1:7555" } });
    const dialog = await open();
    const warning = await within(dialog).findByRole("alert");
    expect(warning).toHaveTextContent("This link may not open on your phone.");
    expect(warning).toHaveTextContent(
      `Canopy tried ${window.location.origin} from the computer it runs on. ${found}`,
    );
    expect(warning).toHaveTextContent("leads to http://127.0.0.1:7555.");
    expect(warning).not.toHaveTextContent("ott=");
    expect(within(dialog).getByRole("img", { name: "QR code for the pairing link" })).toBeTruthy();
  });

  it("shows the QR code while the address check still runs", async () => {
    renderDialog({ pairLink: { address: "pending" } });
    const dialog = await open();
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("fades the QR code at expiry and mints again from New link", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const state = renderDialog();
    const dialog = await open();
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(within(dialog).queryByRole("button", { name: "New link" })).toBeNull();

    act(() => {
      vi.advanceTimersByTime(4 * 60_000 + 28_000);
    });
    expect(dialog).toHaveTextContent("Expires in 0:32");
    act(() => {
      vi.advanceTimersByTime(32_000);
    });
    expect(dialog).toHaveTextContent("This link expired.");
    expect(within(dialog).getByRole("img", { name: "Expired QR code" }).parentElement).toHaveClass(
      "opacity-15",
    );

    await userEvent.click(within(dialog).getByRole("button", { name: "New link" }));
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(state.pairLink.mints).toBe(2);
    expect(within(dialog).getByRole("textbox")).toHaveValue(link(2));
    expect(dialog).toHaveTextContent(/Expires in 5:00/);
  });

  it("mints a fresh link each time it opens", async () => {
    const state = renderDialog();
    let dialog = await open();
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    dialog = await open();
    await waitFor(() => expect(within(dialog).getByRole("textbox")).toHaveValue(link(2)));
    expect(state.pairLink.mints).toBe(2);
  });

  it("shows a loading state, then the error with Try again", async () => {
    const state = renderDialog({ pairLink: { failures: 1 }, latencyMs: 50 });
    const dialog = await open();
    expect(within(dialog).getByText("Making a link…")).toBeTruthy();
    expect(within(dialog).getByRole("status", { name: "Loading" })).toBeTruthy();
    const error = await within(dialog).findByRole("alert");
    expect(error).toHaveTextContent("Couldn't make a pairing link.");
    await userEvent.click(within(error).getByRole("button", { name: "Try again" }));
    await within(dialog).findByRole("img", { name: "QR code for the pairing link" });
    expect(state.pairLink.mints).toBe(1);
  });
});
