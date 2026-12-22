/** The Terminal: a project's tabs, each a plain pi session outside any tree. */
import type { Capabilities } from "@pi-canopy/shared/harness";
import type { ProjectId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { DenyLists } from "@pi-canopy/shared/settings/pi-panel";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import type { TopicRegistry } from "@/features/sync/topics";
import type { AnswerOtherCard } from "@/features/trees/cards/card-routes";
import type { OtherBackgroundRuns } from "@/features/trees/sessions/background-sources";
import { createTabBackgroundRuns } from "./tab-background-runs";
import { createTabCards } from "./tab-cards";
import { createTabRows } from "./tab-rows";
import { TerminalTabs } from "./terminal-tabs";
import { withTerminalThreads } from "./terminal-topic";

export interface TerminalFeature extends ServerFeature {
  /** Wraps `topics` for the owner of the `thread` topic, so a tab's thread id reaches its tab. */
  threadTopics(topics: TopicRegistry): TopicRegistry;
  /** For the owner of the answer route: answers a tab's card. */
  readonly answerCard: AnswerOtherCard;
  /** For the owner of the background-run routes: a tab's runs. */
  readonly backgroundRuns: OtherBackgroundRuns;
}

export function createTerminalFeature({
  access,
  projectCwd,
  denyList,
  capabilities,
}: {
  access: ReturnType<PiHarness["terminalAccess"]>;
  /** The project's checkout; undefined for an unknown or removed project. */
  projectCwd: (projectId: ProjectId) => string | undefined;
  /** Settings' `interactive` deny list, read when a session opens; undefined: pi's default list. */
  denyList: () => DenyLists["interactive"] | undefined;
  capabilities: () => Capabilities;
}): TerminalFeature {
  let opened: TerminalTabs | undefined;
  const ok = { ok: true as const };
  const openedTabs = (): TerminalTabs => {
    if (opened === undefined) throw new Error("the terminal feature has not opened its tabs");
    return opened;
  };
  return {
    name: "terminal",
    threadTopics: (topics) =>
      withTerminalThreads({
        topics,
        capabilities,
        tabs: openedTabs,
      }),
    answerCard: (cardId, answer) => openedTabs().answerCard(cardId, answer),
    backgroundRuns: createTabBackgroundRuns({ tabs: openedTabs, background: access.background }),
    listening({ log }) {
      // Not awaited: a slow host must not hold up the server's start.
      void openedTabs()
        .takeBackAll()
        .catch((err: unknown) => log.warn({ err }, "open terminal tabs were not taken back"));
    },
    routes({ api, store, log }) {
      const tabs = new TerminalTabs({
        rows: createTabRows({ store }),
        cards: createTabCards({ store }),
        ...access,
        projectCwd,
        denyList: () => denyList()?.map(({ extension, reason }) => ({ name: extension, reason })),
        log,
        now: Date.now,
      });
      opened = tabs;

      registerRoute<typeof contractRoutes.listTerminalTabs, ApiEnv>(
        api,
        contractRoutes.listTerminalTabs,
        async ({ params }) => ({ tabs: await tabs.list(params.id) }),
      );
      registerRoute<typeof contractRoutes.listProjectCards, ApiEnv>(
        api,
        contractRoutes.listProjectCards,
        async ({ params }) => ({ cards: await tabs.cards(params.id) }),
      );
      registerRoute<typeof contractRoutes.createTerminalTab, ApiEnv>(
        api,
        contractRoutes.createTerminalTab,
        ({ params, body }) => tabs.create(params.id, body),
      );
      registerRoute<typeof contractRoutes.sendTerminal, ApiEnv>(
        api,
        contractRoutes.sendTerminal,
        async ({ params, body }) => {
          await tabs.send(params.tabId, body);
          return ok;
        },
      );
      registerRoute<typeof contractRoutes.abortTerminal, ApiEnv>(
        api,
        contractRoutes.abortTerminal,
        async ({ params }) => {
          await tabs.abort(params.tabId);
          return ok;
        },
      );
      registerRoute<typeof contractRoutes.terminalHistory, ApiEnv>(
        api,
        contractRoutes.terminalHistory,
        async ({ params }) => ({ entries: await tabs.history(params.id) }),
      );
      registerRoute<typeof contractRoutes.terminalCommands, ApiEnv>(
        api,
        contractRoutes.terminalCommands,
        async ({ params }) => ({ commands: await tabs.commands(params.tabId) }),
      );
      registerRoute<typeof contractRoutes.setTerminalModel, ApiEnv>(
        api,
        contractRoutes.setTerminalModel,
        ({ params, body }) => tabs.setModel(params.tabId, body.model),
      );
      registerRoute<typeof contractRoutes.setTerminalThinking, ApiEnv>(
        api,
        contractRoutes.setTerminalThinking,
        ({ params, body }) => tabs.setThinking(params.tabId, body.level),
      );
      registerRoute<typeof contractRoutes.compactTerminal, ApiEnv>(
        api,
        contractRoutes.compactTerminal,
        async ({ params, body }) => {
          await tabs.compact(params.tabId, body.requestId);
          return ok;
        },
      );
      registerRoute<typeof contractRoutes.closeTerminalTab, ApiEnv>(
        api,
        contractRoutes.closeTerminalTab,
        async ({ params, body }) => {
          await tabs.close(params.tabId, body.requestId);
          return ok;
        },
      );
    },
  };
}
