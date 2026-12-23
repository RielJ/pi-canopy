/** Where each project's first-time setup stands (PS-1). What the steps saved is in its settings. */
import type { ProjectId } from "@pi-canopy/shared/keys";
import {
  type SetupPhase,
  SetupPhaseSchema,
  type SetupStepStatus,
  SetupStepStatusSchema,
} from "@pi-canopy/shared/project-setup/project-setup";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type SetupRecord = {
  readonly phase: SetupPhase;
  /** By step id. A step without a status was not reached. */
  readonly steps: Readonly<Record<string, SetupStepStatus>>;
};

const RowSchema = z.object({
  phase: SetupPhaseSchema,
  steps: z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(z.record(z.string(), SetupStepStatusSchema)),
});

/** A project nobody was asked about, added before setup existed: its harness is in use already. */
const NEVER_ASKED: SetupRecord = { phase: "done", steps: { harness: "done" } };

export interface SetupRecords {
  get(projectId: ProjectId): SetupRecord;
  /** Opens the setup of an added project. One that was set up before keeps its record. */
  start(projectId: ProjectId): void;
  put(projectId: ProjectId, record: SetupRecord): void;
}

export function createSetupRecords({ store }: { store: Pick<Store, "db"> }): SetupRecords {
  const { db } = store;
  return {
    get(projectId) {
      const row = db
        .prepare("SELECT phase, steps FROM project_setups WHERE project_id = ?")
        .get(projectId);
      return row === undefined ? NEVER_ASKED : RowSchema.parse(row);
    },
    start(projectId) {
      db.prepare(
        `INSERT INTO project_setups (project_id, phase, steps) VALUES (?, 'setup', '{}')
         ON CONFLICT (project_id) DO NOTHING`,
      ).run(projectId);
    },
    put(projectId, { phase, steps }) {
      db.prepare(
        `INSERT INTO project_setups (project_id, phase, steps) VALUES (?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET phase = excluded.phase, steps = excluded.steps`,
      ).run(projectId, phase, JSON.stringify(steps));
    },
  };
}
