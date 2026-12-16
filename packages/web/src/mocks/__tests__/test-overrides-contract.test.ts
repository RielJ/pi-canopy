import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { contractRoutes } from "@pi-canopy/shared/contract/routes";
import type { ContractRoute } from "@pi-canopy/shared/contract/route";
import { describe, expect, it } from "vitest";
import { API_BASE } from "@/lib/api/client";

/**
 * F20: a test that overrides an endpoint with a hand-written `http.<method>("/api/…")` handler
 * must name a route that exists in `contractRoutes`. Otherwise the test keeps passing against an
 * endpoint the server no longer serves. `/api/auth/*` belongs to better-auth, not to the contract.
 */
const SRC = join(import.meta.dirname, "..", "..");
const SELF = import.meta.filename; // its fixtures plant bad overrides on purpose
const OVERRIDE = /\bhttp\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g;

type Override = { readonly file: string; readonly method: string; readonly path: string };

function* testFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* testFiles(full);
    else if (full.includes("__tests__") && /\.tsx?$/.test(entry.name) && full !== SELF) yield full;
  }
}

/** Every `http.<method>("/api/…")` in a test file, by method and path. */
export function findOverrides(file: string, source: string): Override[] {
  return [...source.matchAll(OVERRIDE)]
    .map(([, method = "", path = ""]) => ({ file, method: method.toUpperCase(), path }))
    .filter(({ path }) => path.startsWith(`${API_BASE}/`));
}

const isParam = (segment: string) => segment.startsWith(":");

/** True when `path` names `route`: same method, same segment count, equal or `:param` segments. */
export function matchesRoute(override: Override, route: ContractRoute): boolean {
  if (override.method !== route.method) return false;
  const want = override.path.slice(API_BASE.length).split("/");
  const have = route.path.split("/");
  return (
    want.length === have.length &&
    want.every((segment, i) => {
      const other = have[i] ?? "";
      return segment === other || isParam(segment) || isParam(other);
    })
  );
}

const isAuth = ({ path }: Override) => path.startsWith(`${API_BASE}/auth/`);

export function strayOverrides(file: string, source: string): Override[] {
  const routes: ContractRoute[] = Object.values(contractRoutes);
  return findOverrides(file, source).filter(
    (override) => !isAuth(override) && !routes.some((route) => matchesRoute(override, route)),
  );
}

describe("test overrides of /api endpoints", () => {
  it("name a route that exists in contractRoutes", () => {
    const stray = [...testFiles(SRC)].flatMap((file) =>
      strayOverrides(relative(SRC, file), readFileSync(file, "utf8")).map(
        ({ file: name, method, path }) => `${name}: ${method} ${path}`,
      ),
    );
    expect(stray).toEqual([]);
  });

  it("flags a planted override of a route the contract does not have", () => {
    const planted = 'server.use(http.get("/api/definitely-not-a-route/:id", () => null));';
    expect(strayOverrides("planted.test.ts", planted)).toHaveLength(1);
  });

  it("flags a real path under the wrong method, and finds a path on the next line", () => {
    expect(strayOverrides("x.test.ts", 'http.delete("/api/chats", r)')).toHaveLength(1);
    expect(strayOverrides("x.test.ts", 'http.get(\n  "/api/chats",\n r)')).toHaveLength(0);
  });

  it("allows /api/auth/*", () => {
    expect(strayOverrides("x.test.ts", 'http.get("/api/auth/list-sessions", r)')).toEqual([]);
  });
});
