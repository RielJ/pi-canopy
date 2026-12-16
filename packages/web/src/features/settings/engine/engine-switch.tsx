import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorMessage } from "@/lib/api/errors";
import { NewTreeEngineSchema, type NewTreeEngine } from "@pi-canopy/shared/engine/tree-engine";
import { useId } from "react";
import { SettingsSection } from "../settings-section";
import { useProjectEngine, usePutProjectEngine } from "./queries";

const ENGINE_TEXT: Record<NewTreeEngine, string> = {
  durable: "Pi Durable runs each node as a Durable conversation.",
  pi: "Each node is a pi session in a canopy host, with your pi config's extensions and skills.",
};

/**
 * The project's "New trees run on" setting (option1-rewrite.md S41). It applies to trees created
 * after the change: a tree keeps the engine it started on.
 */
export function EngineSwitchSection({ projectId }: { projectId: string }) {
  const labelId = useId();
  const engine = useProjectEngine(projectId);
  const save = usePutProjectEngine(projectId);
  const current = save.isPending ? save.variables : engine.data?.engine;
  return (
    <SettingsSection
      title="Engine"
      description="New trees in this project run on this engine. Trees that exist keep theirs."
    >
      <div className="flex flex-col gap-2">
        <span id={labelId} className="text-sm font-medium">
          New trees run on
        </span>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={labelId}
          className="self-start"
          value={current ?? ""}
          disabled={engine.data === undefined || save.isPending}
          onValueChange={(value) => {
            const next = NewTreeEngineSchema.safeParse(value);
            if (next.success && next.data !== current) save.mutate(next.data);
          }}
        >
          <ToggleGroupItem value="durable">Durable</ToggleGroupItem>
          <ToggleGroupItem value="pi">pi</ToggleGroupItem>
        </ToggleGroup>
        {current === undefined ? null : (
          <p className="text-sm text-pretty text-muted-foreground">{ENGINE_TEXT[current]}</p>
        )}
        {engine.isError || save.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(save.error ?? engine.error)}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
