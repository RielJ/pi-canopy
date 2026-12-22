/**
 * Test helper: a local npm registry on 127.0.0.1 that serves fixture packages built with
 * `npm pack`. Real `npm install` and real `fetch` run against it, so tests never touch the
 * internet. Serves the packument (`/<name>`), version documents (`/<name>/<version|latest>`),
 * tarballs and the downloads API (`/downloads/point/last-week/<name>`). Pass `npmArgs` to every
 * npm call.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type FixturePackage = {
  readonly name: string;
  readonly version: string;
  /** Extra package.json fields (`pi`, `scripts`, `dependencies`, …). */
  readonly packageJson?: Readonly<Record<string, unknown>>;
  /** Files relative to the package root. */
  readonly files?: Readonly<Record<string, string>>;
};

type Published = {
  readonly manifest: Record<string, unknown>;
  readonly tarball: Buffer;
};

export type FixtureRegistry = {
  readonly url: string;
  /** npm args that point npm at this registry with a throwaway cache. */
  readonly npmArgs: readonly string[];
  /** Pack and publish a version; the newest publish becomes `latest`. */
  publish(pkg: FixturePackage): Promise<void>;
  close(): Promise<void>;
};

export async function startFixtureRegistry(): Promise<FixtureRegistry> {
  const workDir = await mkdtemp(join(tmpdir(), "canopy-npm-registry-"));
  const packages = new Map<string, { latest: string; versions: Map<string, Published> }>();
  let baseUrl = "";

  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const tarball = /^\/-\/tarballs\/(.+)\/([^/]+)\.tgz$/.exec(path);
    if (tarball?.[1] !== undefined && tarball[2] !== undefined) {
      const published = packages.get(tarball[1])?.versions.get(tarball[2]);
      if (published === undefined) return send(404, { error: "not found" });
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(published.tarball);
      return;
    }
    const downloads = /^\/downloads\/point\/last-week\/(.+)$/.exec(path);
    if (downloads?.[1] !== undefined) {
      return packages.has(downloads[1])
        ? send(200, { downloads: 1234, package: downloads[1] })
        : send(404, { error: "not found" });
    }
    const doc = /^\/((?:@[^/]+\/)?[^/@]+)(?:\/([^/]+))?$/.exec(path);
    const entry = doc?.[1] === undefined ? undefined : packages.get(doc[1]);
    if (doc?.[1] === undefined || entry === undefined) return send(404, { error: "not found" });
    const version = doc[2];
    if (version === undefined) {
      return send(200, {
        name: doc[1],
        "dist-tags": { latest: entry.latest },
        versions: Object.fromEntries(
          [...entry.versions].map(([v, published]) => [v, published.manifest]),
        ),
      });
    }
    const published = entry.versions.get(version === "latest" ? entry.latest : version);
    return published === undefined
      ? send(404, { error: "not found" })
      : send(200, published.manifest);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port }: AddressInfo = (() => {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("registry: no port");
    return address;
  })();
  baseUrl = `http://127.0.0.1:${port}`;
  // An empty user config keeps the developer's ~/.npmrc (e.g. ignore-scripts=true) out of tests.
  const userConfig = join(workDir, "npmrc");
  await writeFile(userConfig, "");

  return {
    url: baseUrl,
    npmArgs: [
      `--registry=${baseUrl}/`,
      `--cache=${join(workDir, "cache")}`,
      `--userconfig=${userConfig}`,
    ],
    async publish(pkg) {
      const dir = join(workDir, "src", pkg.name.replace("/", "__"), pkg.version);
      await mkdir(dir, { recursive: true });
      const packageJson = { name: pkg.name, version: pkg.version, ...pkg.packageJson };
      await writeFile(join(dir, "package.json"), JSON.stringify(packageJson, null, 2));
      for (const [file, content] of Object.entries(pkg.files ?? {})) {
        await mkdir(join(dir, file, ".."), { recursive: true });
        await writeFile(join(dir, file), content);
      }
      const packDir = join(workDir, "packs");
      await mkdir(packDir, { recursive: true });
      const { stdout } = await run(
        "npm",
        ["pack", dir, "--pack-destination", packDir, "--json", "--ignore-scripts"],
        { cwd: workDir },
      );
      const packed: unknown = JSON.parse(stdout);
      const filename =
        Array.isArray(packed) && typeof packed[0]?.filename === "string"
          ? String(packed[0].filename)
          : undefined;
      if (filename === undefined) throw new Error(`npm pack: unexpected output ${stdout}`);
      const tarball = await readFile(join(packDir, filename));
      const manifest = {
        ...packageJson,
        dist: {
          tarball: `${baseUrl}/-/tarballs/${pkg.name}/${pkg.version}.tgz`,
          shasum: createHash("sha1").update(tarball).digest("hex"),
          integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
        },
      };
      const entry = packages.get(pkg.name) ?? { latest: pkg.version, versions: new Map() };
      entry.versions.set(pkg.version, { manifest, tarball });
      entry.latest = pkg.version;
      packages.set(pkg.name, entry);
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(workDir, { recursive: true, force: true });
    },
  };
}
