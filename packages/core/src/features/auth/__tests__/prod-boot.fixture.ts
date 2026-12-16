/**
 * Run by `auth.test.ts` in a child process with NODE_ENV=production: better-auth reads NODE_ENV
 * once at import, so production defaults (rate limit on) can't be reached inside the test worker.
 * Boots auth, sends two pairing requests, and writes better-auth's log lines plus the effective
 * rate-limit flag to stdout as JSON lines.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { openAuth } from "../create-auth";
import { loadOrCreateAuthSecret } from "../secret";

const origin = "http://127.0.0.1:7420";
const dir = await mkdtemp(join(tmpdir(), "pi-canopy-auth-prod-"));
try {
  const secret = await loadOrCreateAuthSecret({ path: join(dir, "auth-secret") });
  const { auth, close } = await openAuth({
    path: join(dir, "auth.sqlite"),
    secret,
    baseURL: origin,
    trustedOrigins: [origin],
    log: pino({ level: "debug" }),
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      await auth.handler(
        new Request(`${origin}/api/auth/one-time-token/verify`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ token: "not-a-token" }),
        }),
      );
    }
    const context = await auth.$context;
    process.stdout.write(`${JSON.stringify({ rateLimitEnabled: context.rateLimit.enabled })}\n`);
  } finally {
    close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
