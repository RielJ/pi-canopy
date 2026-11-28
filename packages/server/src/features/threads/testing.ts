/** Test helpers for the threads feature: temp git repos and direct harness writes. No network. */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, Harness } from "@earendil-works/pi-durable";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

const GIT_ENV = TEST_GIT_ENV;

export type TestRepo = {
  readonly path: string;
  readonly git: (...args: string[]) => string;
};

/** A git repo on branch `main` with one commit. */
export async function createTestRepo(path: string): Promise<TestRepo> {
  await mkdir(path, { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: path, env: GIT_ENV, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(path, "README.md"), "hello\n");
  git("add", "-A");
  git("commit", "--quiet", "--no-gpg-sign", "-m", "init");
  return { path, git };
}

/** The `ConversationId` behind a thread id, found by scanning (tests only). */
export async function conversationIdOf(
  harness: Harness,
  threadId: string,
): Promise<ConversationId> {
  let cursor: Cursor | undefined;
  do {
    const page = await harness.commit(
      (tx) => tx.scanConversations({}, 100, cursor),
      BACKGROUND_CONTEXT,
    );
    const found = page.items.find((record) => String(record.id) === threadId);
    if (found !== undefined) return found.id;
    cursor = page.next;
  } while (cursor !== undefined);
  throw new Error(`no conversation ${threadId}`);
}

/** Append one user message entry at `timestamp`, as a run would (without a model call). */
export async function appendUserMessage({
  harness,
  conversationId,
  text,
  timestamp,
}: {
  harness: Harness;
  conversationId: ConversationId;
  text: string;
  timestamp: number;
}): Promise<void> {
  await harness.commit(async (tx) => {
    await tx.appendEntry(conversationId, {
      kind: "canopy.test.message",
      model: [{ role: "user", content: text, timestamp }],
    });
  }, BACKGROUND_CONTEXT);
}
