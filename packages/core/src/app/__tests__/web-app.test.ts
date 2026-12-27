import { request as httpRequest } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WEB_DIST_DIR } from "../config";
import type { CanopyServer } from "../create-server";
import { bootTestServer, TEST_ORIGIN } from "../testing";
import { IMMUTABLE_CACHE, NO_CACHE, UPDATING_HTML } from "../web-app";

const INDEX_HTML = '<!doctype html><html><body><div id="root">canopy-index</div></body></html>';
const ASSET_JS = "console.log('canopy-asset');";
/** Lives next to `dist`, so a traversal that escapes it would read this. */
const SECRET = "canopy-secret-outside-dist";

let dir: string;
let distDir: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-web-"));
  distDir = join(dir, "web", "dist");
  await mkdir(join(distDir, "assets"), { recursive: true });
  await writeFile(join(distDir, "index.html"), INDEX_HTML);
  await writeFile(join(distDir, "assets", "index-abc123.js"), ASSET_JS);
  await writeFile(join(distDir, "favicon.svg"), "<svg/>");
  await writeFile(join(dir, "web", "secret.txt"), SECRET);
  await writeFile(join(dir, "secret.txt"), SECRET);
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

function get(path: string): Promise<Response> {
  if (server === undefined) throw new Error("no server");
  return Promise.resolve(server.app.request(`${TEST_ORIGIN}${path}`));
}

/** A GET over a real socket with the path sent byte for byte (no URL normalisation by the client). */
function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}` } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("a page load that switches to a new build", () => {
  const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

  it("gets the waiting page; assets, scripts and prefetches do not ask", async () => {
    let asked = 0;
    server = await bootTestServer({
      dir,
      webDistDir: distDir,
      features: [
        {
          name: "switches",
          switchesOnPageLoad: async () => {
            asked += 1;
            return true;
          },
        },
      ],
    });
    const load = async (path: string, headers: Record<string, string>) => {
      const res = await server?.app.request(`${TEST_ORIGIN}${path}`, { headers });
      return res?.text();
    };
    expect(await load("/chats/x", {})).toBe(INDEX_HTML);
    expect(await load("/", { ...navigation, "sec-purpose": "prefetch" })).toBe(INDEX_HTML);
    expect(await load("/assets/index-abc123.js", { "sec-fetch-mode": "cors" })).toBe(ASSET_JS);
    expect(asked).toBe(0);
    expect(await load("/chats/x", navigation)).toBe(UPDATING_HTML);
    expect(asked).toBe(1);
  });
});

describe("serving the built web app", () => {
  beforeEach(async () => {
    server = await bootTestServer({ dir, webDistDir: distDir });
  });

  it.each(["/", "/pair", "/chats/x", "/chats/x/outline"])(
    "%s returns index.html, not cached",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/html/);
      expect(res.headers.get("cache-control")).toBe(NO_CACHE);
      expect(await res.text()).toBe(INDEX_HTML);
    },
  );

  it("serves a real asset with long cache headers", async () => {
    const res = await get("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
    expect(await res.text()).toBe(ASSET_JS);
  });

  it("sends a script and WebAssembly gzipped to a browser that takes it, a font as it is", async () => {
    const text = ASSET_JS.repeat(200);
    for (const name of ["big.js", "big.wasm", "big.woff2"])
      await writeFile(join(distDir, "assets", name), text);
    await server?.close();
    server = await bootTestServer({ dir, webDistDir: distDir, port: 0 });
    const { port } = await server.listen();
    const load = (name: string, encoding: string) =>
      fetch(`http://127.0.0.1:${port}/assets/${name}`, {
        headers: { "accept-encoding": encoding },
      });
    for (const name of ["big.js", "big.wasm"]) {
      const res = await load(name, "gzip");
      expect(res.headers.get("content-encoding")).toBe("gzip");
      expect(res.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
      expect(await res.text()).toBe(text);
    }
    expect((await load("big.woff2", "gzip")).headers.get("content-encoding")).toBeNull();
    expect((await load("big.js", "identity")).headers.get("content-encoding")).toBeNull();
  });

  it("serves a top-level file from dist without the long cache", async () => {
    const res = await get("/favicon.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_CACHE);
  });

  it("404s a missing asset instead of sending HTML as a script", async () => {
    const res = await get("/assets/gone-123.js");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("canopy-index");
  });

  it("keeps /api/* a JSON error, never index.html", async () => {
    for (const path of ["/api/unknown", "/api", "/api/threads"]) {
      const res = await get(path);
      const body = ApiErrorSchema.parse(await res.json());
      expect({ path, status: res.status, code: body.error.code }).toEqual({
        path,
        status: 401,
        code: "unauthorized",
      });
    }
  });

  it("answers a plain GET /ws with a JSON 404, not index.html", async () => {
    const res = await get("/ws");
    expect(res.status).toBe(404);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("not_found");
  });

  it("keeps the host check in front of the web app", async () => {
    if (server === undefined) throw new Error("no server");
    const res = await server.app.request("http://evil.example:7420/pair");
    expect(res.status).toBe(403);
  });

  it("never serves a file outside dist, whatever the path spelling", async () => {
    await server?.close();
    server = await bootTestServer({ dir, webDistDir: distDir, port: 0 });
    const { port } = await server.listen();
    for (const path of [
      "/assets/../../package.json",
      "/assets/../../secret.txt",
      "/assets/../../../secret.txt",
      "/../secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/assets/..%5c..%5csecret.txt",
      "/assets//..//..//secret.txt",
    ]) {
      const res = await rawGet(port, path);
      expect({ path, leaked: res.body.includes(SECRET) }).toEqual({ path, leaked: false });
      expect({ path, ok: [200, 400, 404].includes(res.status) }).toEqual({ path, ok: true });
    }
  });
});

describe("when the web app is not built", () => {
  it("still starts, warns once naming `just build`, and answers pages with a 503", async () => {
    const lines: string[] = [];
    const log = pino({ level: "warn" }, { write: (line: string) => void lines.push(line) });
    server = await bootTestServer({ dir, webDistDir: join(dir, "missing-dist"), log });

    const warnings = lines.filter((line) => line.includes("just build"));
    expect(warnings).toHaveLength(1);

    for (const path of ["/", "/pair", "/assets/index-abc123.js"]) {
      const res = await get(path);
      const text = await res.text();
      expect({ path, status: res.status, names: text.includes("just build") }).toEqual({
        path,
        status: 503,
        names: true,
      });
    }
    expect((await get("/api/unknown")).status).toBe(401);
    expect((await get("/healthz")).status).toBe(200);
  });
});

describe("default dist path", () => {
  it("is packages/web/dist, resolved from the server package", () => {
    expect(DEFAULT_WEB_DIST_DIR.split(/[\\/]/).slice(-3)).toEqual(["packages", "web", "dist"]);
  });
});
