import { setupServer, type SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileHandlers, MOCK_REPO_DIR } from "../file-handlers";
import { fileLinkTranscripts } from "../file-link-transcripts";

let server: SetupServer | undefined;
beforeEach(() => {
  server = setupServer(...fileHandlers());
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  server?.close();
  server = undefined;
});

async function get(path: string) {
  const response = await fetch(`/api/threads/t-auth/files?${new URLSearchParams({ path })}`);
  return { status: response.status, body: await response.json() };
}

describe("mock files route", () => {
  it("serves a repo-relative path", async () => {
    const { status, body } = await get("packages/server/src/features/auth/auth.ts");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      path: "packages/server/src/features/auth/auth.ts",
      binary: false,
      truncated: false,
      source: "worktree",
    });
    expect(body.content).toContain("betterAuth");
  });

  it("resolves a unique suffix and an absolute path inside the repo", async () => {
    expect((await get("std/01-core.sexp")).body.path).toBe("crates/ship/std/01-core.sexp");
    expect((await get(`${MOCK_REPO_DIR}/README.md`)).body.path).toBe("README.md");
    expect((await get("maps/02-words.sexp")).body.path).toBe(
      "crates/ship/tests/language/maps/02-words.sexp",
    );
  });

  it("lists every match of an ambiguous suffix", async () => {
    const { status, body } = await get("index.ts");
    expect(status).toBe(409);
    expect(body.error.code).toBe("ambiguous");
    expect(body.error.candidates.length).toBeGreaterThan(1);
  });

  it("answers 404 for a missing file and 400 for a path outside the repo", async () => {
    expect((await get("nope/missing.ts")).status).toBe(404);
    expect((await get("../secrets.txt")).status).toBe(400);
    expect((await get("/etc/passwd")).status).toBe(400);
  });

  it("serves a binary file without content and a truncated one", async () => {
    expect((await get("assets/logo.png")).body).toMatchObject({ binary: true, content: "" });
    const big = (await get("logs/build.log")).body;
    expect(big.truncated).toBe(true);
    expect(big.size).toBeGreaterThan(big.content.length);
  });

  it("answers 403 secret for files that may hold secrets, at any depth", async () => {
    for (const path of [
      ".env",
      "apps/web/.env.local",
      "deploy/server.pem",
      "certs/a.key",
      "id_ed25519",
    ]) {
      const { status, body } = await get(path);
      expect([path, status, body.error.code]).toEqual([path, 403, "secret"]);
    }
    expect((await get("keys/id_ed25519.pub")).status).toBe(404);
  });

  it("reads the Done t-theme from the root's checkout", async () => {
    const query = new URLSearchParams({ path: "README.md" });
    const response = await fetch(`/api/threads/t-theme/files?${query}`);
    expect(await response.json()).toMatchObject({ path: "README.md", source: "root" });
  });

  it("can open every inline path in the sample reply", async () => {
    const transcript = JSON.stringify(fileLinkTranscripts());
    const paths = [...transcript.matchAll(/`([^`\s]+\.(?:sexp|md|ts|rs))`/g)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThan(5);
    for (const path of new Set(paths)) {
      // On purpose: one ambiguous suffix and one missing file, so the mock shows both states.
      if (path === "index.ts" || path === "docs/removed.md") continue;
      expect([path, (await get(path)).status]).toEqual([path, 200]);
    }
  });
});
