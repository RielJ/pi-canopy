import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { useNow } from "@/features/chat-list/use-now";
import { errorMessage } from "@/lib/api/errors";
import type {
  CacheFix,
  DenyEntry,
  EngineStatus,
  HostClass,
  HostView,
  PiRelease,
} from "@pi-canopy/shared/engine/engine-status";
import { XIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { SettingsSection } from "../settings-section";
import { useEngineStatus, useSetDenyList } from "./queries";

const CLASS_LABEL: Record<HostClass, string> = {
  interactive: "Terminal tabs",
  tree: "Tree nodes",
};

const BUNDLED_WHY: Record<Extract<PiRelease, { source: "bundled" }>["reason"], string> = {
  "no-install": "pi's installer has not installed a release",
  "release-missing": "the installed release could not be read",
  untested: "the installed release is outside the tested range",
};

const CACHE_FIX: Record<CacheFix, { label: string; detail: string }> = {
  patch: { label: "Shared", detail: "the bundled SDK carries canopy's patch" },
  hook: { label: "Shared", detail: "canopy's loader hook applies to the installed release" },
  none: {
    label: "Not shared",
    detail: "each session loads its extensions again, so opening one is slower",
  },
};

const MB = 1024 * 1024;

/**
 * Settings → pi engine (option1-rewrite.md, slice 19): the pi release the hosts load, the running
 * hosts, and the extensions each host class leaves out.
 */
export function EngineStatusSection() {
  const status = useEngineStatus();
  return (
    <SettingsSection
      id="engine"
      title="pi engine"
      description="The pi release canopy runs sessions on, and the extensions it leaves out of them."
    >
      {status.data === undefined ? (
        status.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <p className="text-destructive">
              Couldn't load the engine status: {errorMessage(status.error)}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void status.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <Skeleton className="h-40 w-full" aria-label="Loading the engine status" />
        )
      ) : (
        <EngineStatusBody status={status.data} />
      )}
    </SettingsSection>
  );
}

function EngineStatusBody({ status }: { status: EngineStatus }) {
  const fix = CACHE_FIX[status.cacheFix];
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted-foreground">pi release</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-mono tabular-nums">{status.pi.version}</span>
          <Badge variant={status.pi.source === "installed" ? "secondary" : "outline"}>
            {status.pi.source === "installed" ? "Installed" : "Bundled"}
          </Badge>
        </dd>
        {status.pi.source === "bundled" ? (
          <>
            <dt className="sr-only">Why bundled</dt>
            <dd className="col-start-2 text-pretty text-muted-foreground">
              Bundled because {BUNDLED_WHY[status.pi.reason]}.
              {status.pi.note === "" ? null : ` ${status.pi.note}`}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Tested with</dt>
        <dd className="font-mono">{status.testedRange}</dd>
        <dt className="text-muted-foreground">Extension cache</dt>
        <dd className="text-pretty">
          <span className={status.cacheFix === "none" ? "text-status-attention" : undefined}>
            {fix.label}
          </span>
          <span className="text-muted-foreground">: {fix.detail}.</span>
        </dd>
      </dl>
      <Hosts hosts={status.hosts} />
      {(["interactive", "tree"] as const).map((hostClass) => (
        <DenyListEditor
          key={hostClass}
          hostClass={hostClass}
          entries={status.denyLists[hostClass]}
          defaults={status.defaultDenyLists[hostClass]}
        />
      ))}
    </div>
  );
}

function Hosts({ hosts }: { hosts: readonly HostView[] }) {
  const now = useNow();
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Hosts</h3>
      {hosts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          None running. One starts with the first Terminal tab or tree run.
        </p>
      ) : (
        <ul aria-label="Hosts" className="divide-y rounded-lg border">
          {hosts.map((host) => (
            <li
              key={host.hostId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm"
            >
              <span className="font-medium">{CLASS_LABEL[host.class]}</span>
              {host.state === "draining" ? (
                <Badge
                  variant="outline"
                  title="Takes no new sessions; exits when its last one closes"
                >
                  Draining
                </Badge>
              ) : null}
              <span className="ml-auto flex flex-wrap items-center gap-x-4 text-muted-foreground tabular-nums">
                <span>
                  {host.sessions} {host.sessions === 1 ? "session" : "sessions"}
                </span>
                <span>{Math.round(host.rssBytes / MB)} MB</span>
                <span className="font-mono">pi {host.piVersion}</span>
                <span title={`pid ${host.pid}`}>
                  started {formatRelativeTime(host.startedAt, now)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function sameList(a: readonly DenyEntry[], b: readonly DenyEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.extension === b[index]?.extension && entry.reason === b[index]?.reason,
    )
  );
}

/** One host class's deny-list: remove an entry, add one with a reason, or restore canopy's list. */
function DenyListEditor({
  hostClass,
  entries,
  defaults,
}: {
  hostClass: HostClass;
  entries: readonly DenyEntry[];
  defaults: readonly DenyEntry[];
}) {
  const save = useSetDenyList();
  const id = useId();
  const [extension, setExtension] = useState("");
  const [reason, setReason] = useState("");
  const [addError, setAddError] = useState<string | undefined>();
  const title = `Left out of ${CLASS_LABEL[hostClass].toLowerCase()}`;

  const put = (next: DenyEntry[], onSuccess?: () => void) =>
    save.mutate({ hostClass, entries: next }, { onSuccess });

  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = extension.trim();
    if (name === "" || reason.trim() === "") {
      setAddError("Name the extension and say why.");
      return;
    }
    if (entries.some((entry) => entry.extension === name)) {
      setAddError(`${name} is already on the list.`);
      return;
    }
    setAddError(undefined);
    put([...entries, { extension: name, reason: reason.trim(), origin: "user" }], () => {
      setExtension("");
      setReason("");
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          {title}
        </h3>
        {sameList(entries, defaults) ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={save.isPending}
            onClick={() => put([...defaults])}
          >
            Restore defaults
          </Button>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Every extension loads.</p>
      ) : (
        <ul aria-labelledby={`${id}-title`} className="divide-y rounded-lg border">
          {entries.map((entry) => (
            <li key={entry.extension} className="flex items-start gap-3 px-3 py-2 text-sm">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono break-all">{entry.extension}</span>
                  {entry.origin === "default" ? <Badge variant="ghost">default</Badge> : null}
                </span>
                <span className="text-pretty text-muted-foreground">{entry.reason}</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Allow ${entry.extension}`}
                title="Allow it in new sessions"
                disabled={save.isPending}
                onClick={() => put(entries.filter((other) => other.extension !== entry.extension))}
                className="shrink-0 text-muted-foreground pointer-coarse:size-10"
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={add}
        aria-label={`Leave an extension out of ${CLASS_LABEL[hostClass].toLowerCase()}`}
        className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end"
      >
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Extension</FieldLabel>
          <Input
            id={`${id}-name`}
            value={extension}
            onChange={(event) => setExtension(event.target.value)}
            placeholder="pi-notify.ts"
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-base md:text-sm"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
          <Input
            id={`${id}-reason`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Writes to the terminal"
            className="text-base md:text-sm"
          />
        </Field>
        <Button type="submit" variant="outline" disabled={save.isPending} className="h-11 md:h-9">
          Leave out
        </Button>
        <FieldError className="sm:col-span-3">
          {addError ??
            (save.isError ? `Couldn't save the list: ${errorMessage(save.error)}` : undefined)}
        </FieldError>
      </form>
      <p className="text-xs text-muted-foreground">Applies to sessions opened after the change.</p>
    </div>
  );
}
