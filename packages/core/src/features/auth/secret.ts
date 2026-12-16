/**
 * better-auth's signing secret (spec §8). Generated once into `~/.config/pi-canopy/auth-secret`
 * (32 random bytes, base64url, mode 0600, written with write-file-atomic) and read on later boots,
 * so sessions survive restarts. Never logged.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import writeFileAtomic from "write-file-atomic";

/** The secret better-auth signs cookies with. The brand comes only from {@link loadOrCreateAuthSecret}. */
export type AuthSecret = string & { readonly __brand: "AuthSecret" };

const SECRET_BYTES = 32;
/** base64url of 32 bytes is 43 characters. */
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

function isAuthSecret(value: string): value is AuthSecret {
  return SECRET_PATTERN.test(value);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The secret file exists but does not hold a secret this module wrote. The message never contains the content. */
export class AuthSecretFileError extends Error {
  override readonly name = "AuthSecretFileError";
}

async function readSecret(path: string): Promise<AuthSecret | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  const trimmed = text.trim();
  if (!isAuthSecret(trimmed)) {
    throw new AuthSecretFileError(
      `${path} is not a pi-canopy auth secret (expected 43 base64url characters). Delete it to generate a new one; every paired device must then pair again.`,
    );
  }
  // Tighten a file someone loosened by hand; the secret signs every session cookie.
  const { mode } = await stat(path);
  if ((mode & 0o077) !== 0) await chmod(path, FILE_MODE);
  return trimmed;
}

/** Read the secret at `path`, or generate and store it on first boot. */
export async function loadOrCreateAuthSecret({ path }: { path: string }): Promise<AuthSecret> {
  const existing = await readSecret(path);
  if (existing !== undefined) return existing;
  const generated = randomBytes(SECRET_BYTES).toString("base64url");
  if (!isAuthSecret(generated)) throw new Error("generated auth secret has the wrong shape");
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
  await writeFileAtomic(path, `${generated}\n`, { mode: FILE_MODE });
  return generated;
}
