/**
 * Streams one background run member's transcript on the sync `thread` topic (`bgrun:` ids), so
 * the peek overlay draws it with the node transcript (S42b). The view is the member's session
 * file through `LiveDoc`, as an idle pi node's is. pi appends each message as it ends, so the
 * relay checks the file's size and mtime every `pollMs` and sends the difference.
 */
import { stat } from "node:fs/promises";
import { diffRevisions } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import type { BackgroundMemberRef } from "@pi-canopy/shared/background-runs/background-run";
import { LiveDoc } from "@/features/engine/live/live-doc";
import type { BackgroundRuns } from "./background-runs";
import { sessionKeyOfThread } from "./background-routes";
import { memberPath } from "./run-view";

export type MemberRelaySink = {
  value(value: JsonValue): void;
  ops(ops: ReturnType<typeof diffRevisions>): void;
};

export const MEMBER_POLL_MS = 1_000;

async function viewOf(file: string): Promise<JsonValue> {
  const doc = new LiveDoc(0);
  doc.addFile(await readSessionFile(file).catch(() => ({ entries: [] })));
  // The view holds pi's message objects (interfaces); a round trip gives the delta its JSON type.
  return JSON.parse(JSON.stringify(doc.view()));
}

async function versionOf(file: string): Promise<string> {
  const info = await stat(file).catch(() => undefined);
  return info === undefined ? "missing" : `${info.size}:${info.mtimeMs}`;
}

/** Undefined when the run or member is unknown. */
export async function openMemberRelay({
  background,
  ref,
  sink,
  pollMs = MEMBER_POLL_MS,
}: {
  background: Pick<BackgroundRuns, "member">;
  ref: BackgroundMemberRef;
  sink: MemberRelaySink;
  pollMs?: number;
}): Promise<{ stop(): void } | undefined> {
  const found = await background.member(sessionKeyOfThread(ref.owner), ref.runId, ref.key);
  if (found === undefined) return undefined;
  const file = memberPath(found.entry, found.member.sessionFile);
  let version = await versionOf(file);
  let sent = await viewOf(file);
  sink.value(sent);
  let stopped = false;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      const next = await versionOf(file);
      if (next === version || stopped) return;
      version = next;
      const view = await viewOf(file);
      if (stopped) return;
      const ops = diffRevisions(sent, view);
      sent = view;
      if (ops.length > 0) sink.ops(ops);
    })().finally(() => {
      busy = false;
    });
  }, pollMs);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
