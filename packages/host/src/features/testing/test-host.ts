/**
 * An in-process host for tests: the bundled pi SDK, a throwaway agent dir (never `~/.pi`), the
 * scripted provider, and a session registry that records every event and status.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sdk from "@earendil-works/pi-coding-agent";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import type { SessionEvent } from "@/features/protocol/messages";
import type { DenyEntry } from "@/features/protocol/deny-defaults";
import type { SendDialog } from "@/features/sessions/dialogs/host-dialogs";
import type { TerminalPi } from "@/features/sessions/listing/terminal-pis";
import type { ProxyRetry } from "@/features/canopy-node/proxy-tools";
import {
  type SendCanopyHook,
  type SendCanopyTool,
  SessionRegistry,
  type CommandsUpdate,
  type StatusUpdate,
  type UiUpdate,
} from "@/features/sessions/session-registry";
import { ScriptedProvider } from "./scripted-provider";

export interface TestHost {
  registry: SessionRegistry;
  provider: ScriptedProvider;
  agentDir: string;
  events: SessionEvent[];
  statuses: StatusUpdate[];
  commands: CommandsUpdate[];
  uis: UiUpdate[];
  /** A fresh directory under the host's temp root. */
  tempDir(prefix: string): string;
  /** Resolves once `predicate` holds for the recorded events; rejects after `timeoutMs`. */
  waitForEvent(
    predicate: (event: SessionEvent) => boolean,
    timeoutMs?: number,
  ): Promise<SessionEvent>;
  dispose(): Promise<void>;
}

export async function createTestHost(
  options: {
    agentDir?: string;
    extensionFactories?: readonly InlineExtension[];
    denyLists?: { node: readonly DenyEntry[]; terminal: readonly DenyEntry[] };
    replayCapacity?: number;
    /** Lets pi compact on its own; default off, so scripts are answered in order. */
    autoCompaction?: boolean;
    /** Stands in for the server's side of `dialog.request`; without it, dialogs are refused. */
    sendDialog?: SendDialog;
    /** Stands in for the server's `canopy.tool` and `canopy.hook`. */
    sendTool?: SendCanopyTool;
    sendHook?: SendCanopyHook;
    proxyRetry?: ProxyRetry;
    /** The `pi` processes the host sees; default none, so tests never read the real process list. */
    terminalPis?: () => Promise<TerminalPi[]>;
  } = {},
): Promise<TestHost> {
  const root = mkdtempSync(join(tmpdir(), "canopy-test-host-"));
  const tempDir = (prefix: string) => mkdtempSync(join(root, `${prefix}-`));
  const agentDir = options.agentDir ?? tempDir("agent");
  const scratch = tempDir("auth");
  const provider = new ScriptedProvider();
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(scratch, "auth.json"),
    modelsPath: join(scratch, "models.json"),
    refreshOnCreate: false,
  });
  const events: SessionEvent[] = [];
  const statuses: StatusUpdate[] = [];
  const commands: CommandsUpdate[] = [];
  const uis: UiUpdate[] = [];
  const waiters = new Set<() => void>();
  const registry = new SessionRegistry({
    sdk,
    agentDir,
    hostClass: "tree",
    modelRuntime,
    extensionFactories: [
      { name: "scripted-provider", factory: provider.factory },
      ...(options.extensionFactories ?? []),
    ],
    settingsOverrides: {
      compaction: { enabled: options.autoCompaction ?? false },
      retry: { enabled: false },
    },
    ...(options.denyLists ? { denyLists: options.denyLists } : {}),
    ...(options.replayCapacity ? { replayCapacity: options.replayCapacity } : {}),
    onEvent: (event) => {
      events.push(event);
      for (const wake of waiters) wake();
    },
    onStatus: (update) => statuses.push(update),
    onCommands: (update) => commands.push(update),
    onUi: (update) => uis.push(update),
    ...(options.sendDialog ? { sendDialog: options.sendDialog } : {}),
    ...(options.sendTool ? { sendTool: options.sendTool } : {}),
    ...(options.sendHook ? { sendHook: options.sendHook } : {}),
    ...(options.proxyRetry ? { proxyRetry: options.proxyRetry } : {}),
    terminalPis: options.terminalPis ?? (() => Promise.resolve([])),
  });

  return {
    registry,
    provider,
    agentDir,
    events,
    statuses,
    commands,
    uis,
    tempDir,
    waitForEvent(predicate, timeoutMs = 5_000) {
      const found = events.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`no matching event within ${timeoutMs} ms`));
        }, timeoutMs);
        const check = () => {
          const match = events.find(predicate);
          if (!match) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(match);
        };
        waiters.add(check);
      });
    },
    async dispose() {
      await registry.closeAll();
      registry.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
