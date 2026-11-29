/**
 * Turn `config.json` `tailscaleSignIn` into the policy the sign-in endpoint checks against. Runs
 * once at boot. When Tailscale cannot name this machine's login, sign-in stays off (fail closed)
 * and the server still starts: pairing links keep working.
 */
import type { Logger } from "pino";
import type { TailscaleSignInConfig } from "@/app/config";
import type { TailscaleSignInPolicy } from "./caller";
import { cliWhois, ownTailscaleLogin, type Whois } from "./tailscale-cli";

/** The Tailscale lookups sign-in needs. Tests pass fakes. */
export type TailscaleLookups = {
  readonly whois: Whois;
  /** The login this machine is signed in to Tailscale with. Throws when Tailscale is not running. */
  readonly thisMachineLogin: () => Promise<string>;
};

export function cliTailscaleLookups(): TailscaleLookups {
  return { whois: cliWhois(), thisMachineLogin: () => ownTailscaleLogin() };
}

export async function resolveTailscaleSignInPolicy({
  config,
  lookups,
  log,
}: {
  config: TailscaleSignInConfig;
  lookups: TailscaleLookups;
  log: Logger;
}): Promise<TailscaleSignInPolicy | undefined> {
  if (config.kind === "off") return undefined;
  let logins: readonly string[];
  switch (config.allowed.kind) {
    case "logins":
      logins = config.allowed.logins;
      break;
    case "this-machine-login":
      try {
        logins = [(await lookups.thisMachineLogin()).toLowerCase()];
      } catch (error) {
        log.error(
          { err: error },
          "tailscale sign-in is off: could not read this machine's Tailscale login",
        );
        return undefined;
      }
      break;
    default: {
      const exhaustive: never = config.allowed;
      return exhaustive;
    }
  }
  log.info({ host: config.host, logins: logins.length }, "tailscale sign-in is on");
  return { host: config.host, logins: new Set(logins), whois: lookups.whois };
}
