import { describe, expect, it } from "vitest";
import { isSecretPath } from "../secret-files";

describe("isSecretPath (spec §8)", () => {
  it.each([
    ".env",
    ".env.local",
    ".env.production",
    "apps/web/.env",
    "deep/a/b/.env.test",
    "server.pem",
    "certs/server.PEM",
    "tls.key",
    "a/b/c.key",
    "store.p12",
    "cert.pfx",
    "id_rsa",
    "id_ed25519",
    ".ssh/id_ecdsa",
    "keys\\id_rsa",
  ])("refuses %s", (path) => {
    expect(isSecretPath(path)).toBe(true);
  });

  it.each([
    "id_rsa.pub",
    ".ssh/id_ed25519.pub",
    ".envrc",
    "env",
    "src/.environment.ts",
    "keyboard.ts",
    "monkey.keys",
    "README.md",
    "pem.txt",
    "my_id_rsa",
  ])("allows %s", (path) => {
    expect(isSecretPath(path)).toBe(false);
  });
});
