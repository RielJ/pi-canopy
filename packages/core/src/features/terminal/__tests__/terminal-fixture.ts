/** Terminal tabs over real pi hosts and the contract suite's scripted model. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES, type Capabilities, CapabilitiesSchema } from "@pi-canopy/shared/harness";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { piContractFixture } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import { SessionIdSchema } from "@/features/harness/port/ids";
import { openStore, type Store } from "@/features/store/store";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import { createTabCards } from "../tab-cards";
import { createTabRows } from "../tab-rows";
import { TerminalTabs, type TerminalTabsDeps } from "../terminal-tabs";
import { withTerminalThreads } from "../terminal-topic";

export const PROJECT = "p1";

const allOn: Capabilities = CapabilitiesSchema.parse(
  Object.fromEntries(CAPABILITIES.map((name) => [name, { on: true }])),
);

export type Subscriber = {
  readonly messages: ServerMessage[];
  /** The rows a web client shows now: the last snapshot, then every upsert, stream and remove. */
  rows(): TranscriptRow[];
  text(): string;
  stop(): void;
};

export async function terminalFixture(deps: Partial<TerminalTabsDeps> = {}) {
  const pi = piContractFixture();
  let store: Store = await openStore({ path: join(pi.root, "canopy.sqlite") });
  const build = (harness: PiHarness) =>
    new TerminalTabs({
      rows: createTabRows({ store }),
      cards: createTabCards({ store }),
      ...harness.terminalAccess(),
      projectCwd: (id) => (id === PROJECT ? pi.cwd : undefined),
      denyList: () => undefined,
      log: { warn: () => {} },
      now: Date.now,
      ...deps,
    });
  const wire = (tabs: TerminalTabs): TopicRegistry => {
    const topics = createTopicRegistry();
    withTerminalThreads({
      topics,
      tabs: () => tabs,
      capabilities: () => allOn,
      schedule: (run) => {
        run();
        return () => {};
      },
    }).register("thread", {
      subscribe: () => {
        throw new Error("not a terminal thread");
      },
    });
    return topics;
  };
  let tabs = build(pi.harness as PiHarness);
  let topics = wire(tabs);
  return {
    pi,
    get store() {
      return store;
    },
    get tabs() {
      return tabs;
    },
    /** A new server on the same data; the hosts keep running. */
    async restart(): Promise<void> {
      const harness = (await pi.restart()) as PiHarness;
      store.close();
      store = await openStore({ path: join(pi.root, "canopy.sqlite") });
      tabs = build(harness);
      topics = wire(tabs);
    },
    async subscribe(tabId: string): Promise<Subscriber> {
      const messages: ServerMessage[] = [];
      const stop = await topics.start({ topic: "thread", id: `terminal:${tabId}` }, (message) =>
        messages.push(message),
      );
      const rows = () => shownRows(messages);
      return {
        messages,
        rows,
        text: () => JSON.stringify(rows()),
        stop: () => stop?.(),
      };
    },
    /** Pi's folder for the project's sessions. */
    get sessionsDir(): string {
      const [folder] = readdirSync(join(pi.root, "agent", "sessions"));
      if (folder === undefined) throw new Error("pi saved no session");
      return join(pi.root, "agent", "sessions", folder);
    },
    /** What the user messages in the tab's session file say, one entry per message. */
    savedPrompts(tabId: string): string[] {
      const id = tabs.get(tabId)?.resumeId;
      if (id === undefined) return [];
      const file = join(this.sessionsDir, id);
      return readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.includes('"role":"user"'));
    },
    /** The process of the host that has the tab's session. */
    async hostPid(tabId: string): Promise<number> {
      const hosts = await (pi.harness as PiHarness).terminalAccess().hosts();
      const pid = hosts.hostFor(`terminal:${tabId}`)?.hello.pid;
      if (pid === undefined) throw new Error(`no host for ${tabId}`);
      return pid;
    },
    /** Lets a held reply go on. */
    release: () => pi.release({ sessionId: SessionIdSchema.parse("any") }),
    close: () => store.close(),
  };
}

function shownRows(messages: readonly ServerMessage[]): TranscriptRow[] {
  const rows = new Map<string, TranscriptRow>();
  for (const message of messages) {
    if (message.type === "thread.snapshot") {
      rows.clear();
      for (const row of message.rows) rows.set(row.key, row);
    } else if (message.type === "thread.rows") {
      for (const key of message.remove) rows.delete(key);
      for (const row of message.upsert) rows.set(row.key, row);
    } else if (message.type === "thread.stream") {
      const row = rows.get(message.key);
      if (row?.kind !== "live") continue;
      const parts = row.parts.map((part, index) => {
        if (index !== message.part) return part;
        if (part.type === "text") return { ...part, markdown: part.markdown + message.append };
        if (part.type === "thinking") return { ...part, text: part.text + message.append };
        return part;
      });
      rows.set(row.key, { ...row, parts });
    }
  }
  return [...rows.values()].toSorted((a, b) => a.seq - b.seq);
}
