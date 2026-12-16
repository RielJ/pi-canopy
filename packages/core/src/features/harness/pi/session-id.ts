/**
 * The pi adapter's `SessionId`: what `attach` needs to find the session after a restart. `key` is
 * the host session key (a reattached host still holds it); `file` is pi's session file, which a
 * fresh host resumes; `cwd` is where it opens.
 */
import { z } from "zod";
import { type SessionId, SessionIdSchema } from "../port/ids";

const PiSessionRefSchema = z.object({
  key: z.string().min(1),
  file: z.string().min(1),
  cwd: z.string().min(1),
});
export type PiSessionRef = z.infer<typeof PiSessionRefSchema>;

const PREFIX = "pi:";

export function encodeSessionId(ref: PiSessionRef): SessionId {
  return SessionIdSchema.parse(
    `${PREFIX}${Buffer.from(JSON.stringify(ref)).toString("base64url")}`,
  );
}

/** The ref inside `sessionId`, or `undefined` when it is not a pi session id. */
export function decodeSessionId(sessionId: SessionId): PiSessionRef | undefined {
  if (!sessionId.startsWith(PREFIX)) return undefined;
  try {
    const json: unknown = JSON.parse(
      Buffer.from(sessionId.slice(PREFIX.length), "base64url").toString("utf8"),
    );
    const parsed = PiSessionRefSchema.safeParse(json);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
