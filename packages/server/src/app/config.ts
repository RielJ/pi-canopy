/**
 * Where pi-canopy keeps its files and which addresses it serves (spec §5.1, §8). Every value is
 * injectable so tests never touch the real home directory.
 */
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type GlobalSettings, GlobalSettingsSchema } from "@pi-canopy/shared/projects/settings";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

/**
 * `packages/web/dist`, resolved from this file (`packages/server/src/app/`) so it does not depend
 * on the working directory. `just build` writes it.
 */
export const DEFAULT_WEB_DIST_DIR = fileURLToPath(new URL("../../../web/dist", import.meta.url));

/**
 * `<release>/RELEASE`, resolved from this file like {@link DEFAULT_WEB_DIST_DIR}. `just release`
 * writes it (`sha=`, `ref=`, `built=` lines); a working tree has none.
 */
const DEFAULT_RELEASE_FILE = fileURLToPath(new URL("../../../../RELEASE", import.meta.url));

/** The `sha=` line of a `RELEASE` file, or null when there is no file (a working tree). */
export async function readReleaseSha(file: string = DEFAULT_RELEASE_FILE): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const match = /^sha=(\S+)$/m.exec(text);
  return match?.[1] ?? null;
}

export type ServerPaths = {
  /** `~/.local/share/pi-canopy`, or `$PI_CANOPY_DATA_DIR`. */
  readonly dataDir: string;
  /** `~/.config/pi-canopy`. */
  readonly configDir: string;
  /** `<dataDir>/harness.sqlite`: the Pi Durable session. */
  readonly harnessDb: string;
  /** `<dataDir>/canopy.sqlite`: the pi engine's store (`features/store`). */
  readonly canopyDb: string;
  /** `<dataDir>/auth.sqlite`: better-auth tables, separate from the harness. */
  readonly authDb: string;
  /** `<dataDir>/logs`. */
  readonly logsDir: string;
  /** `<configDir>/auth-secret`. */
  readonly authSecret: string;
  /** `<configDir>/config.json`. */
  readonly configJson: string;
  /** `<configDir>/projects`: one `<projectId>.json` settings file per project (FR-P8). */
  readonly projectSettingsDir: string;
};

export function serverPathsFor({
  dataDir,
  configDir,
}: {
  dataDir: string;
  configDir: string;
}): ServerPaths {
  return {
    dataDir,
    configDir,
    harnessDb: join(dataDir, "harness.sqlite"),
    canopyDb: join(dataDir, "canopy.sqlite"),
    authDb: join(dataDir, "auth.sqlite"),
    logsDir: join(dataDir, "logs"),
    authSecret: join(configDir, "auth-secret"),
    configJson: join(configDir, "config.json"),
    projectSettingsDir: join(configDir, "projects"),
  };
}

export function defaultServerPaths({
  home = homedir(),
  env = process.env,
}: { home?: string; env?: NodeJS.ProcessEnv } = {}): ServerPaths {
  const fromEnv = env["PI_CANOPY_DATA_DIR"];
  const dataDir =
    fromEnv !== undefined && fromEnv !== "" ? fromEnv : join(home, ".local", "share", "pi-canopy");
  return serverPathsFor({ dataDir, configDir: join(home, ".config", "pi-canopy") });
}

const DIR_MODE = 0o700;

/** Create the data, logs and config directories (0700; an existing directory keeps its mode). */
export async function ensureServerDirs(paths: ServerPaths): Promise<void> {
  for (const dir of [paths.dataDir, paths.logsDir, paths.configDir]) {
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
  }
}

export const DEFAULT_BIND = "127.0.0.1";
export const DEFAULT_PORT = 7420;

/** Network settings. `allowedHosts` are the Host header names the server answers to. */
export type NetworkConfig = {
  readonly bind: string;
  readonly port: number;
  /** Hostnames accepted in the Host header: loopback names, `bind`, and `config.json` `allowedHosts`. */
  readonly allowedHosts: readonly string[];
  /** Origins the web app is served from (better-auth `trustedOrigins`, WS Origin check). */
  readonly trustedOrigins: readonly string[];
  /**
   * The origin of `config.json` `publicUrl` (e.g. `https://box.tailnet.ts.net` behind `tailscale
   * serve`), or null when unset. When set it is better-auth's `baseURL` and the pairing-link origin;
   * see {@link appOrigin}.
   */
  readonly publicOrigin: string | null;
  readonly tailscaleSignIn: TailscaleSignInConfig;
};

/**
 * `config.json` `tailscaleSignIn`: devices that open `publicUrl` through `tailscale serve` sign in
 * without a pairing link. `true` allows the login this machine is signed in to Tailscale with;
 * `{ "logins": [...] }` names the allowed logins.
 */
export type TailscaleSignInConfig =
  | { readonly kind: "off" }
  | {
      readonly kind: "on";
      /** `publicUrl`'s host (`box.tailnet.ts.net`, with `:port` when not the default). */
      readonly host: string;
      readonly allowed:
        | { readonly kind: "this-machine-login" }
        | { readonly kind: "logins"; readonly logins: readonly string[] };
    };

const TailscaleSignInFileSchema = z.union([
  z.boolean(),
  z.strictObject({ logins: z.array(z.string().trim().min(1)).min(1) }),
]);

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"] as const;
const LOOPBACK_BINDS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "::1"]);

/** The pi-canopy fields of `config.json` this module reads. Other keys belong to other features. */
const NetworkFileSchema = z.looseObject({
  bind: z.string().min(1).optional(),
  port: z.int().min(0).max(65_535).optional(),
  /** Extra Host names, e.g. a Tailscale MagicDNS name. */
  allowedHosts: z.array(z.string().min(1)).optional(),
  /** Extra origins, e.g. the Vite dev server `http://127.0.0.1:5173`. */
  trustedOrigins: z.array(z.url()).optional(),
  /**
   * The origin a reverse proxy such as `tailscale serve` exposes this server at. Checked by
   * {@link PublicUrlSchema} in {@link networkConfigFor}, so the error names the reason.
   */
  publicUrl: z.string().optional(),
  tailscaleSignIn: TailscaleSignInFileSchema.optional(),
});

export class ServerConfigError extends Error {
  override readonly name = "ServerConfigError";
}

/**
 * `config.json` `publicUrl`: an http(s) URL with no path, query, fragment or credentials. A
 * trailing `/` is allowed (`https://box.ts.net/` is the same origin).
 */
export const PublicUrlSchema = z.url({ protocol: /^https?$/ }).refine(
  (value) => {
    // zod 4 runs a refine even when `z.url` failed, so this can see an unparsable string.
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.username === "" &&
      url.password === ""
    );
  },
  { message: "must be an origin: no path, query, fragment or credentials" },
);

/** The origin, host and hostname of a `publicUrl`; throws {@link ServerConfigError} when it is not one. */
function parsePublicUrl(publicUrl: string): { origin: string; host: string; hostname: string } {
  const parsed = PublicUrlSchema.safeParse(publicUrl);
  if (!parsed.success) {
    const reason = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new ServerConfigError(`publicUrl "${publicUrl}" is invalid: ${reason}`);
  }
  const url = new URL(parsed.data);
  return { origin: url.origin, host: url.host, hostname: url.hostname };
}

async function readNetworkFile(path: string): Promise<z.infer<typeof NetworkFileSchema>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ServerConfigError(`${path} is not valid JSON`);
  }
  const parsed = NetworkFileSchema.safeParse(json);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new ServerConfigError(`${path} has invalid values for: ${keys}`);
  }
  return parsed.data;
}

/** Build the network config from explicit values. Used by {@link loadNetworkConfig} and tests. */
export function networkConfigFor({
  bind = DEFAULT_BIND,
  port = DEFAULT_PORT,
  allowedHosts = [],
  trustedOrigins = [],
  publicUrl,
  tailscaleSignIn = false,
}: {
  bind?: string;
  port?: number;
  allowedHosts?: readonly string[];
  trustedOrigins?: readonly string[];
  /** See {@link NetworkConfig.publicOrigin}. Throws {@link ServerConfigError} when it is not an origin. */
  publicUrl?: string;
  /** See {@link TailscaleSignInConfig}. Throws {@link ServerConfigError} without `publicUrl` or with a non-loopback `bind`. */
  tailscaleSignIn?: z.infer<typeof TailscaleSignInFileSchema>;
}): NetworkConfig {
  const hosts = [...new Set([...LOOPBACK_HOSTS, bind, ...allowedHosts])];
  const served = hosts.map((host) => `http://${host}:${port}`);
  // The proxy's host and origin join the lists; the server itself still binds `bind:port`.
  const pub = publicUrl === undefined ? null : parsePublicUrl(publicUrl);
  return {
    bind,
    port,
    allowedHosts: pub === null ? hosts : [...new Set([...hosts, pub.hostname])],
    trustedOrigins: [
      ...new Set([...served, ...trustedOrigins, ...(pub === null ? [] : [pub.origin])]),
    ],
    publicOrigin: pub?.origin ?? null,
    tailscaleSignIn: tailscaleSignInFor({ setting: tailscaleSignIn, bind, publicHost: pub?.host }),
  };
}

function tailscaleSignInFor({
  setting,
  bind,
  publicHost,
}: {
  setting: z.infer<typeof TailscaleSignInFileSchema>;
  bind: string;
  publicHost: string | undefined;
}): TailscaleSignInConfig {
  if (setting === false) return { kind: "off" };
  if (publicHost === undefined) {
    throw new ServerConfigError("tailscaleSignIn needs publicUrl: the tailscale serve URL");
  }
  // Serve's identity headers can be forged by anyone who reaches the port directly. Bound to
  // loopback, only processes on this machine can; on any other address, the whole network could.
  if (!LOOPBACK_BINDS.has(bind)) {
    throw new ServerConfigError(
      `tailscaleSignIn needs bind 127.0.0.1 (now "${bind}"): other devices could forge the Tailscale login`,
    );
  }
  return {
    kind: "on",
    host: publicHost.toLowerCase(),
    allowed:
      setting === true
        ? { kind: "this-machine-login" }
        : { kind: "logins", logins: setting.logins.map((login) => login.toLowerCase()) },
  };
}

/**
 * The origin the web app is opened at: `publicOrigin` when set, else `http://<bind>:<port>`.
 * `port` overrides `network.port`, for a server that listened on port 0.
 */
export function appOrigin({
  network,
  port = network.port,
}: {
  network: Pick<NetworkConfig, "bind" | "port" | "publicOrigin">;
  port?: number;
}): string {
  return network.publicOrigin ?? `http://${network.bind}:${port}`;
}

/**
 * The origin the server itself listens on, `http://<bind>:<port>`, whatever `publicOrigin` says:
 * what a reverse proxy such as `tailscale serve --bg` must forward to. A wildcard bind (`0.0.0.0`)
 * answers on loopback too, so it maps to `127.0.0.1`. `port` overrides `network.port`, for a
 * server that listened on port 0.
 */
export function localOrigin({
  network,
  port = network.port,
}: {
  network: Pick<NetworkConfig, "bind" | "port">;
  port?: number;
}): string {
  const host = network.bind === "0.0.0.0" ? DEFAULT_BIND : network.bind;
  return `http://${host}:${port}`;
}

/** The `config.json` key that holds the global settings (FR-P9). Other keys belong to other features. */
export const GLOBAL_SETTINGS_KEY = "settings";

export type GlobalSettingsRead =
  | { readonly kind: "ok"; readonly settings: GlobalSettings }
  /** The file or its `settings` key is unreadable; `settings` holds the defaults. */
  | { readonly kind: "invalid"; readonly settings: GlobalSettings; readonly message: string };

async function readConfigObject(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  const json: unknown = JSON.parse(text);
  const parsed = z.record(z.string(), z.unknown()).safeParse(json);
  if (!parsed.success) throw new ServerConfigError(`${path} is not a JSON object`);
  return parsed.data;
}

/** Global settings from `config.json` `settings`. A bad file is reported, never thrown. */
export async function readGlobalSettings({
  paths,
}: {
  paths: Pick<ServerPaths, "configJson">;
}): Promise<GlobalSettingsRead> {
  const defaults = GlobalSettingsSchema.parse({});
  let config: Record<string, unknown>;
  try {
    config = await readConfigObject(paths.configJson);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "invalid", settings: defaults, message: `${paths.configJson}: ${message}` };
  }
  const parsed = GlobalSettingsSchema.safeParse(config[GLOBAL_SETTINGS_KEY] ?? {});
  if (parsed.success) return { kind: "ok", settings: parsed.data };
  const keys = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
  return {
    kind: "invalid",
    settings: defaults,
    message: `${paths.configJson} has invalid settings: ${keys}`,
  };
}

/**
 * Replace `config.json` `settings`, keeping every other key. Written atomically. A file that is not
 * a JSON object throws {@link ServerConfigError}: overwriting it would lose the user's other keys.
 */
export async function writeGlobalSettings({
  paths,
  settings,
}: {
  paths: Pick<ServerPaths, "configJson" | "configDir">;
  settings: GlobalSettings;
}): Promise<GlobalSettings> {
  const checked = GlobalSettingsSchema.parse(settings);
  let config: Record<string, unknown>;
  try {
    config = await readConfigObject(paths.configJson);
  } catch (error) {
    if (error instanceof ServerConfigError) throw error;
    throw new ServerConfigError(`${paths.configJson} is not valid JSON`);
  }
  await mkdir(paths.configDir, { recursive: true, mode: DIR_MODE });
  const next = { ...config, [GLOBAL_SETTINGS_KEY]: checked };
  await writeFileAtomic(paths.configJson, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return checked;
}

/** `config.json` values, with `$PI_CANOPY_PORT` winning over `port`. */
export async function loadNetworkConfig({
  paths,
  env = process.env,
}: {
  paths: Pick<ServerPaths, "configJson">;
  env?: NodeJS.ProcessEnv;
}): Promise<NetworkConfig> {
  const file = await readNetworkFile(paths.configJson);
  const envPort = env["PI_CANOPY_PORT"];
  const port = envPort === undefined || envPort === "" ? file.port : Number(envPort);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65_535)) {
    throw new ServerConfigError(`PI_CANOPY_PORT is not a port number`);
  }
  if (file.publicUrl !== undefined && !PublicUrlSchema.safeParse(file.publicUrl).success) {
    throw new ServerConfigError(
      `${paths.configJson} has an invalid publicUrl: it must be an http(s) origin with no path, query or fragment`,
    );
  }
  return networkConfigFor({
    ...(file.bind === undefined ? {} : { bind: file.bind }),
    ...(port === undefined ? {} : { port }),
    ...(file.allowedHosts === undefined ? {} : { allowedHosts: file.allowedHosts }),
    ...(file.trustedOrigins === undefined ? {} : { trustedOrigins: file.trustedOrigins }),
    ...(file.publicUrl === undefined ? {} : { publicUrl: file.publicUrl }),
    ...(file.tailscaleSignIn === undefined ? {} : { tailscaleSignIn: file.tailscaleSignIn }),
  });
}
