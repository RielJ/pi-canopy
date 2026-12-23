import type {
  ChangesQuery,
  DiffHunk,
  FileChange,
  NodeChanges,
} from "@pi-canopy/shared/changes/changes";
import type { ReviewDraft, ReviewView } from "@pi-canopy/shared/review/review";
import type { ChatListItem } from "./chat-list-item";
import { mockContractRoute, mockError } from "./mock-route";

type Line = DiffHunk["lines"][number];

const same = (text: string): Line => ({ kind: "context", text });
const add = (text: string): Line => ({ kind: "add", text });
const remove = (text: string): Line => ({ kind: "remove", text });

const FIRST_COMMIT = "a41f2c9";

/** Two turns: the first is committed, the second is not. One file has no lines to show. */
const FILES: readonly FileChange[] = [
  {
    path: "packages/web/src/features/trip-editor/trip-editor.tsx",
    change: "modified",
    hunks: [
      {
        turn: 1,
        commit: FIRST_COMMIT,
        oldStart: 1,
        newStart: 1,
        lines: [
          same('import { useState } from "react";'),
          remove('import { Button } from "../ui/button";'),
          add('import { Button } from "@/components/ui/button";'),
          add('import { Input } from "@/components/ui/input";'),
          same(""),
          same("export function TripEditor() {"),
        ],
      },
      {
        turn: 2,
        commit: null,
        oldStart: 24,
        newStart: 25,
        lines: [
          same("  const [name, setName] = useState(trip.name);"),
          remove("  return <Button onClick={save}>Save</Button>;"),
          add("  return ("),
          add(
            "    <form onSubmit={save} aria-label={`Edit the trip ${name} and every stop on it`}>",
          ),
          add("      <Input value={name} onChange={(event) => setName(event.target.value)} />"),
          add("    </form>"),
          add("  );"),
          same("}"),
        ],
      },
    ],
  },
  {
    path: "packages/web/src/features/trip-editor/stops.ts",
    change: "added",
    hunks: [
      {
        turn: 1,
        commit: FIRST_COMMIT,
        oldStart: 0,
        newStart: 1,
        lines: [
          add("export function stopsOf(trip: { stops: string[] }) {"),
          add("  return trip.stops;"),
          add("}"),
        ],
      },
    ],
  },
  {
    path: "docs/old-trips.md",
    change: "deleted",
    hunks: [
      {
        turn: 2,
        commit: null,
        oldStart: 1,
        newStart: 0,
        lines: [remove("# Old trips"), remove("Gone.")],
      },
    ],
  },
  { path: "packages/web/public/trip.png", change: "added", hunks: [] },
];

/** A build node's changes, narrowed as the server narrows them; other nodes changed nothing. */
function changesOf(thread: ChatListItem, { turn, commit }: ChangesQuery): NodeChanges {
  if (thread.mode !== "build") return { turns: [], commits: [], files: [] };
  const isNarrowed = turn !== undefined || commit !== undefined;
  return {
    turns: [
      { turn: 1, recorded: "full" },
      { turn: 2, recorded: "partly" },
    ],
    commits: [FIRST_COMMIT],
    files: isNarrowed
      ? FILES.flatMap((file) => {
          const hunks = file.hunks.filter((hunk) =>
            turn === undefined ? hunk.commit === commit : hunk.turn === turn,
          );
          return hunks.length === 0 ? [] : [{ ...file, hunks }];
        })
      : [...FILES],
  };
}

/** `GET /threads/:id/changes` and `/changes/tree`, and the comments on them. */
export function changesHandlers({
  threads,
  reviewOf,
  wait,
}: {
  threads: () => readonly ChatListItem[];
  reviewOf: (rootId: string) => ReviewView | undefined;
  wait: () => Promise<void>;
}) {
  const noThread = () => mockError({ status: 404, code: "not_found", message: "No such thread" });
  const subtree = (root: ChatListItem): ChatListItem[] => [
    root,
    ...threads()
      .filter(({ parentId }) => parentId === root.id)
      .flatMap(subtree),
  ];
  const drafts = new Map<string, ReviewDraft>();
  const noDraft: ReviewDraft = { comments: [], updatedAt: null };
  return [
    mockContractRoute("getReviewDraft", ({ params }) => drafts.get(params.id) ?? noDraft),
    mockContractRoute("putReviewDraft", ({ params, body }) => {
      const draft = { comments: body.comments, updatedAt: Date.now() };
      drafts.set(params.id, draft);
      return draft;
    }),
    mockContractRoute("sendReview", async ({ params }) => {
      await wait();
      const { comments } = drafts.get(params.id) ?? noDraft;
      if (comments.length === 0) {
        return mockError({
          status: 409,
          code: "conflict",
          message: "There are no comments to send.",
        });
      }
      drafts.delete(params.id);
      const targets = [...new Set(comments.map(({ targetThreadId }) => targetThreadId))];
      return {
        batches: targets.map((threadId) => ({
          threadId,
          commentCount: comments.filter((each) => each.targetThreadId === threadId).length,
        })),
      };
    }),
    mockContractRoute("changes", async ({ params, query }) => {
      await wait();
      const thread = threads().find(({ id }) => id === params.id);
      if (thread === undefined) return noThread();
      const { turn, commit } = query;
      const scope =
        turn !== undefined
          ? ({ kind: "turn", turn } as const)
          : commit !== undefined
            ? ({ kind: "commit", commit } as const)
            : ({ kind: "all" } as const);
      return { ...changesOf(thread, query), scope };
    }),
    mockContractRoute("treeChanges", async ({ params, query }) => {
      await wait();
      const head = threads().find(({ id }) => id === params.id);
      if (head === undefined) return noThread();
      const nodes = subtree(head)
        .filter(({ id, mode }) => mode === "build" && (query.node ?? id) === id)
        .map((thread) => ({
          threadId: thread.id,
          title: thread.title,
          modelShortName: null,
          status: thread.status,
          subHeadId: null,
          ...changesOf(thread, { turn: query.turn }),
        }));
      return { nodes, review: reviewOf(head.id) ?? null };
    }),
  ];
}
