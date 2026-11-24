/** Install routes on a real server with fake installers: target, global check, expiry, queue, errors. */
import { join } from "node:path";
import type { SkillPreview } from "@pi-canopy/shared/installs/install";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createInstallsFeature, type InstallsFeatureOptions } from "./feature";
import { InstallError, type SkillInstaller } from "./installer";

let dir: string;
let server: CanopyServer | undefined;
let token: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-installs-route-");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

type SwitchCall = { scope: string; name: string; enabled: boolean | undefined };

function fakeSkills(overrides: Partial<SkillInstaller> = {}): SkillInstaller & {
  disposed: string[];
} {
  const disposed: string[] = [];
  return {
    disposed,
    async preview({ source, target, previewId, expiresAt }) {
      if (source === "bad")
        throw new InstallError({ code: "bad_request", message: "Unknown source" });
      const preview: SkillPreview = {
        kind: "skill",
        previewId,
        source,
        commit: "c1",
        target:
          target.scope === "global"
            ? { scope: "global" }
            : { scope: "project", projectId: target.projectId ?? "" },
        items: [
          {
            name: "alpha",
            description: "A",
            skillMd: "# alpha",
            files: ["SKILL.md"],
            targetPath: join(target.skillsDir, "alpha"),
            clash: "none",
          },
        ],
        expiresAt,
      };
      return { preview, dispose: async () => void disposed.push(previewId) };
    },
    async install({ picks, target }) {
      return {
        installed: picks.map((pick) => ({
          kind: "skill" as const,
          name: pick.rename ?? pick.name,
          scope: target.scope,
          path: join(target.skillsDir, pick.rename ?? pick.name),
        })),
        toolsNeedRestart: false,
      };
    },
    async checkUpdates() {
      return { updates: [], failed: [] };
    },
    async previewUpdate() {
      throw new InstallError({ code: "not_found", message: "No such skill" });
    },
    async applyUpdate() {
      return { installed: [], toolsNeedRestart: false };
    },
    async uninstall() {
      return { toolsNeedRestart: false };
    },
    ...overrides,
  };
}

async function boot(
  options: Partial<InstallsFeatureOptions> & { skillInstaller: SkillInstaller },
): Promise<{ switches: SwitchCall[]; forgotten: string[] }> {
  const switches: SwitchCall[] = [];
  const forgotten: string[] = [];
  const projects = new Map([["p1", join(dir, "project")]]);
  server = await bootTestServer({
    dir,
    features: [
      modelsFeature,
      createInstallsFeature({
        homeDir: join(dir, "home"),
        projectPath: (id) => projects.get(id),
        switches: {
          setSkill: ({ target, name, enabled }) =>
            void switches.push({ scope: target.scope, name, enabled }),
          setExtension: () => {},
        },
        forgetLastSeen: ({ name }) => void forgotten.push(name),
        ...options,
      }),
    ],
  });
  token = (await pair(server)).token;
  return { switches, forgotten };
}

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  if (server === undefined) throw new Error("no server");
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

let seq = 0;
const rid = () => `r${++seq}`;
const project = { scope: "project", projectId: "p1" } as const;

async function previewSkill(target: unknown = project): Promise<string> {
  const res = await post("/installs/preview", {
    requestId: rid(),
    kind: "skill",
    source: "o/r",
    target,
  });
  expect(res.status).toBe(200);
  return res.json.previewId;
}

describe("install routes", () => {
  it("previews into the project's skills folder and installs switched off (FR-15)", async () => {
    const skills = fakeSkills();
    const { switches } = await boot({ skillInstaller: skills });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "o/r",
      target: project,
    });
    expect(res.status).toBe(200);
    expect(res.json.items[0].targetPath).toBe(join(dir, "project", ".pi", "skills", "alpha"));
    const installed = await post("/installs", {
      requestId: rid(),
      previewId: res.json.previewId,
      picks: [{ name: "alpha" }],
    });
    expect(installed.status).toBe(200);
    expect(installed.json).toEqual({
      installed: [
        {
          kind: "skill",
          name: "alpha",
          scope: "project",
          path: join(dir, "project", ".pi", "skills", "alpha"),
        },
      ],
      toolsNeedRestart: false,
    });
    expect(switches).toEqual([{ scope: "project", name: "alpha", enabled: false }]);
    expect(skills.disposed).toEqual([res.json.previewId]);
    // The preview is used up.
    const again = await post("/installs", {
      requestId: rid(),
      previewId: res.json.previewId,
      picks: [{ name: "alpha" }],
    });
    expect(again.status).toBe(404);
  });

  it("replays a repeated requestId instead of installing twice", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const previewId = await previewSkill();
    const body = { requestId: "same", previewId, picks: [{ name: "alpha" }] };
    const first = await post("/installs", body);
    const second = await post("/installs", body);
    expect(first.status).toBe(200);
    expect(second).toEqual(first);
  });

  it("refuses a global install without globalConfirmed (W4)", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const previewId = await previewSkill({ scope: "global" });
    const refused = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(refused.status).toBe(400);
    expect(refused.json.error.message).toContain("globalConfirmed");
    const ok = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
      globalConfirmed: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.json.installed[0].path).toBe(join(dir, "home", ".pi", "agent", "skills", "alpha"));
  });

  it("reports an expired preview and disposes it", async () => {
    let now = 1_000;
    const skills = fakeSkills();
    await boot({ skillInstaller: skills, now: () => now });
    const previewId = await previewSkill();
    now += 15 * 60 * 1000;
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(404);
    expect(res.json.error.message).toContain("expired");
    expect(skills.disposed).toEqual([previewId]);
  });

  it("404s an unknown project and 400s an unknown source", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const unknown = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "o/r",
      target: { scope: "project", projectId: "nope" },
    });
    expect(unknown.status).toBe(404);
    const bad = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "bad",
      target: project,
    });
    expect(bad).toEqual({
      status: 400,
      json: { error: { code: "bad_request", message: "Unknown source" } },
    });
  });

  it("refuses package requests when no package installer is wired", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "package",
      source: "npm:x",
      target: project,
    });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe("Package installs are not available");
  });

  it("maps install_failed to 502 with the output tail and clears the switches", async () => {
    const tail = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    const { switches } = await boot({
      skillInstaller: fakeSkills({
        install: async () => {
          throw new InstallError({
            code: "install_failed",
            message: "copy failed",
            outputTail: tail,
          });
        },
      }),
    });
    const previewId = await previewSkill();
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(502);
    expect(res.json.error.code).toBe("install_failed");
    expect(res.json.error.outputTail).toHaveLength(40);
    expect(res.json.error.outputTail[39]).toBe("line 59");
    expect(switches).toEqual([
      { scope: "project", name: "alpha", enabled: false },
      { scope: "project", name: "alpha", enabled: undefined },
    ]);
  });

  it("refuses a second install in the same folder while one runs (FR-19)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const base = fakeSkills();
    await boot({
      skillInstaller: fakeSkills({
        install: async (input) => {
          await gate;
          return base.install(input);
        },
      }),
    });
    const a = await previewSkill();
    const b = await previewSkill();
    const first = post("/installs", { requestId: rid(), previewId: a, picks: [{ name: "alpha" }] });
    await new Promise((done) => setTimeout(done, 20));
    const second = await post("/installs", {
      requestId: rid(),
      previewId: b,
      picks: [{ name: "alpha" }],
    });
    expect(second.status).toBe(409);
    expect(second.json.error.message).toBe("Another install is running");
    release();
    expect((await first).status).toBe(200);
  });

  it("fails an install past the timeout with install_failed (FR-20)", async () => {
    await boot({
      skillInstaller: fakeSkills({ install: () => new Promise(() => {}) }),
      timeoutMs: 20,
    });
    const previewId = await previewSkill();
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(502);
    expect(res.json.error.message).toContain("Timed out");
  });

  it("uninstall clears the switch and the last-seen row (FR-27)", async () => {
    const { switches, forgotten } = await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/uninstall", {
      requestId: rid(),
      ref: { kind: "skill", name: "alpha" },
      target: project,
    });
    expect(res).toEqual({ status: 200, json: { toolsNeedRestart: false } });
    expect(switches).toEqual([{ scope: "project", name: "alpha", enabled: undefined }]);
    expect(forgotten).toEqual(["alpha"]);
  });

  it("validates bodies with the contract schema", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      target: project,
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe("bad_request");
  });
});
