/**
 * Runs a model-written title in the background (see `model-title.ts`). Callers do not await it:
 * `name` returns at once, and its `done` promise never rejects. Every outcome ends with one debug
 * line whose message starts with `title:`.
 */
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { Logger } from "pino";
import { firstLineTitle } from "../first-line-title";
import { cleanTitle, type GenerateTitle } from "./model-title";

/** Renames a thread from `from` to `to` only while its title is still `from`. */
export type RenameIfTitle = (input: {
  readonly threadId: string;
  readonly from: string;
  readonly to: string;
}) => Promise<"renamed" | "kept" | "not_found">;

export type NameThread = (input: { readonly threadId: string; readonly text: string }) => {
  readonly done: Promise<void>;
};

export function createThreadNamer({
  generate,
  model,
  rename,
  log,
}: {
  readonly generate: GenerateTitle;
  /** The thread's effective model, or null when none is set. */
  readonly model: (threadId: string) => ModelRef | null | undefined;
  readonly rename: RenameIfTitle;
  readonly log: Pick<Logger, "debug">;
}): NameThread {
  async function run(threadId: string, text: string): Promise<void> {
    const placeholder = firstLineTitle(text);
    const ref = model(threadId);
    if (ref == null) {
      log.debug({ threadId }, "title: no model, keeping the placeholder");
      return;
    }
    const reply = await generate({ model: ref, text });
    const title = cleanTitle(reply);
    if (title === undefined) {
      log.debug({ threadId }, "title: empty reply, keeping the placeholder");
      return;
    }
    const outcome =
      title === placeholder ? "kept" : await rename({ threadId, from: placeholder, to: title });
    log.debug({ threadId, outcome }, "title: model title");
  }

  return ({ threadId, text }) => ({
    done: run(threadId, text).catch((err: unknown) => {
      log.debug({ err, threadId }, "title: model title failed, keeping the placeholder");
    }),
  });
}
