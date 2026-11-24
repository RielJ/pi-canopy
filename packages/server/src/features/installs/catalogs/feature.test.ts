/** `GET /api/catalog/skills` and `/api/catalog/packages` on a real server with a fake `fetch`. */
import { ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import { SearchSkillsResponseSchema } from "@pi-canopy/shared/installs/install";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createCatalogsFeature } from "./feature";
import skillsSample from "./skills-sh-search.sample.json";
import { SKILL_SEARCH_TTL_MS } from "./skills-sh";
import { type FakeFetch, fakeFetch } from "./testing-fetch";

let dir: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-catalogs-");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

async function boot(fake: FakeFetch, now: () => number = Date.now): Promise<void> {
  server = await bootTestServer({
    dir,
    features: [modelsFeature, createCatalogsFeature({ fetch: fake.fetch, now })],
  });
}

async function get(path: string): Promise<{ status: number; json: unknown }> {
  if (server === undefined) throw new Error("no server");
  const { token } = await pair(server);
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    headers: { authorization: `Bearer ${token}`, origin: TEST_ORIGIN },
  });
  return { status: res.status, json: await res.json() };
}

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("searchSkillCatalog route", () => {
  it("proxies skills.sh and parses the real sample (FR-1, FR-2)", async () => {
    const fake = fakeFetch(() => Response.json(skillsSample));
    await boot(fake);

    const res = await get("/catalog/skills?q=react");

    expect(res.status).toBe(200);
    const body = SearchSkillsResponseSchema.parse(res.json);
    expect(body.results[0]).toEqual({
      id: "vercel-labs/agent-skills/vercel-react-best-practices",
      source: "vercel-labs/agent-skills",
      skillId: "vercel-react-best-practices",
      name: "vercel-react-best-practices",
      installs: 929036,
    });
    expect(body.results).toHaveLength(3);
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    expect(call?.url.href).toBe("https://skills.sh/api/search?q=react");
    expect(call?.headers.get("user-agent")).toBe("pi-canopy");
    expect(call?.signal).toBeInstanceOf(AbortSignal);
  });

  it("drops items that do not parse and keeps the rest", async () => {
    const fake = fakeFetch(() =>
      Response.json({ skills: [{ id: "x" }, skillsSample.skills[1], "junk"] }),
    );
    await boot(fake);

    const body = SearchSkillsResponseSchema.parse((await get("/catalog/skills?q=react")).json);

    expect(body.results.map((r) => r.name)).toEqual(["vercel-react-native-skills"]);
  });

  it("refuses a query under 2 characters with 400 and no outbound call", async () => {
    const fake = fakeFetch(() => Response.json(skillsSample));
    await boot(fake);

    const short = await get("/catalog/skills?q=%20r%20");
    const missing = await get("/catalog/skills");

    expect(short.status).toBe(400);
    expect(errorCode(short.json)).toBe("bad_request");
    expect(missing.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("caches a query for 60 s, then asks skills.sh again (FR-3)", async () => {
    let clock = 1_000_000;
    const fake = fakeFetch(() => Response.json(skillsSample));
    await boot(fake, () => clock);

    await get("/catalog/skills?q=react");
    clock += SKILL_SEARCH_TTL_MS - 1;
    const cached = await get("/catalog/skills?q=react");
    expect(cached.status).toBe(200);
    expect(fake.calls).toHaveLength(1);

    await get("/catalog/skills?q=vue");
    expect(fake.calls).toHaveLength(2);

    clock += 1;
    await get("/catalog/skills?q=react");
    expect(fake.calls).toHaveLength(3);
  });

  it("answers 502 catalog_unavailable when skills.sh fails, and does not cache it", async () => {
    let fail = true;
    const fake = fakeFetch(() =>
      fail ? new Response("down", { status: 500 }) : Response.json(skillsSample),
    );
    await boot(fake);

    const res = await get("/catalog/skills?q=react");
    expect(res.status).toBe(502);
    expect(ApiErrorSchema.parse(res.json).error).toEqual({
      code: "catalog_unavailable",
      message: "skills.sh answered HTTP 500",
    });

    fail = false;
    expect((await get("/catalog/skills?q=react")).status).toBe(200);
    expect(fake.calls).toHaveLength(2);
  });

  it("answers 502 catalog_unavailable for a wrong envelope or a network error", async () => {
    const bodies: Array<() => Response> = [
      () => Response.json({ results: [] }),
      () => new Response("<html>", { status: 200 }),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    const fake = fakeFetch((url) => {
      const answer = bodies[Number(url.searchParams.get("q")?.at(-1))];
      if (answer === undefined) throw new Error("no answer");
      return answer();
    });
    await boot(fake);

    for (const q of ["q0", "q1", "q2"]) {
      const res = await get(`/catalog/skills?q=${q}`);
      expect(res.status).toBe(502);
      expect(errorCode(res.json)).toBe("catalog_unavailable");
    }
  });
});
