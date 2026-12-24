import { TONE_TEXT, statusTone, type StatusTone } from "@/features/threads/status-chip";
import { isInOpenSession } from "@/features/sessions/session-rows";
import { cn } from "@/lib/utils";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";

const WIDTH = 152;
const HEIGHT = 80;
const BASE = HEIGHT - 8;
const PAD = 10;
/** More than this is a blur at this size; the rows beside it tell the rest. */
const MAX_SESSIONS = 8;
const MAX_AGENTS = 6;

interface Dot {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly tone: StatusTone;
}

/**
 * A project as a small tree that grows up from its folder: a branch per open session, a leaf per
 * agent, coloured by status. Decoration: the rows and counts beside it say the same in words.
 */
export function ProjectDrawing({ threads }: { threads: readonly ChatRow[] }) {
  const { lines, dots } = layOut(threads);
  const center = WIDTH / 2;
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      <g className="stroke-foreground/30" strokeWidth={1.5} strokeLinecap="round">
        {dots.length === 0 ? (
          <path d={`M${center} ${BASE}V${HEIGHT * 0.5}`} strokeDasharray="3 5" />
        ) : (
          lines.map((line) => <path key={line} d={line} />)
        )}
      </g>
      {dots.map(({ id, x, y, r, tone }) => (
        <circle
          key={id}
          cx={x}
          cy={y}
          r={r}
          strokeWidth={1.5}
          stroke="currentColor"
          className={cn(TONE_TEXT[tone], tone === "neutral" ? "fill-card" : "fill-current")}
        />
      ))}
      <circle
        cx={center}
        cy={BASE}
        r={4}
        strokeWidth={2}
        className={cn(
          "fill-card",
          dots.length === 0 ? "stroke-muted-foreground" : "stroke-foreground",
        )}
      />
    </svg>
  );
}

function layOut(threads: readonly ChatRow[]): { lines: string[]; dots: Dot[] } {
  const open = threads.filter((thread) => isInOpenSession(thread));
  const sessions = open
    .filter((thread) => thread.id === thread.rootId)
    .slice(0, MAX_SESSIONS)
    .map((session) => ({
      session,
      agents: open
        .filter((thread) => thread.rootId === session.id && thread.id !== session.id)
        .slice(0, MAX_AGENTS),
    }));
  const total = sessions.reduce((sum, { agents }) => sum + Math.max(1, agents.length), 0);
  const lines: string[] = [];
  const dots: Dot[] = [];
  let used = 0;
  sessions.forEach(({ session, agents }, index) => {
    const share = Math.max(1, agents.length);
    const from = PAD + ((WIDTH - PAD * 2) * used) / total;
    const span = ((WIDTH - PAD * 2) * share) / total;
    used += share;
    const x = from + span / 2;
    const y = agents.length > 0 ? HEIGHT * 0.5 : HEIGHT * (0.3 + 0.1 * (index % 2));
    lines.push(curve({ x: WIDTH / 2, y: BASE }, { x, y }));
    agents.forEach((agent, place) => {
      const leaf = {
        x: from + (span * (place + 0.5)) / agents.length,
        y: HEIGHT * (0.1 + 0.07 * (place % 2)) + 4,
      };
      lines.push(curve({ x, y }, leaf));
      dots.push({ id: agent.id, ...leaf, r: 3, tone: statusTone(agent.status) });
    });
    dots.push({ id: session.id, x, y, r: 4, tone: statusTone(session.status) });
  });
  return { lines, dots };
}

type Point = { readonly x: number; readonly y: number };

function curve(from: Point, to: Point): string {
  const middle = (from.y + to.y) / 2;
  return `M${from.x} ${from.y}C${from.x} ${middle} ${to.x} ${middle} ${to.x} ${to.y}`;
}
