/** The setup agent of each project whose setup is open: its session and what it proposed. */
import { type ProjectId, ProjectIdSchema } from "@pi-canopy/shared/keys";
import {
  type SetupProposal,
  SetupProposalSchema,
} from "@pi-canopy/shared/project-setup/project-setup";
import { z } from "zod";
import { type SessionId, SessionIdSchema } from "@/features/harness/port/ids";
import type { Store } from "@/features/store/store";

export type AgentRecord = {
  /** The harness the session is on. */
  readonly harness: string;
  /** null: no message was sent yet, or the harness lost the session. */
  readonly sessionId: SessionId | null;
  readonly proposals: readonly SetupProposal[];
};

const RowSchema = z
  .object({
    harness: z.string(),
    session_id: SessionIdSchema.nullable(),
    proposals: z
      .string()
      .transform((text): unknown => JSON.parse(text))
      .pipe(z.array(SetupProposalSchema)),
  })
  .transform(({ session_id: sessionId, ...row }): AgentRecord => ({
    ...row,
    sessionId,
  }));

const LeftOverRowSchema = z.object({ project_id: ProjectIdSchema });

export interface AgentRecords {
  get(projectId: ProjectId): AgentRecord | undefined;
  put(projectId: ProjectId, record: AgentRecord): void;
  remove(projectId: ProjectId): void;
  /** Projects whose agent should be gone: the setup is done, or the project was removed. */
  leftOver(): readonly ProjectId[];
}

export function createAgentRecords({ store }: { store: Pick<Store, "db"> }): AgentRecords {
  const { db } = store;
  return {
    get(projectId) {
      const row = db
        .prepare("SELECT harness, session_id, proposals FROM setup_agents WHERE project_id = ?")
        .get(projectId);
      return row === undefined ? undefined : RowSchema.parse(row);
    },
    put(projectId, { harness, sessionId, proposals }) {
      db.prepare(
        `INSERT INTO setup_agents (project_id, harness, session_id, proposals) VALUES (?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET harness = excluded.harness,
           session_id = excluded.session_id, proposals = excluded.proposals`,
      ).run(projectId, harness, sessionId, JSON.stringify(proposals));
    },
    leftOver: () =>
      db
        .prepare(
          `SELECT project_id FROM setup_agents
           JOIN projects ON projects.id = project_id
           LEFT JOIN project_setups USING (project_id)
           WHERE phase = 'done' OR removed_at IS NOT NULL`,
        )
        .all()
        .map((row) => LeftOverRowSchema.parse(row).project_id),
    remove(projectId) {
      db.prepare("DELETE FROM setup_agents WHERE project_id = ?").run(projectId);
    },
  };
}
