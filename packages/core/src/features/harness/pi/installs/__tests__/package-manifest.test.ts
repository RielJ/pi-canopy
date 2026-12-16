import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixtureRegistry, startFixtureRegistry } from "../package-fixtures/registry";
import {
  fetchVersionDoc,
  fetchWeeklyDownloads,
  packageScripts,
  parseNpmSource,
  pinnedSource,
  RegistryError,
  repositoryUrl,
} from "../package-manifest";

describe("parseNpmSource", () => {
  it("accepts npm:<name>[@<version>], scoped or not", () => {
    expect(parseNpmSource("npm:pi-foo")).toEqual({ name: "pi-foo", version: undefined });
    expect(parseNpmSource("npm:pi-foo@1.2.3")).toEqual({ name: "pi-foo", version: "1.2.3" });
    expect(parseNpmSource("npm:@acme/pi-foo@^2")).toEqual({ name: "@acme/pi-foo", version: "^2" });
  });

  it("rejects other forms", () => {
    const rejected = ["pi-foo", "npm:", "npm:Pi Foo", "npm:../x", "owner/repo", "npm:a@$(x)"];
    expect(rejected.map(parseNpmSource)).toEqual(rejected.map(() => undefined));
  });

  it("pins to the exact version", () => {
    expect(pinnedSource({ name: "@acme/pi-foo", version: "2.0.1" })).toBe("npm:@acme/pi-foo@2.0.1");
  });
});

describe("repositoryUrl", () => {
  it.each([
    ["git+https://github.com/o/r.git", "https://github.com/o/r"],
    [{ url: "git://github.com/o/r.git" }, "https://github.com/o/r"],
    ["git@github.com:o/r.git", "https://github.com/o/r"],
    ["github:o/r", "https://github.com/o/r"],
    ["o/r", "https://github.com/o/r"],
    ["not a url", null],
    [undefined, null],
  ])("%j → %s", (input, expected) => {
    expect(repositoryUrl(input)).toBe(expected);
  });
});

describe("packageScripts", () => {
  it("flags preinstall, install and postinstall only", () => {
    expect(packageScripts({ postinstall: "node x", test: "vitest", preinstall: "a" })).toEqual([
      { name: "postinstall", command: "node x", lifecycle: true },
      { name: "test", command: "vitest", lifecycle: false },
      { name: "preinstall", command: "a", lifecycle: true },
    ]);
  });
});

describe("registry reads", () => {
  let registry: FixtureRegistry;
  beforeAll(async () => {
    registry = await startFixtureRegistry();
    await registry.publish({
      name: "pi-demo",
      version: "1.0.0",
      packageJson: { description: "Demo", pi: { extensions: ["./ext.ts"] } },
    });
    await registry.publish({
      name: "pi-demo",
      version: "1.1.0",
      packageJson: { description: "New" },
    });
  }, 60_000);
  afterAll(() => registry.close());

  it("reads latest and an exact version", async () => {
    const latest = await fetchVersionDoc({
      fetch,
      registryUrl: registry.url,
      name: "pi-demo",
      version: undefined,
    });
    expect(latest).toMatchObject({ version: "1.1.0", description: "New" });
    const old = await fetchVersionDoc({
      fetch,
      registryUrl: registry.url,
      name: "pi-demo",
      version: "1.0.0",
    });
    expect(old.pi).toEqual({ extensions: ["./ext.ts"] });
  });

  it("throws RegistryError for an unknown package", async () => {
    await expect(
      fetchVersionDoc({ fetch, registryUrl: registry.url, name: "nope", version: undefined }),
    ).rejects.toBeInstanceOf(RegistryError);
  });

  it("returns weekly downloads, or null when the API fails", async () => {
    expect(await fetchWeeklyDownloads({ fetch, downloadsUrl: registry.url, name: "pi-demo" })).toBe(
      1234,
    );
    expect(await fetchWeeklyDownloads({ fetch, downloadsUrl: registry.url, name: "nope" })).toBe(
      null,
    );
  });
});
