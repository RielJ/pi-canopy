/**
 * What the open question card keeps in the browser: the draft (selections, notes, current step) in
 * `sessionStorage` under the tool call id, so a re-render or reload keeps it; and the view
 * preference (one question at a time or a list) in `localStorage`, shared by every card.
 */
import type { AskUserQuestion } from "@pi-canopy/shared/contract/canopy-tools/ask-user";
import { z } from "zod";
import { NO_ANSWER, type Answers } from "./ask-user-answers";

export type AskUserView = "steps" | "list";

export const VIEW_KEY = "canopy.askUser.view";
const DRAFT_PREFIX = "canopy.askUser.draft:";

export type Draft = { readonly answers: Answers; readonly step: number };

const DraftSchema = z.object({
  answers: z.array(z.object({ labels: z.array(z.string()), note: z.string() })),
  step: z.number().int(),
});

function draftKey(callId: string): string {
  return `${DRAFT_PREFIX}${callId}`;
}

export function emptyDraft(questions: readonly AskUserQuestion[]): Draft {
  return { answers: questions.map(() => NO_ANSWER), step: 0 };
}

/** The saved draft for `callId`, fitted to `questions`; an empty draft when none or unreadable. */
export function readDraft(callId: string, questions: readonly AskUserQuestion[]): Draft {
  try {
    const raw = sessionStorage.getItem(draftKey(callId));
    const parsed = raw === null ? undefined : DraftSchema.safeParse(JSON.parse(raw));
    if (parsed === undefined || !parsed.success) return emptyDraft(questions);
    const { answers, step } = parsed.data;
    return {
      answers: questions.map((question, index) => {
        const saved = answers[index];
        if (saved === undefined) return NO_ANSWER;
        const known = new Set(question.options.map((option) => option.label));
        return { labels: saved.labels.filter((label) => known.has(label)), note: saved.note };
      }),
      step: Math.min(Math.max(step, 0), questions.length - 1),
    };
  } catch {
    return emptyDraft(questions);
  }
}

export function writeDraft(callId: string, draft: Draft): void {
  try {
    sessionStorage.setItem(draftKey(callId), JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the draft lives in memory only.
  }
}

export function clearDraft(callId: string): void {
  try {
    sessionStorage.removeItem(draftKey(callId));
  } catch {
    // Nothing to clear.
  }
}

export function readView(): AskUserView {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "steps";
  } catch {
    return "steps";
  }
}

export function writeView(view: AskUserView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Not remembered.
  }
}
