import { apiRoutes, type ApiRoute } from "@pi-canopy/shared/api/endpoints";
import { HttpHandler } from "msw";
import { describe, expect, it } from "vitest";
import { fileHandlers } from "../file-handlers";
import { createMockApi } from "../handlers";
import { isMockRouteHandler, mockRoutePath } from "../mock-route";

/** Scans the handlers the mock app registers (not the source text) against `apiRoutes`. */
describe("the mock's handler list", () => {
  const routes = Object.entries(apiRoutes).map(([name, route]: [string, ApiRoute]) => ({
    name,
    key: `${route.method} ${mockRoutePath(route)}`,
  }));
  const handlers = [...createMockApi().handlers, ...fileHandlers()].filter(
    (handler) => handler instanceof HttpHandler,
  );
  // msw stores `http.all` as the method regex /.+/; name it "all".
  const keyOf = ({ info }: HttpHandler) =>
    `${info.method instanceof RegExp ? "all" : info.method} ${String(info.path)}`;

  it("registers every apiRoutes route through mockRoute, never by a literal path", () => {
    const byHand = handlers
      .filter((handler) => routes.some((route) => route.key === keyOf(handler)))
      .filter((handler) => !isMockRouteHandler(handler))
      .map(keyOf);
    expect(byHand).toEqual([]);
  });

  it("registers by hand only the paths that are not in apiRoutes", () => {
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

  it("lists the routes the mock answers", () => {
    const keys = new Set(handlers.filter(isMockRouteHandler).map(keyOf));
    const missing = routes.filter((route) => !keys.has(route.key)).map((route) => route.name);
    // listEntries: mock threads send whole transcripts as their view, so nothing pages older entries.
    // treeMetrics: no web page reads it yet.
    // The rest are legacy `apiRoutes` the web no longer calls: their mocks now answer the contract
    // route of the same job (`terminalModels` is `listModels`). CP3b step 3 deletes `apiRoutes`.
    expect(missing).toEqual([
      "graph",
      "compact",
      "deleteThread",
      "listEntries",
      "tracker",
      "next",
      "listPlans",
      "getProjectEngine",
      "putProjectEngine",
      "treeMetrics",
      "threadStats",
      "terminalModels",
      "listProjectCards",
      "engineStatus",
      "setDenyList",
    ]);
  });
});
