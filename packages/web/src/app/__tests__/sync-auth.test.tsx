import { WS_CLOSE } from "@pi-canopy/shared/contract/sync/sync";
import { screen, waitFor } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

describe("sync socket auth", () => {
  it.each([WS_CLOSE.unauthorized, WS_CLOSE.forbiddenOrigin])(
    "shows the pair screen when the socket closes with %i",
    async (code) => {
      const app = renderApp({ path: "/chats", api: { signedIn: true } });
      server = app.server;
      await waitFor(() => expect(app.mock.state.sockets).toHaveLength(1));
      expect(screen.queryByText("Pair this device")).not.toBeInTheDocument();

      app.mock.state.sockets[0]?.close(code);
      expect(await screen.findByText("Pair this device")).toBeInTheDocument();
      // No reconnect loop after an auth close.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(app.mock.state.sockets).toHaveLength(1);
    },
  );
});
