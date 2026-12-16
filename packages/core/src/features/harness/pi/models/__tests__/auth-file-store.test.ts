import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Credential } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthFileError, createAuthFileCredentialStore } from "../auth-file-store";

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-auth-"));
  path = join(dir, "auth.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function readJson(): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function fileMode(file: string): Promise<number> {
  return (await stat(file)).mode & 0o777;
}

describe("createAuthFileCredentialStore", () => {
  it("serializes concurrent modify calls from two store instances on one file", async () => {
    await writeFile(path, JSON.stringify({ p: { type: "api_key", env: {} } }), { mode: 0o600 });
    const a = createAuthFileCredentialStore({ path });
    const b = createAuthFileCredentialStore({ path });

    const writes = Array.from({ length: 12 }, (_, i) => {
      const store = i % 2 === 0 ? a : b;
      return store.modify("p", async (current) => {
        // Read-modify-write with a pause inside, so an unlocked store would lose updates.
        const env = current?.type === "api_key" ? (current.env ?? {}) : {};
        await sleep(5);
        return { type: "api_key", env: { ...env, [`k${i}`]: String(i) } };
      });
    });
    await Promise.all(writes);

    const stored = await a.read("p");
    expect(stored?.type).toBe("api_key");
    const env = stored?.type === "api_key" ? stored.env : undefined;
    expect(Object.keys(env ?? {}).sort()).toEqual(
      Array.from({ length: 12 }, (_, i) => `k${i}`).sort(),
    );
  });

  it("takes over a lock older than the stale age", async () => {
    await writeFile(path, "{}", { mode: 0o600 });
    const lockDir = `${path}.lock`;
    await mkdir(lockDir);
    const old = new Date(Date.now() - 60_000);
    await utimes(lockDir, old, old);

    const store = createAuthFileCredentialStore({ path, lockWaitMs: 2_000 });
    await store.modify("p", async () => ({ type: "api_key", key: "k" }));

    expect(await readJson()).toEqual({ p: { type: "api_key", key: "k" } });
  });

  it("waits on a fresh lock and fails once the wait runs out", async () => {
    await writeFile(path, "{}", { mode: 0o600 });
    await mkdir(`${path}.lock`);

    const store = createAuthFileCredentialStore({ path, lockWaitMs: 150 });
    await expect(
      store.modify("p", async () => ({ type: "api_key", key: "k" })),
    ).rejects.toMatchObject({
      code: "ELOCKED",
    });
    expect(await readJson()).toEqual({});
  });

  it("keeps unknown top-level keys and other providers, and writes mode 0600", async () => {
    const original = {
      anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1, extra: { nested: true } },
      zai: { type: "api_key", key: "z" },
      someFutureKey: [1, 2, 3],
    };
    await writeFile(path, JSON.stringify(original), { mode: 0o600 });
    const store = createAuthFileCredentialStore({ path });

    const refreshed: Credential = { type: "oauth", access: "a2", refresh: "r2", expires: 2 };
    await expect(store.modify("anthropic", async () => refreshed)).resolves.toEqual(refreshed);
    await store.modify("openai-codex", async () => ({
      type: "oauth",
      access: "c",
      refresh: "d",
      expires: 3,
      accountId: "acct",
    }));

    expect(await readJson()).toEqual({
      anthropic: refreshed,
      zai: { type: "api_key", key: "z" },
      someFutureKey: [1, 2, 3],
      "openai-codex": { type: "oauth", access: "c", refresh: "d", expires: 3, accountId: "acct" },
    });
    expect(await fileMode(path)).toBe(0o600);
    // No temp file or lock directory is left behind.
    expect(await readdir(dir)).toEqual(["auth.json"]);
  });

  it("writes mode 0600 even when the existing file is wider", async () => {
    await writeFile(path, "{}", { mode: 0o644 });
    const store = createAuthFileCredentialStore({ path });
    await store.modify("p", async () => ({ type: "api_key", key: "k" }));
    expect(await fileMode(path)).toBe(0o600);
  });

  it("creates a missing file at 0600 and leaves it unchanged when fn returns undefined", async () => {
    const store = createAuthFileCredentialStore({ path: join(dir, "nested", "auth.json") });
    await expect(store.modify("p", async () => undefined)).resolves.toBeUndefined();
    expect(await readFile(join(dir, "nested", "auth.json"), "utf8")).toBe("{}");
    expect(await fileMode(join(dir, "nested", "auth.json"))).toBe(0o600);
  });

  it("reads, lists, and deletes credentials", async () => {
    await writeFile(
      path,
      JSON.stringify({
        a: { type: "api_key", key: "x" },
        b: { type: "oauth", access: "a", refresh: "r", expires: 1 },
        junk: "not a credential",
      }),
      { mode: 0o600 },
    );
    const store = createAuthFileCredentialStore({ path });

    expect(await store.read("a")).toEqual({ type: "api_key", key: "x" });
    expect(await store.read("missing")).toBeUndefined();
    expect(await store.list()).toEqual([
      { providerId: "a", type: "api_key" },
      { providerId: "b", type: "oauth" },
    ]);

    await store.delete("a");
    await store.delete("missing");
    expect(await readJson()).toEqual({
      b: { type: "oauth", access: "a", refresh: "r", expires: 1 },
      junk: "not a credential",
    });
  });

  it("reads an absent file as empty", async () => {
    const store = createAuthFileCredentialStore({ path });
    expect(await store.read("a")).toBeUndefined();
    expect(await store.list()).toEqual([]);
  });

  it("names the file, not its content, when the JSON is invalid", async () => {
    await writeFile(path, '{"a": {"type": "api_key", "key": "sk-secret-value"', { mode: 0o600 });
    const store = createAuthFileCredentialStore({ path });

    const error = await store.read("a").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthFileError);
    expect(error).toMatchObject({ kind: "invalid_json", path });
    expect(String(error)).toContain(path);
    expect(String(error)).not.toContain("sk-secret-value");
  });

  it("rejects a malformed entry for the requested provider without echoing it", async () => {
    await writeFile(path, JSON.stringify({ a: { type: "api_key", key: 42, secret: "s3cr3t" } }));
    const store = createAuthFileCredentialStore({ path });
    await expect(store.read("a")).rejects.toMatchObject({ kind: "invalid_entry", providerId: "a" });
    await expect(store.modify("a", async () => ({ type: "api_key", key: "k" }))).rejects.toThrow(
      AuthFileError,
    );
    expect(await readJson()).toEqual({ a: { type: "api_key", key: 42, secret: "s3cr3t" } });
  });

  it("writes through a symlink to its target", async () => {
    const target = join(dir, "real-auth.json");
    await writeFile(target, "{}", { mode: 0o600 });
    await symlink(target, path);
    const store = createAuthFileCredentialStore({ path });

    await store.modify("p", async () => ({ type: "api_key", key: "k" }));

    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({
      p: { type: "api_key", key: "k" },
    });
    expect((await stat(path)).isFile()).toBe(true);
    expect(await readFile(path, "utf8")).toBe(await readFile(target, "utf8"));
  });

  it("keeps a symlink in another directory as a link and leaves no temp file in either directory", async () => {
    const linkDir = join(dir, "links");
    const realDir = join(dir, "real");
    await mkdir(linkDir);
    await mkdir(realDir);
    const target = join(realDir, "auth.json");
    const link = join(linkDir, "auth.json");
    await writeFile(target, "{}", { mode: 0o644 });
    await symlink("../real/auth.json", link);
    const store = createAuthFileCredentialStore({ path: link });

    await store.modify("p", async () => ({ type: "api_key", key: "k" }));

    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({
      p: { type: "api_key", key: "k" },
    });
    expect(await fileMode(target)).toBe(0o600);
    expect(await readdir(linkDir)).toEqual(["auth.json"]);
    expect(await readdir(realDir)).toEqual(["auth.json"]);
  });

  it("writes 2-space JSON with a trailing newline", async () => {
    await writeFile(path, "{}", { mode: 0o600 });
    const store = createAuthFileCredentialStore({ path });
    await store.modify("p", async () => ({ type: "api_key", key: "k" }));
    expect(await readFile(path, "utf8")).toBe(
      `${JSON.stringify({ p: { type: "api_key", key: "k" } }, null, 2)}\n`,
    );
  });

  it("narrows a group- and world-writable file to 0600 on delete", async () => {
    await writeFile(path, JSON.stringify({ p: { type: "api_key", key: "k" } }));
    await chmod(path, 0o666);
    const store = createAuthFileCredentialStore({ path });
    await store.delete("p");
    expect(await readJson()).toEqual({});
    expect(await fileMode(path)).toBe(0o600);
  });

  it("stops before locking when the signal is already aborted", async () => {
    const store = createAuthFileCredentialStore({ path });
    const controller = new AbortController();
    controller.abort();
    await expect(
      store.modify("p", async () => ({ type: "api_key", key: "k" }), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
