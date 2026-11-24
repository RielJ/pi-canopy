/** `GET /api/catalog/skills` and `/api/catalog/packages` on a real server with a fake `fetch`. */
import { ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import {
  SearchPackagesResponseSchema,
  SearchSkillsResponseSchema,
} from "@pi-canopy/shared/installs/install";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createCatalogsFeature } from "./feature";
import npmSample from "./npm-search.sample.json";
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

/** One npm search object with the fields the route reads. */
function npmObject({ name, weekly }: { name: string; weekly?: unknown }): unknown {
  return {
    package: {
      name,
      version: "1.0.0",
      description: `${name} package`,
      links: { npm: `https://www.npmjs.com/package/${name}` },
      publisher: { username: "someone" },
    },
    ...(weekly === undefined ? {} : { downloads: { weekly } }),
  };
}

describe("searchPackageCatalog route", () => {
  it("maps the real npm sample (FR-4)", async () => {
    const fake = fakeFetch(() => Response.json(npmSample));
    await boot(fake);

    const res = await get("/catalog/packages?q=memory");

    expect(res.status).toBe(200);
    const body = SearchPackagesResponseSchema.parse(res.json);
    expect(body.total).toBe(14305);
    expect(body.results[0]).toEqual({
      name: "pi-memory",
      version: "0.4.2",
      description:
        "Pi coding agent extension for memory with qmd-powered semantic search across daily logs, long-term memory, and scratchpad",
      weeklyDownloads: 24085,
      npmUrl: "https://www.npmjs.com/package/pi-memory",
      repositoryUrl: "https://github.com/jayzeng/pi-memory",
      publisher: "jayzeng",
    });
    expect(body.results.map((r) => r.name)).toEqual(["pi-memory", "pi-hermes-memory"]);
    expect(fake.calls[0]?.headers.get("user-agent")).toBe("pi-canopy");
  });

  it("sends the keyword plus the text, the page size and from", async () => {
    const fake = fakeFetch(() => Response.json({ objects: [], total: 0 }));
    await boot(fake);

    await get("/catalog/packages?q=%20memory%20search%20&from=50");
    await get("/catalog/packages");
    await get("/catalog/packages?q=%20%20");

    const [withText, empty, blank] = fake.calls.map((c) => c.url);
    expect(withText?.origin + (withText?.pathname ?? "")).toBe(
      "https://registry.npmjs.org/-/v1/search",
    );
    expect(withText?.searchParams.get("text")).toBe("keywords:pi-package memory search");
    expect(withText?.searchParams.get("size")).toBe("50");
    expect(withText?.searchParams.get("from")).toBe("50");
    expect(empty?.searchParams.get("text")).toBe("keywords:pi-package");
    expect(empty?.searchParams.get("from")).toBe("0");
    expect(blank?.searchParams.get("text")).toBe("keywords:pi-package");
  });

  it("refuses a bad from with 400 and no outbound call", async () => {
    const fake = fakeFetch(() => Response.json({ objects: [], total: 0 }));
    await boot(fake);

    const res = await get("/catalog/packages?from=-1");

    expect(res.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("sorts the page by weekly downloads, unknown downloads last", async () => {
    const fake = fakeFetch(() =>
      Response.json({
        objects: [
          npmObject({ name: "few", weekly: 3 }),
          npmObject({ name: "none" }),
          npmObject({ name: "many", weekly: 900 }),
          npmObject({ name: "bad", weekly: "lots" }),
          npmObject({ name: "zero", weekly: 0 }),
          { package: { name: "no-version" } },
          null,
        ],
        total: 7,
      }),
    );
    await boot(fake);

    const body = SearchPackagesResponseSchema.parse((await get("/catalog/packages")).json);

    expect(body.results.map((r) => [r.name, r.weeklyDownloads])).toEqual([
      ["many", 900],
      ["few", 3],
      ["zero", 0],
      ["none", null],
      ["bad", null],
    ]);
    expect(body.total).toBe(7);
  });

  it("turns odd fields into null instead of dropping the item", async () => {
    const fake = fakeFetch(() =>
      Response.json({
        objects: [
          {
            package: {
              name: "odd",
              version: "2.0.0",
              description: 42,
              links: { npm: "not a url", repository: "git@github.com:a/b.git" },
              publisher: "someone",
            },
            downloads: null,
          },
        ],
        total: 1,
      }),
    );
    await boot(fake);

    const body = SearchPackagesResponseSchema.parse((await get("/catalog/packages")).json);

    expect(body.results).toEqual([
      {
        name: "odd",
        version: "2.0.0",
        description: "",
        weeklyDownloads: null,
        npmUrl: null,
        repositoryUrl: null,
        publisher: null,
      },
    ]);
  });

  it("answers 502 catalog_unavailable when npm fails or the envelope is wrong", async () => {
    const answers: Array<() => Response> = [
      () => new Response("down", { status: 503 }),
      () => Response.json({ objects: [] }),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    const fake = fakeFetch(() => {
      const answer = answers[fake.calls.length - 1];
      if (answer === undefined) throw new Error("no answer");
      return answer();
    });
    await boot(fake);

    const messages: string[] = [];
    for (const _ of answers) {
      const res = await get("/catalog/packages?q=memory");
      expect(res.status).toBe(502);
      const { error } = ApiErrorSchema.parse(res.json);
      expect(error.code).toBe("catalog_unavailable");
      messages.push(error.message);
    }
    expect(messages).toEqual([
      "the npm registry answered HTTP 503",
      "the npm registry sent a response that does not parse",
      "the npm registry did not answer",
    ]);
  });
});
