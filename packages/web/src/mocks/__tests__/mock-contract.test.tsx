import { contractRoutes } from "@pi-canopy/shared/routes";
import type { ContractRoute } from "@pi-canopy/shared/route";
import { HttpHandler } from "msw";
import { describe, expect, it } from "vitest";
import { fileHandlers } from "../file-handlers";
import { createMockApi } from "../handlers";
import { isMockRouteHandler, mockRoutePath } from "../mock-route";

/** Scans the handlers the mock app registers (not the source text) against `contractRoutes`. */
describe("the mock's handler list", () => {
  const routes = Object.entries(contractRoutes).map(([name, route]: [string, ContractRoute]) => ({
    name,
    deferred: route.deferred === true,
    key: `${route.method} ${mockRoutePath(route)}`,
  }));
  const handlers = [...createMockApi().handlers, ...fileHandlers()].filter(
    (handler) => handler instanceof HttpHandler,
  );
  // msw stores `http.all` as the method regex /.+/; name it "all".
  const keyOf = ({ info }: HttpHandler) =>
    `${info.method instanceof RegExp ? "all" : info.method} ${String(info.path)}`;

  it("registers every contractRoutes route through mockContractRoute, never by a literal path", () => {
    const byHand = handlers
      .filter((handler) => routes.some((route) => route.key === keyOf(handler)))
      .filter((handler) => !isMockRouteHandler(handler))
      .map(keyOf);
    expect(byHand).toEqual([]);
  });

  it("registers by hand only the paths that are not in contractRoutes", () => {
    const outside = handlers.filter((handler) => !isMockRouteHandler(handler)).map(keyOf);
    expect(outside).toEqual([
      "GET /api/auth/get-session",
      // better-auth's tailscale plugin route (`features/auth/tailscale` on the server).
      "POST /api/auth/tailscale/sign-in",
      "POST /api/auth/one-time-token/verify",
      "all /api/*",
      // better-auth's session routes for Settings > Devices (`./device-sessions-mock`).
      "GET /api/auth/list-sessions",
      "POST /api/auth/revoke-session",
      "POST /api/auth/revoke-other-sessions",
    ]);
  });

  it("answers every built (non-deferred) contract route, bar the listed ones", () => {
    const keys = new Set(handlers.filter(isMockRouteHandler).map(keyOf));
    const missing = routes
      .filter((route) => !route.deferred && !keys.has(route.key))
      .map((route) => route.name);
    // Each is built on the server but no web page calls it yet, so the mock has no handler:
    // threadHeader, listRows: the mock threads send whole transcripts as their view over sync.
    // deleteThread, compact: no delete or compact control in the web yet.
    // setSmallModel, setDenyList: Settings does not write them yet.
    // listProjectCards: the project cards are not on a page yet.
    // treeMetrics: no page shows a tree's metrics yet.
    // needsYou: the dock gets its view over sync.
    // getProjectSetup, putProjectSetup: the setup page is the next slice (K8.3).
    // Add the handler with the page that first calls the route, and drop its name here.
    expect(missing).toEqual([
      "threadHeader",
      "listRows",
      "deleteThread",
      "compact",
      "setSmallModel",
      "setDenyList",
      "listProjectCards",
      "treeMetrics",
      "needsYou",
      "getProjectSetup",
      "putProjectSetup",
    ]);
  });

  it("answers no route the contract does not have", () => {
    const known = new Set(routes.map((route) => route.key));
    const unknown = handlers
      .filter(isMockRouteHandler)
      .map(keyOf)
      .filter((key) => !known.has(key));
    expect(unknown).toEqual([]);
  });
});
