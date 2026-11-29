import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { MockForkGroup } from "./fork-mock";
import { POLYGLOT_ROOT_ID } from "./polyglot-mock";
import { STATUS_GALLERY_ROOT_ID } from "./status-gallery";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const MINUTE = 60_000;

/** The parts of the mock data the demo rewrites; `sampleData` returns a superset. */
interface DemoMockData {
  roots: RootSummary[];
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
  forkGroups: MockForkGroup[];
}

/** The demo's feature tree: `/r/e2a9f04b`, "Pair a phone with a QR code". */
export const DEMO_ROOT_ID = "e2a9f04b";

/** Dev-only roots the public demo leaves out: the status gallery and the syntax-highlight sample. */
const DEV_ROOT_IDS: ReadonlySet<string> = new Set([STATUS_GALLERY_ROOT_ID, POLYGLOT_ROOT_ID]);

/** The model the demo's replies name. */
const MODEL = "claude-opus-4-5";

/** A reply that is one text block. */
function say(id: number, text: string) {
  return assistantEntry(id, assistantMessage({ content: [{ type: "text", text }], model: MODEL }));
}

/** A reply that calls one tool, then the tool's result. */
function tool(
  id: number,
  {
    text,
    name,
    args,
    result,
  }: { text: string; name: string; args: Record<string, unknown>; result: string },
) {
  const callId = `call-${id}`;
  return [
    assistantEntry(
      id,
      assistantMessage({
        content: [
          { type: "text", text },
          { type: "toolCall", id: callId, name, arguments: args },
        ],
        stopReason: "toolUse",
        model: MODEL,
      }),
    ),
    toolResultEntry(id + 1, { toolCallId: callId, toolName: name, text: result }),
  ];
}

interface NodeSpec {
  id: string;
  parentId: string | null;
  title: string;
  status: ThreadStatus;
  minutesAgo: number;
  entries: readonly unknown[];
  lifecycle?: ChatListItem["lifecycle"];
  brief?: string;
  completion?: ChatListItem["completion"];
}

const SCAN_QUESTION =
  "After the scan, should the phone stay signed in for 30 days, or until you revoke it in Settings?";

/**
 * Twelve nodes, five levels, at most three children each. A node that waits on another sits under
 * it, so the tree reads top to bottom: HEAD → sub-heads → build nodes.
 */
const NODES: readonly NodeSpec[] = [
  {
    id: DEMO_ROOT_ID,
    parentId: null,
    title: "Pair a phone with a QR code",
    status: { kind: "waiting", settled: 0, total: 2 },
    minutesAgo: 1,
    entries: [
      userEntry(
        1,
        "Let me pair my phone with the desktop app: scan a QR code, get a session, no password.",
      ),
      say(
        2,
        "I split this into two sub-trees.\n\n- **Pairing protocol** owns the one-time token, the single-use redeem check and the device list.\n- **Pair dialog** owns the QR code, the scan flow on the phone and a journey test.\n\nThe device list needs the protocol, so it sits under it. Each sub-head reports back when its tree settles.",
      ),
    ],
  },
  {
    id: "7b3c1e90",
    parentId: DEMO_ROOT_ID,
    title: "Pairing protocol",
    status: { kind: "waiting", settled: 2, total: 3 },
    minutesAgo: 2,
    entries: [
      userEntry(
        1,
        "Own the pairing protocol: a one-time token the QR code carries, redeemed once for a session cookie.",
      ),
      say(
        2,
        "Three build nodes: the token endpoint (with expiry as its own child), the single-use check on redeem, and the device list in Settings. The first two are merged; the device list is building.",
      ),
    ],
  },
  {
    id: "1a6d8f23",
    parentId: "7b3c1e90",
    title: "One-time token endpoint",
    status: { kind: "merged" },
    minutesAgo: 48,
    entries: [
      userEntry(1, "Add POST /api/pair/token. It returns a random token the QR code carries."),
      ...tool(2, {
        text: "Adding the route and its test.",
        name: "bash",
        args: { command: "pnpm vitest run pair-token" },
        result:
          " ✓ pair-token.test.ts (4 tests) 38ms\n\n Test Files  1 passed (1)\n      Tests  4 passed (4)",
      }),
      say(4, "The endpoint returns a 32-byte token. Tests pass; merged into the feature branch."),
    ],
  },
  {
    id: "0c9e4b17",
    parentId: "1a6d8f23",
    title: "Expire tokens after 5 minutes",
    status: { kind: "merged" },
    minutesAgo: 41,
    entries: [
      userEntry(1, "A token older than 5 minutes must not redeem."),
      say(2, "Tokens store their issue time; redeem rejects any older than 5 minutes. Merged."),
    ],
  },
  {
    id: "5f2a7d06",
    parentId: "7b3c1e90",
    title: "Single-use check on redeem",
    status: { kind: "done" },
    lifecycle: "completed",
    minutesAgo: 35,
    entries: [
      userEntry(1, "A token redeems once. A second redeem gets 410 Gone."),
      say(2, "Redeem deletes the token in the same transaction that creates the session. Done."),
    ],
  },
  {
    id: "c4e81b5a",
    parentId: "7b3c1e90",
    title: "Device list in Settings",
    status: { kind: "building" },
    minutesAgo: 2,
    entries: [
      userEntry(1, "List paired devices in Settings → Devices: name, paired date, last seen."),
      ...tool(2, {
        text: "Reading the settings page first.",
        name: "read",
        args: { path: "packages/web/src/features/settings/settings-page.tsx" },
        result:
          'export function SettingsPage() {\n  return (\n    <SettingsSection title="Account">…</SettingsSection>\n  );\n}',
      }),
      say(4, "Adding a Devices section under Account, fed by GET /api/devices."),
    ],
  },
  {
    id: "98d0f3c2",
    parentId: "c4e81b5a",
    title: "Revoke a device",
    status: { kind: "queued", position: 1 },
    minutesAgo: 3,
    entries: [userEntry(1, "Add a Revoke button to each device row. Revoking ends its session.")],
  },
  {
    id: "3e7a2c4d",
    parentId: "98d0f3c2",
    title: "Close the revoked phone's socket",
    status: { kind: "behind_dep" },
    lifecycle: "draft",
    minutesAgo: 3,
    brief:
      "Goal: a revoked phone drops its live connection at once.\nContext: sessions map to sockets in sync/hub.ts.\nConstraints: no polling.",
    entries: [],
  },
  {
    id: "a81f5c39",
    parentId: DEMO_ROOT_ID,
    title: "Pair dialog",
    status: { kind: "waiting", settled: 1, total: 3 },
    minutesAgo: 1,
    entries: [
      userEntry(
        1,
        "Own the pair dialog: show the QR code on desktop and finish pairing on the phone.",
      ),
      say(
        2,
        "Three build nodes: render the QR code, the scan flow on the phone, and a journey test that runs once both land.",
      ),
    ],
  },
  {
    id: "6b0e9a14",
    parentId: "a81f5c39",
    title: "Render the QR code",
    status: { kind: "done" },
    lifecycle: "completed",
    minutesAgo: 22,
    entries: [
      userEntry(1, "Show the pairing URL as a QR code in a dialog, with a copy-link fallback."),
      say(
        2,
        "The dialog renders the code with `qrcode` and refreshes it before the token expires. Done.",
      ),
    ],
  },
  {
    id: "f6c32d88",
    parentId: "a81f5c39",
    title: "Scan flow on the phone",
    status: { kind: "needs_you", cause: "ask_user" },
    minutesAgo: 1,
    entries: [
      userEntry(1, "Open the pairing URL on the phone, redeem the token, land signed in."),
      assistantEntry(
        2,
        assistantMessage({
          content: [
            { type: "text", text: "The redeem works. One decision before I set the cookie." },
            {
              type: "toolCall",
              id: "ask-session-length",
              name: "ask_user",
              arguments: { question: SCAN_QUESTION },
            },
          ],
          stopReason: "toolUse",
          model: MODEL,
        }),
      ),
      toolResultEntry(3, {
        toolCallId: "ask-session-length",
        toolName: "ask_user",
        text: "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.",
        details: { question: SCAN_QUESTION },
      }),
    ],
  },
  {
    id: "2d5b8e71",
    parentId: "f6c32d88",
    title: "Camera permission fallback",
    status: { kind: "checking" },
    minutesAgo: 4,
    entries: [
      userEntry(1, "If the camera is blocked, let the user type the 6-character code instead."),
      ...tool(2, {
        text: "Running the checks.",
        name: "bash",
        args: { command: "pnpm vitest run pair-code-input" },
        result: " ✓ pair-code-input.test.tsx (3 tests) 61ms",
      }),
    ],
  },
  {
    id: "4c1f7a3b",
    parentId: "a81f5c39",
    title: "Pair-dialog journey test",
    status: { kind: "waiting_on_sibling" },
    lifecycle: "draft",
    minutesAgo: 5,
    brief:
      "Goal: a browser journey that pairs a phone end to end.\nContext: runs after the QR code and scan flow land.\nConstraints: use the existing journey.sh harness.",
    entries: [],
  },
];

/** The demo tree's root, threads, transcripts and fork groups. */
export function demoTree(now: number): DemoMockData {
  const childrenOf = (id: string) => NODES.filter((node) => node.parentId === id);
  const threads = NODES.map((node): ChatListItem => ({
    id: node.id,
    rootId: DEMO_ROOT_ID,
    parentId: node.parentId,
    kind: node.parentId === null ? "head" : "fork",
    title: node.title,
    mode: "build",
    lifecycle: node.lifecycle ?? "active",
    archived: false,
    messageCount: node.entries.length,
    status: node.status,
    ...(node.completion === undefined ? {} : { completion: node.completion }),
    ...(node.brief === undefined ? {} : { brief: node.brief }),
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: now - node.minutesAgo * MINUTE,
  }));
  const threadViews = Object.fromEntries(
    NODES.map((node) => [node.id, threadView({ entries: [...node.entries] })]),
  );
  const forkGroups = NODES.flatMap((node): MockForkGroup[] => {
    const children = childrenOf(node.id);
    if (children.length === 0) return [];
    return [
      {
        id: `g-${node.id}`,
        parentId: node.id,
        anchorEntryId: String(node.entries.length),
        state: "open",
        branchIds: children.map((child) => child.id),
      },
    ];
  });
  const statusCounts: RootSummary["statusCounts"] = {};
  for (const { status } of threads)
    statusCounts[status.kind] = (statusCounts[status.kind] ?? 0) + 1;
  const root: RootSummary = {
    id: DEMO_ROOT_ID,
    title: "Pair a phone with a QR code",
    repo: { path: "/Users/dev/code/pi-canopy", baseBranch: "main", baseSha: "8c41e2f" },
    baseShortSha: "8c41e2f",
    createdAt: now - 60 * MINUTE,
    lastActivityAt: now - MINUTE,
    threadCount: threads.length,
    statusCounts,
  };
  return { roots: [root], threads, threadViews, forkGroups };
}

/**
 * Turns the dev mock data into the public demo's (`just demo-build`): drops the dev-only roots,
 * adds the demo tree first, moves the web shell's waiters under the router they wait on, and makes
 * tree nodes Build nodes, since Discuss is only for plain chats now.
 */
export function toDemoData<T extends DemoMockData>(data: T, now: number): T {
  const keep = (rootId: string) => !DEV_ROOT_IDS.has(rootId);
  const tree = demoTree(now);
  const threads = [
    ...tree.threads,
    ...data.threads.filter((thread) => keep(thread.rootId)).map(underRouter),
  ];
  const parents = new Set(threads.map((thread) => thread.parentId));
  return {
    ...data,
    roots: [
      ...tree.roots,
      ...data.roots
        .filter((root) => keep(root.id))
        .map((root) => ({
          ...root,
          statusCounts: renameDiscussing(root.statusCounts),
        })),
    ],
    threads: threads.map((thread) =>
      thread.mode === "discuss" && (thread.parentId !== null || parents.has(thread.id))
        ? {
            ...thread,
            mode: "build",
            status: thread.status.kind === "discussing" ? { kind: "building" } : thread.status,
          }
        : thread,
    ),
    threadViews: {
      ...Object.fromEntries(
        Object.entries(data.threadViews).filter(([id]) => !DEV_ROOT_IDS.has(id)),
      ),
      ...tree.threadViews,
    },
    forkGroups: [
      ...tree.forkGroups,
      ...data.forkGroups.filter((group) => keep(group.parentId)).map(regroupUnderRouter),
    ],
  };
}

/** The web shell's nodes that wait on the router; the demo shows them as its children. */
const ROUTER_ID = "t-router";
const WAITS_ON_ROUTER: ReadonlySet<string> = new Set(["t-auth", "t-build-list"]);

function underRouter(thread: ChatListItem): ChatListItem {
  if (thread.id === "root-canopy") {
    return { ...thread, status: { kind: "waiting", settled: 1, total: 2 } };
  }
  return WAITS_ON_ROUTER.has(thread.id) ? { ...thread, parentId: ROUTER_ID } : thread;
}

function regroupUnderRouter(group: MockForkGroup): MockForkGroup {
  if (group.parentId === ROUTER_ID) {
    return { ...group, branchIds: [...group.branchIds, ...WAITS_ON_ROUTER] };
  }
  return { ...group, branchIds: group.branchIds.filter((id) => !WAITS_ON_ROUTER.has(id)) };
}

function renameDiscussing(counts: RootSummary["statusCounts"]): RootSummary["statusCounts"] {
  const { discussing, ...rest } = counts;
  if (discussing === undefined) return counts;
  return { ...rest, building: (rest.building ?? 0) + discussing };
}
