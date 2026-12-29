/** Review the split: the agents a session wants to start, to edit or remove first (SP-1). */
import { PencilIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { useModels } from "@/features/run-settings/queries";
import { modelKey } from "@/features/run-settings/run-settings";
import { AgentForm } from "./agent-form";
import { BuildFrame } from "./build-frame";
import { type DraftAgent, type SplitDraft, waitingOn, waitTitles, without } from "./split-draft";

export const agentCount = (count: number): string => `${count} ${count === 1 ? "agent" : "agents"}`;

const quoted = (agents: SplitDraft): string => agents.map(({ title }) => `“${title}”`).join(", ");

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3">
      <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

function AgentRow({
  agent,
  waits,
  model,
  isBusy,
  canRemove,
  onEdit,
  onRemove,
}: {
  agent: DraftAgent;
  waits: readonly string[];
  model: string | undefined;
  isBusy: boolean;
  canRemove: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { title, brief, mode, lead, profile, task } = agent;
  const { doneWhen = [], skills = [], owns = [], buildsOn = [] } = agent;
  return (
    <>
      <div className="flex min-w-0 items-start gap-1">
        <h4 dir="auto" className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
          {title}
        </h4>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="-my-1 text-muted-foreground pointer-coarse:size-11"
          aria-label={`Edit ${title}`}
          disabled={isBusy}
          onClick={onEdit}
        >
          <PencilIcon />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="-my-1 text-muted-foreground pointer-coarse:size-11"
          aria-label={`Remove ${title}`}
          disabled={isBusy || !canRemove}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </div>
      <p
        dir="auto"
        className="max-h-40 overflow-y-auto text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground"
      >
        {brief}
      </p>
      <div className="flex flex-wrap gap-1">
        <Badge variant="secondary">{mode === "build" ? "Build" : "Discuss"}</Badge>
        {lead === true ? <Badge variant="secondary">Splits its own work</Badge> : null}
        {model === undefined ? null : <Badge variant="outline">{model}</Badge>}
        {profile === undefined ? null : <Badge variant="outline">{profile}</Badge>}
      </div>
      {task === undefined &&
      doneWhen.length + owns.length + waits.length + buildsOn.length + skills.length ===
        0 ? null : (
        <dl className="flex flex-col gap-1 text-xs">
          {doneWhen.length === 0 ? null : (
            <Fact label="Done when">
              <ul dir="auto" className="flex flex-col gap-1">
                {[...new Set(doneWhen)].map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </Fact>
          )}
          {task === undefined ? null : (
            <Fact label="Works on">
              <span className="font-mono">{task}</span>
            </Fact>
          )}
          {owns.length === 0 ? null : (
            <Fact label="Owns">
              <span className="font-mono">{owns.join(", ")}</span>
            </Fact>
          )}
          {waits.length === 0 ? null : <Fact label="Waits for">{waits.join(", ")}</Fact>}
          {buildsOn.length === 0 ? null : <Fact label="Builds on">{buildsOn.join(", ")}</Fact>}
          {skills.length === 0 ? null : <Fact label="Skills">{skills.join(", ")}</Fact>}
        </dl>
      )}
    </>
  );
}

/** Others wait for the agent the user removes: they go too, or start without it. */
function RemoveQuestion({
  agent,
  waiting,
  canRemoveAll,
  onRemove,
  onCancel,
}: {
  agent: DraftAgent;
  waiting: SplitDraft;
  canRemoveAll: boolean;
  onRemove: (what: "one" | "all") => void;
  onCancel: () => void;
}) {
  const id = useId();
  const isOne = waiting.length === 1;
  return (
    <div role="group" aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <p id={id} dir="auto" className="text-sm wrap-anywhere">
        {quoted(waiting)} {isOne ? "waits" : "wait"} for “{agent.title}”. What happens to{" "}
        {isOne ? "it" : "them"}?
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- it replaces the button just pressed; Keep is the safe answer.
          autoFocus
          className="pointer-coarse:h-11"
          onClick={() => onRemove("one")}
        >
          Keep, don’t wait
        </Button>
        {canRemoveAll ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="pointer-coarse:h-11"
            onClick={() => onRemove("all")}
          >
            Remove {isOne ? "it" : "them"} too
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function SplitStep({
  draft,
  reason,
  profiles,
  projectId,
  note,
  takesFocus,
  dontAskAgain,
  isBusy,
  error,
  secondary,
  onChange,
  onDontAskAgain,
  onStart,
}: {
  draft: SplitDraft;
  /** Shown when this is the card's first step. */
  reason: string | undefined;
  profiles: readonly string[];
  projectId: string | undefined;
  /** Where the agents' work starts from. */
  note: ReactNode;
  takesFocus: boolean;
  dontAskAgain: boolean;
  isBusy: boolean;
  error: Error | null;
  /** Back, or Not now when there is nothing to go back to. */
  secondary: { readonly label: string; readonly onClick: () => void };
  onChange: (draft: SplitDraft) => void;
  onDontAskAgain: (dontAskAgain: boolean) => void;
  onStart: () => void;
}) {
  const askId = useId();
  const [open, setOpen] = useState<{ key: number; kind: "edit" | "remove" } | null>(null);
  const listed = useModels({ projectId, enabled: true }).data?.models ?? [];
  const modelName = (key: string | undefined) =>
    listed.find((model) => modelKey(model) === key)?.shortName ?? key;

  function remove(keys: readonly number[]) {
    setOpen(null);
    onChange(without(draft, keys));
  }

  function body(agent: DraftAgent): ReactNode {
    const waiting = waitingOn(draft, agent.key);
    if (open?.key === agent.key && open.kind === "edit") {
      return (
        <AgentForm
          agent={agent}
          profiles={profiles}
          projectId={projectId}
          onCancel={() => setOpen(null)}
          onDone={(edited) => {
            setOpen(null);
            onChange(draft.map((each) => (each.key === edited.key ? edited : each)));
          }}
        />
      );
    }
    if (open?.key === agent.key) {
      return (
        <RemoveQuestion
          agent={agent}
          waiting={waiting}
          canRemoveAll={waiting.length + 1 < draft.length}
          onCancel={() => setOpen(null)}
          onRemove={(what) =>
            remove([agent.key, ...(what === "all" ? waiting.map(({ key }) => key) : [])])
          }
        />
      );
    }
    return (
      <AgentRow
        agent={agent}
        waits={waitTitles(draft, agent)}
        model={modelName(agent.model)}
        isBusy={isBusy || open !== null}
        canRemove={draft.length > 1}
        onEdit={() => setOpen({ key: agent.key, kind: "edit" })}
        onRemove={() =>
          waiting.length === 0 ? remove([agent.key]) : setOpen({ key: agent.key, kind: "remove" })
        }
      />
    );
  }

  return (
    <BuildFrame
      title={`Split into ${agentCount(draft.length)}`}
      takesFocus={takesFocus}
      error={error}
    >
      {reason === undefined || reason === "" ? null : (
        <p dir="auto" className="text-sm wrap-anywhere text-muted-foreground">
          {reason}
        </p>
      )}
      <ul aria-label="Agents" className="flex min-w-0 flex-col gap-2">
        {draft.map((agent) => (
          <li
            key={agent.key}
            className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/30 p-3 has-[form]:border-primary"
          >
            {body(agent)}
          </li>
        ))}
      </ul>
      {note}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          // An open form or question has to be finished first, or its change would be lost.
          disabled={isBusy || open !== null}
          onClick={onStart}
        >
          Start {agentCount(draft.length)}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={isBusy}
          onClick={secondary.onClick}
        >
          {secondary.label}
        </Button>
        <span className="flex items-center gap-2 pointer-coarse:min-h-11">
          <Checkbox
            id={askId}
            checked={dontAskAgain}
            disabled={isBusy}
            onCheckedChange={(checked) => onDontAskAgain(checked === true)}
          />
          <label htmlFor={askId} className="text-xs text-muted-foreground">
            Don’t ask again in this session
          </label>
        </span>
        {isBusy ? <Spinner aria-label="Sending the answer" /> : null}
      </div>
    </BuildFrame>
  );
}
