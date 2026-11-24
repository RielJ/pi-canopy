import { apiRoutes, type ApiRoute } from "@pi-canopy/shared/api/endpoints";
import { HttpHandler } from "msw";
import { describe, expect, it } from "vitest";
import { fileHandlers } from "./file-handlers";
import { createMockApi } from "./handlers";
import { isMockRouteHandler, mockRoutePath } from "./mock-route";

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
      "POST /api/auth/one-time-token/verify",
      "all /api/*",
    ]);
  });

  it("lists the routes the mock answers", () => {
    const keys = new Set(handlers.filter(isMockRouteHandler).map(keyOf));
    const missing = routes.filter((route) => !keys.has(route.key)).map((route) => route.name);
    expect(missing).toEqual([
      "graph",
      "compact",
      "deleteThread",
      "diff",
      "next",
      "listPlans",
      // Install spec routes: the inst-web-add and inst-web-manage mocks answer these once wired.
      "searchSkillCatalog",
      "searchPackageCatalog",
      "previewInstall",
      "install",
      "checkInstallUpdates",
      "previewInstallUpdate",
      "applyInstallUpdate",
      "uninstall",
      "restartStatus",
      "restartServer",
    ]);
  });
});
