/**
 * Turns an owned run dir into the card's view (S42b), and reads a member's prompt or output.
 * `run.json` names member files by their origin path; once archived the run is read from its
 * copy, so every member file is looked up by basename in the dir the run is read from.
 */
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  BackgroundMemberFile,
  BackgroundMemberFileResponse,
  BackgroundRun,
} from "@pi-canopy/shared/background-runs/background-runs";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import type { TranscriptEntry } from "../../port/transcript";
import { transcriptFromEntries } from "../transcript/pi-transcript";
import type { MemberStatsCache } from "./member-stats";
import { kindOf, type RunMember } from "./multi-runs-reader";
import type { OwnedRun } from "./run-archive";

/** The most bytes of a member's prompt or output a read returns. */
export const MAX_MEMBER_FILE_BYTES = 256 * 1024;

/** A member file as it is in the dir the run is read from. */
export function memberPath(entry: Pick<OwnedRun, "dir">, file: string): string {
  return join(entry.dir, basename(file));
}

export async function runView(entry: OwnedRun, stats: MemberStatsCache): Promise<BackgroundRun> {
  const { run } = entry;
  const createdAt = Date.parse(run.createdAt);
  const members = await Promise.all(
    run.members.map(async (member) => {
      const read = await stats.read(memberPath(entry, member.sessionFile));
      const startedAt = read.startedAt ?? createdAt;
      return {
        key: member.key,
        label: member.label,
        model: member.model,
        ...(member.thinking === undefined ? {} : { thinking: member.thinking }),
        ...(member.tools === undefined ? {} : { tools: toolNames(member.tools) }),
        status: member.status,
        ...(member.failure === undefined ? {} : { failure: member.failure }),
        followups: member.followups ?? 0,
        tokens: read.tokens,
        cost: read.cost,
        startedAt,
        updatedAt: read.updatedAt ?? startedAt,
        ...(read.lastLine === undefined ? {} : { lastLine: read.lastLine }),
        hasOutput: member.outputFile !== undefined,
      };
    }),
  );
  return {
    runId: entry.runId,
    kind: kindOf(run.kind),
    task: run.task,
    createdAt,
    members,
  };
}

/** `read,bash` as the member's tool names. */
function toolNames(tools: string): string[] {
  return tools
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

function fileOf(member: RunMember, file: BackgroundMemberFile): string | undefined {
  return file === "prompt" ? member.promptFile : member.outputFile;
}

/** Never through a symlink, which could lead out of the run's dir, and never waiting on a pipe. */
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Up to `MAX_MEMBER_FILE_BYTES` of a member's prompt or output; `text` absent when missing. */
export async function readMemberFile(
  entry: OwnedRun,
  member: RunMember,
  file: BackgroundMemberFile,
): Promise<BackgroundMemberFileResponse> {
  const name = fileOf(member, file);
  if (name === undefined) return { truncated: false };
  let handle;
  try {
    handle = await open(memberPath(entry, name), READ_FLAGS);
  } catch {
    return { truncated: false };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { truncated: false };
    const { size } = stat;
    const length = Math.min(size, MAX_MEMBER_FILE_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    // A cut may split a UTF-8 sequence; the decoder replaces the stray bytes.
    return { text: buffer.toString("utf8"), truncated: size > length };
  } finally {
    await handle.close();
  }
}

/** A member's session file as a transcript; empty before pi writes it, and for a symlink. */
export async function readMemberTranscript(
  entry: Pick<OwnedRun, "dir">,
  member: Pick<RunMember, "sessionFile">,
): Promise<readonly TranscriptEntry[]> {
  const path = memberPath(entry, member.sessionFile);
  const info = await lstat(path).catch(() => undefined);
  if (info?.isFile() !== true) return [];
  const { header, entries } = await readSessionFile(path);
  return transcriptFromEntries({ entries, cwd: header?.cwd ?? entry.dir });
}
