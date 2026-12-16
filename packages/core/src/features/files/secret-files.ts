/**
 * Secret files (spec §8): the file viewer refuses `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`,
 * `*.pfx`, and `id_*` (SSH keys; `id_*.pub` stays readable), at any depth, unless `config.json`
 * `files.allowSecrets` is true. Agent tools do not use this check.
 */
import { posix } from "node:path";

const SECRET_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx"]);

/** Whether a repo-relative path (either separator) names a secret file. Matches on the file name. */
export function isSecretPath(path: string): boolean {
  const name = posix.basename(path.replaceAll("\\", "/")).toLowerCase();
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (SECRET_EXTENSIONS.has(posix.extname(name))) return true;
  return name.startsWith("id_") && !name.endsWith(".pub");
}
