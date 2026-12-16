// CP3b-2: move schema into the contract
import { AckResponseSchema, ProjectParamsSchema } from "../../api/endpoints";
import {
  SetTerminalModelRequestSchema,
  TerminalActionRequestSchema,
  TerminalCommandsResponseSchema,
  TerminalSendRequestSchema,
  TerminalTabParamsSchema,
} from "../../terminal/terminal-api";
import type { ContractRoute } from "../route";
import {
  CreateTerminalTabRequestSchema,
  ListTerminalTabsResponseSchema,
  SetTerminalThinkingRequestSchema,
  TerminalHistoryResponseSchema,
  TerminalTabSchema,
} from "./terminal-tab";

/** The project's Terminal tabs (needs the `terminal` capability). */
export const terminalRoutes = {
  listTerminalTabs: {
    method: "GET",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    response: ListTerminalTabsResponseSchema,
  },
  terminalHistory: {
    method: "GET",
    path: "/projects/:id/terminal/history",
    params: ProjectParamsSchema,
    response: TerminalHistoryResponseSchema,
  },
  createTerminalTab: {
    method: "POST",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    body: CreateTerminalTabRequestSchema,
    response: TerminalTabSchema,
  },
  /** Prompt, steer or follow up; the reply streams on the `thread` topic `terminal:<tabId>`. */
  sendTerminal: {
    method: "POST",
    path: "/terminal/:tabId/send",
    params: TerminalTabParamsSchema,
    body: TerminalSendRequestSchema,
    response: AckResponseSchema,
  },
  abortTerminal: {
    method: "POST",
    path: "/terminal/:tabId/abort",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
  /** Compacts the tab's context; the ack comes once the compaction finished. */
  compactTerminal: {
    method: "POST",
    path: "/terminal/:tabId/compact",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
  /** `/` autocomplete: pi's `get_commands` for the tab's session, then the TUI built-ins. */
  terminalCommands: {
    method: "GET",
    path: "/terminal/:tabId/commands",
    params: TerminalTabParamsSchema,
    response: TerminalCommandsResponseSchema,
  },
  /** Switches the tab's model; the tab comes back with the thinking level pi clamped to it. */
  setTerminalModel: {
    method: "POST",
    path: "/terminal/:tabId/model",
    params: TerminalTabParamsSchema,
    body: SetTerminalModelRequestSchema,
    response: TerminalTabSchema,
  },
  /** Sets the tab's thinking level; the tab comes back with the level clamped to the model. */
  setTerminalThinking: {
    method: "POST",
    path: "/terminal/:tabId/thinking",
    params: TerminalTabParamsSchema,
    body: SetTerminalThinkingRequestSchema,
    response: TerminalTabSchema,
  },
  /** Closes the session and the tab; the session file stays in History. */
  closeTerminalTab: {
    method: "POST",
    path: "/terminal/:tabId/close",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
